import { statisticsReport } from '../lib/taskStatistics';
import { boardEnabled } from '../lib/donetickBoard';
import { rolloverRouter } from '../jobs/donetickRollover';
import { sseEmitter, SSEEvent } from '../sse';
import { pilotRouter } from './donetickPilot';
import { previewHistory } from '../lib/donetickHistory';
import { fetchHistory, fetchHistorySnapshot } from '../lib/donetick';
import { Router } from 'express';
import { pool } from '../db/pool';
import { requireParentAuth } from '../middleware/auth';
import { getTodayInAppTz } from '../utils/date';
import { Child, LocalTask, Snapshot, SyncError, compare, fetchSnapshot, linkChildren } from '../lib/donetick';

const enabled = () => process.env.DONETICK_ENABLED === 'true';
const message = (err: unknown) =>
  err instanceof SyncError ? err.message : 'Abgleich fehlgeschlagen. Verbindung und Konfiguration prüfen.';
let snapshot: Snapshot | undefined;
let error: string | null = null;
let running: Promise<void> | undefined;
let lastAttempt = 0;
let revision = 0;
sseEmitter.on('event', (event: SSEEvent) => {
  if (event.type !== 'donetick_updated') return;
  revision++;
  lastAttempt = 0;
  snapshot = undefined;
});

// One read at a time, with a short cooldown for repeated clicks. Never persist
// remote data or call the old task generator from this comparison path.
export function refresh(): Promise<void> {
  if (!enabled()) return Promise.resolve();
  if (running) return running;
  if (Date.now() - lastAttempt < 10000) return Promise.resolve();
  const started = revision;
  lastAttempt = Date.now();
  running = fetchSnapshot(process.env.DONETICK_URL ?? '', process.env.DONETICK_API_TOKEN ?? '')
    .then((next) => {
      if (started !== revision) return;
      snapshot = next;
      error = null;
    })
    .catch((err) => {
      error = message(err);
    })
    .then((): Promise<void> | void => {
      running = undefined;
      if (started !== revision) return refresh();
    });
  return running;
}

// Refresh only while the migration screen is actually in use.
export const donetickRouter = Router();
donetickRouter.get('/comparison', requireParentAuth, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  if (!enabled()) return res.json({ enabled: false });
  try {
    if (!snapshot || Date.now() - lastAttempt >= 15 * 60_000 || req.query.refresh === '1') await refresh();
    const current = snapshot;
    if (!current) return res.status(503).json({ error });
    const day = getTodayInAppTz();
    const children = await pool.query<Child>("SELECT id, name FROM users WHERE role='child' ORDER BY name");
    const local = await pool.query<LocalTask>(
      `
      SELECT ti.assigned_to AS child, tt.title, tt.points, tt.due_time AS due,
        tt.available_from AS start, tt.requires_approval AS approval,
        (ti.completed_at IS NOT NULL AND ti.approved_at IS NULL AND tt.requires_approval) AS pending
      FROM task_instances ti JOIN task_templates tt ON tt.id = ti.template_id
      WHERE ti.date = $1 AND (ti.completed_at IS NULL OR (ti.approved_at IS NULL AND tt.requires_approval))
    `,
      [day],
    );
    const links = linkChildren(children.rows, current.members, process.env.DONETICK_USER_MAP ?? '');
    const unlinked = current.tasks.filter(
      (t) => t.owner === null || !links.some((l) => l.remote === t.owner),
    );
    return res.json({
      enabled: true,
      day,
      at: current.at,
      error,
      members: current.members,
      tasks: current.tasks,
      unlinked: unlinked.length,
      children: compare(day, local.rows, current.tasks, links),
    });
  } catch (err) {
    return res.status(503).json({ error: message(err) });
  }
});

// On demand, isolated from the comparison cache. No changes to either system.
donetickRouter.get('/history-preview', requireParentAuth, async (_req, res) => {
  res.set('Cache-Control', 'private, no-store');
  if (!enabled()) return res.status(404).json({ error: 'Donetick ist deaktiviert.' });
  try {
    const url = process.env.DONETICK_URL ?? '';
    const token = process.env.DONETICK_API_TOKEN ?? '';
    const [current, history, children] = await Promise.all([
      fetchHistorySnapshot(url, token),
      fetchHistory(url, token),
      pool.query<Child>("SELECT id, name FROM users WHERE role='child' ORDER BY name"),
    ]);
    const links = linkChildren(children.rows, current.members, process.env.DONETICK_USER_MAP ?? '');
    if (!links.some((c) => c.remote !== null)) throw new SyncError('Zuerst Kinder in Dockhand zuordnen.');
    return res.json(previewHistory(history, current, links));
  } catch (err) {
    return res.status(503).json({ error: message(err) });
  }
});
donetickRouter.get('/statistics', requireParentAuth, async (_req,res)=>{
  res.set('Cache-Control','private, no-store');
  try {
    if(!await boardEnabled())return res.status(404).json({error:'Donetick-Aufgaben sind nicht aktiv.'});
    return res.json(await statisticsReport());
  } catch {return res.status(503).json({error:'Aufgabenstatistik derzeit nicht verfügbar.'});}
});
donetickRouter.use('/pilot', pilotRouter);
donetickRouter.use('/rollover', rolloverRouter);
