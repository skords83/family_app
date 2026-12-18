import cron from 'node-cron';
import { Router } from 'express';
import { createHash } from 'node:crypto';
import { pool } from '../db/pool';
import { requireParentAuth } from '../middleware/auth';
import { paired } from '../lib/donetickKiosk';
import { Child, SyncError, fetchTaskData, linkChildren, checkedOrigin } from '../lib/donetick';
import { absences, paused } from '../lib/absences';
import { excusedStep, planStep, forecast, skipStep } from '../lib/donetickRollover';
import { APP_TZ, getTodayInAppTz } from '../utils/date';
import { emitSSE } from '../sse';

export const rolloverSchema = `
 CREATE TABLE IF NOT EXISTS donetick_rollover (
 origin text PRIMARY KEY, approved integer[] NOT NULL, changed_at timestamptz NOT NULL DEFAULT now(),
 checked_at timestamptz, problem text
 );
 CREATE TABLE IF NOT EXISTS donetick_skips (
 origin text NOT NULL,chore bigint NOT NULL,version bigint NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(origin,chore,version)
 );`;
const origin = () => checkedOrigin(process.env.DONETICK_URL ?? '', process.env.DONETICK_API_TOKEN ?? '');
const message = (err: unknown) =>
  err instanceof SyncError ? err.message : 'Abgleich fehlgeschlagen. Verbindung prüfen.';
async function settings(url: string) {
  return (
    await pool.query<{ approved: number[]; checked_at: Date | null; problem: string | null }>(
      'SELECT approved,checked_at,problem FROM donetick_rollover WHERE origin=$1',
      [url],
    )
  ).rows[0];
}
async function inspect(url: string) {
  const [{ snapshot, raw }, children] = await Promise.all([
    fetchTaskData(url, process.env.DONETICK_API_TOKEN ?? ''),
    pool.query<Child>("SELECT id,name FROM users WHERE role='child' ORDER BY name"),
  ]);
  const links = linkChildren(children.rows, snapshot.members, process.env.DONETICK_USER_MAP ?? '');
  const names = new Map(links.flatMap((c) => (c.remote === null ? [] : [[c.remote, c.name] as const])));
  const mapped = new Set(names.keys());
  const today = getTodayInAppTz();
  const entries = raw.map((row, i) => ({ row, task: snapshot.tasks[i], step: planStep(row, mapped) }));
  const ids = entries.flatMap((e) => (e.step ? [e.step.id] : [])).sort((a, b) => a - b);
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([url, today, ids, links.map((l) => [l.id, l.remote])]))
    .digest('hex');
  return { entries, ids, fingerprint, today, names, mapped, links };
}
let running: Promise<void> | undefined;
async function execute() {
  if (process.env.DONETICK_ENABLED !== 'true') return;
  const url = origin();
  const config = await settings(url);
  if (!config?.approved.length) return;
  let problem: string | null = null;
  let changed = false;
  try {
    const token = process.env.DONETICK_WRITE_TOKEN ?? '';
    if (!token.trim()) throw new SyncError('Schreibschlüssel fehlt.');
    const { entries, today, mapped, links } = await inspect(url);
    const days = await absences();
    for (const entry of entries) {
      const { task } = entry;
      const child = links.find(c => c.remote !== null && c.remote === task.owner);
      const excused = !entry.step && child && task.date && task.date < today &&
        !(process.env.DONETICK_TEST_IDS ?? '').split(',').map(Number).includes(task.id) &&
        paused(days, child.id, task.title, task.date);
      let step = entry.step ?? (excused ? excusedStep(entry.row, mapped) : undefined);
      if (!step || (!excused && !config.approved.includes(step.id)) || step.waiting || step.date >= today) continue;
      const target = excused ? { count: 1 } : forecast(step, entry.row, mapped, today);
      if (!target) {
        problem = 'Langer Rückstand. Bitte Termine in Donetick prüfen.';
        continue;
      }
      for (let n = 0; n < target.count; n++) {
        if (!step || step.waiting || step.date >= today || getTodayInAppTz() !== today) break;
        const args = [url, step.id, step.version];
        const claim = await pool.query(
          `INSERT INTO donetick_skips(origin,chore,version)
 SELECT $1,$2::bigint,$3 WHERE EXISTS(SELECT 1 FROM donetick_rollover
 WHERE origin=$1 AND ($2::integer=ANY(approved) OR ($4::boolean AND EXISTS(
 SELECT 1 FROM family_absences WHERE child=$5 AND day=$6 AND mode IN ('sick','away','grandparents')
 )))) ON CONFLICT DO NOTHING RETURNING chore`,
          [...args, !!excused, child?.id, step.date],
        );
        if (!claim.rows.length) {
          problem = 'Termin bereits angefragt. Bitte den Verlauf prüfen.';
          break;
        }
        let updated;
        try {
          updated = await skipStep(step, url, token, new Date());
          changed = true;
        } catch (err) {
          // A timed-out POST may have succeeded. Never resend this version.
          if (err instanceof SyncError && /HTTP (400|401|403|409|422)/.test(err.message)) {
            await pool.query('DELETE FROM donetick_skips WHERE origin=$1 AND chore=$2 AND version=$3', args);
          }
          throw err;
        }
        if (excused) break;
        step = planStep(updated, mapped);
        if (!step) throw new SyncError('Folgetermin prüfen.');
      }
    }
  } catch (err) {
    problem = message(err);
  } finally {
    if (changed) emitSSE({ type: 'donetick_updated' });
  }
  await pool.query('UPDATE donetick_rollover SET checked_at=now(),problem=$2 WHERE origin=$1', [
    url,
    problem,
  ]);
}
export function runRollover() {
  if (!running)
    running = execute().finally(() => {
      running = undefined;
    });
  return running;
}
export async function startRollover() {
  await pool.query(rolloverSchema);
  const run = () => {
    void runRollover().catch(() => console.warn('Donetick rollover failed'));
  };
  run();
  cron.schedule('1,16,31,46 * * * *', run, { timezone: APP_TZ });
}
export const rolloverRouter = Router();
rolloverRouter.use(requireParentAuth);
rolloverRouter.get('/', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  if (process.env.DONETICK_ENABLED !== 'true') return res.sendStatus(404);
  try {
    const url = origin();
    const config = await settings(url);
    const { entries, ids, today, names, mapped, fingerprint } = await inspect(url);
    const overdue = entries
      .filter((e) => e.task.date && e.task.date < today)
      .map(({ task, step, row }) => {
        const active = !config || config.approved.includes(task.id);
        const target = step && !step.waiting && active ? forecast(step, row, mapped, today) : undefined;
        return {
          title: task.title,
          owner: names.get(task.owner ?? 0),
          date: task.date,
          next: target?.date,
          nextOwner: target ? names.get(target.owner) : undefined,
          count: target?.count,
          reason: task.pending
            ? 'Elternprüfung'
            : row.status !== 0
              ? 'In Bearbeitung'
              : !step
                ? 'Bleibt offen'
                : !active
                  ? 'Nicht freigeschaltet'
                  : !target
                    ? 'Bitte prüfen'
                    : undefined,
        };
      });
    return res.json({
      paired: paired(req),
      enabled: !!config,
      checked: config?.checked_at,
      problem: config?.problem,
      ready: !!process.env.DONETICK_WRITE_TOKEN?.trim(),
      fingerprint,
      eligible: config?.approved.length ?? ids.length,
      overdue,
    });
  } catch (err) {
    return res.status(503).json({ error: message(err) });
  }
});
rolloverRouter.post('/', async (req, res) => {
  if (
    process.env.DONETICK_ENABLED !== 'true' ||
    !req.is('application/json') ||
    req.get('X-Family-Action') !== '1' ||
    req.get('Sec-Fetch-Site') === 'cross-site'
  )
    return res.sendStatus(403);
  try {
    const url = origin();
    if (req.body?.enabled === false) {
      await pool.query('DELETE FROM donetick_rollover WHERE origin=$1', [url]);
      return res.sendStatus(204);
    }
    const { ids, fingerprint } = await inspect(url);
    if (
      req.body?.enabled !== true ||
      req.body.fingerprint !== fingerprint ||
      !ids.length ||
      !process.env.DONETICK_WRITE_TOKEN?.trim()
    )
      return res.status(409).json({ error: 'Bitte Vorschau neu laden und Konfiguration prüfen.' });
    await pool.query('INSERT INTO donetick_rollover(origin,approved) VALUES ($1,$2) ON CONFLICT DO NOTHING', [
      url,
      ids,
    ]);
    await runRollover();
    return res.sendStatus(204);
  } catch (err) {
    return res.status(503).json({ error: message(err) });
  }
});
