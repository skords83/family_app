import { observe, systemStatus } from '../lib/systemStatus';
import { absenceRouter, absences, responsible, pendingDishwasher, dishwasher } from '../lib/absences';
import { allBreaks, pauseTask, keepLunch, schoolOverview, setLunchExceptions, refreshHolidays } from '../lib/schoolDays';
import { syncFamilyCalendar } from '../widgets/caldav';
import { lastReviewCount, shopActive, publicCinema, syncShop } from '../lib/shop';
import { boardEnabled, readBoard, regularId, setBoard } from '../lib/donetickBoard';
import { parse } from 'cookie';
import { verifySiteSessionToken } from '../middleware/auth';
import { getTodayInAppTz } from '../utils/date';
import { emitSSE } from '../sse';
import { Router, Request, Response, RequestHandler } from 'express';
import { pool } from '../db/pool';
import { requireParentAuth } from '../middleware/auth';
import {
  checkedOrigin,
  fetchChoreHistory,
  fetchTaskData,
  linkChildren,
  SyncError,
  Child,
} from '../lib/donetick';
import { planAction } from '../lib/donetickActions';
import { kioskRegistered, currentGrant, pair, paired, release, revokeKiosk } from '../lib/donetickKiosk';

export const pilotRouter = Router();
pilotRouter.use('/absences', absenceRouter);
function pilotIds() {
  const ids = process.env.DONETICK_TEST_IDS ?? '';
  if (
    process.env.DONETICK_ENABLED !== 'true' ||
    !process.env.DONETICK_WRITE_TOKEN?.trim() ||
    !/^[1-9]\d*(,[1-9]\d*)*$/.test(ids)
  )
    return [];
  return ids.split(',').map(Number).filter(Number.isSafeInteger);
}
pilotRouter.get('/system', requireParentAuth, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    res.json(await systemStatus(shopActive(), paired(req), kioskRegistered(), lastReviewCount()));
  } catch {
    res.sendStatus(503);
  }
});
pilotRouter.get('/board', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    if (process.env.DONETICK_ENABLED !== 'true') return res.json({ enabled: shopActive(), shop:shopActive(), configured: false });
    const enabled = await boardEnabled();
    if (!enabled && !shopActive()) return res.json({ enabled: false, configured: true });
    if (!verifySiteSessionToken(parse(req.headers.cookie ?? '').family_session ?? ''))
      return res.sendStatus(401);
    try {
      const board = await readBoard(shopActive());
      observe('board', true);
      const cinema = await publicCinema().catch(() => undefined);
      return res.json({ enabled: true, configured: true, shop:shopActive(), cinema, ...board });
    } catch {
      observe('board', false);
      return res.json({
        enabled: true,
        configured: true,shop:shopActive(),
        error: 'Donetick nicht erreichbar. Bitte Verbindung und Zuordnung prüfen.',
      });
    }
  } catch {
    observe('board', false);
    return res.sendStatus(503);
  }
});
pilotRouter.route('/school-days').all(requireParentAuth, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const { rows: children } = await pool.query<Child>("SELECT id,name FROM users WHERE role='child' ORDER BY name");
    if (req.method === 'POST' && req.is('application/json')) {
      const ids = req.body?.exceptions;
      if (req.body?.refresh === true) {
        await Promise.all([syncFamilyCalendar(), refreshHolidays(true)]);
      } else if (Array.isArray(ids) && ids.length <= children.length && ids.every(id => children.some(c => c.id === id))) {
        await setLunchExceptions([...new Set<string>(ids)]);
      } else return res.sendStatus(400);
    } else if (req.method !== 'GET') return res.sendStatus(405);
    return res.json({ ...schoolOverview(), children });
  } catch {
    return res.sendStatus(503);
  }
});

pilotRouter.use((req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  if (
    !pilotIds().length &&
    !(
      process.env.DONETICK_ENABLED === 'true' &&
      ['/mode', '/daily-child', '/daily-parent', '/lock', '/pair', '/unpair'].includes(req.path)
    )
  )
    return res.sendStatus(req.method === 'GET' ? 204 : 404);
  if (
    req.method !== 'GET' &&
    (!req.is('application/json') ||
      req.get('X-Family-Action') !== '1' ||
      req.get('Sec-Fetch-Site') === 'cross-site')
  )
    return res
      .status(403)
      .json({ error: 'Aktion blockiert. Bitte die Familien-App direkt öffnen und neu laden.' });
  next();
});
pilotRouter.post('/mode', requireParentAuth, async (req, res) => {
  if (typeof req.body?.enabled !== 'boolean') return res.sendStatus(400);
  try {
    await setBoard(req.body.enabled);
    return res.sendStatus(204);
  } catch (e) {
    return res
      .status(503)
      .json({
        error: e instanceof SyncError ? e.message : 'Aufgabenquelle nicht geändert. Verbindung prüfen.',
      });
  }
});
pilotRouter.post(['/pair', '/unpair'], requireParentAuth, async (req, res) => {
  try {
    if (req.path === '/unpair') await revokeKiosk(req, res);
    else if (!(await pair(req, res))) return res.sendStatus(401);
    return res.sendStatus(204);
  } catch {
    return res.status(503).json({ error: 'Kopplung konnte nicht gespeichert werden.' });
  }
});
pilotRouter.post('/lock', (req, res) => {
  release(req);
  res.sendStatus(204);
});

// Durable exclusion on the observed version, including competing approve/reject.
// A timeout may already have advanced the rotation. Never blindly repeat a POST.
export const journalSQL = `CREATE TABLE IF NOT EXISTS donetick_pilot_requests(
 origin text NOT NULL, chore bigint NOT NULL, version bigint NOT NULL,
 action text NOT NULL, state text NOT NULL DEFAULT 'unknown', created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(origin,chore,version))`;
let ready: Promise<unknown> | undefined;
async function journal() {
  if (!ready)
    ready = pool.query(journalSQL).catch((err) => {
      ready = undefined;
      throw err;
    });
  await ready;
}
function scanError(req: Request, res: Response) {
  return res.status(403).json({
    error: paired(req)
      ? 'NFC-Freigabe fehlt oder ist abgelaufen. Bitte die Figur erneut auflegen.'
      : 'Dieses Gerät ist nicht gekoppelt. Bitte im Elternbereich den Wandbildschirm koppeln.',
  });
}
async function run(req: Request, res: Response, parent: boolean) {
  const daily = req.path.startsWith('/daily-');
  if (daily !== (await boardEnabled())) return res.sendStatus(req.method === 'GET' ? 204 : 409);
  const grant = parent ? undefined : currentGrant(req);
  if (!parent && !grant) return scanError(req, res);
  if (grant && req.get('X-Profile') !== grant.child)
    return res.status(403).json({ error: 'Andere Figur erkannt. Bitte das passende Profil öffnen.' });
  const action = req.body?.action;
  const write = req.method === 'POST';
  if (write && grant && req.body?.grant !== grant.id)
    return res
      .status(400)
      .json({ code: 'STALE_GRANT', error: 'NFC-Freigabe wurde erneuert. Bitte erneut auf Erledigt tippen.' });
  if (
    write &&
    (!Number.isSafeInteger(req.body?.id) ||
      !Number.isSafeInteger(req.body?.version) ||
      (parent ? !['approve', 'reject'].includes(action) : action !== 'do'))
  )
    return res.status(400).json({ error: 'Ungültige Aktion. Bitte die Aufgaben neu laden.' });
  const token = process.env.DONETICK_WRITE_TOKEN!;
  const origin = checkedOrigin(process.env.DONETICK_URL ?? '', token);
  const [{ snapshot, raw }, children] = await Promise.all([
    fetchTaskData(origin, process.env.DONETICK_API_TOKEN ?? ''),
    pool.query<Child>("SELECT id,name FROM users WHERE role='child'"),
    journal(),
  ]);
  const links = linkChildren(children.rows, snapshot.members, process.env.DONETICK_USER_MAP ?? '');
  const actor = grant ? { kind: 'child' as const, sessionUserId: grant.child } : { kind: 'parent' as const };
  const today = getTodayInAppTz();
  const allowed = daily
    ? snapshot.tasks
        .filter((t) => regularId(t.id) && (parent ? t.pending : t.pending || (!!t.date && t.date <= today)))
        .map((t) => t.id)
    : pilotIds();
  const uncertain = new Set<number>();
  const school = allBreaks();
  const days = daily ? await absences() : [];
  const submitters = new Map<number, (typeof links)[number]>();
  if (daily) {
    for (const t of snapshot.tasks) {
      if (!t.pending || t.title !== dishwasher || !allowed.includes(t.id) || (write && t.id !== req.body.id)) continue;
      try {
        submitters.set(t.id, await pendingDishwasher(origin, t, links));
      } catch (e) {
        if (write) throw e;
        uncertain.add(t.id);
      }
    }
  }
  const tasks = snapshot.tasks.flatMap((task, i) => {
    const row = raw[i];
    const owner = submitters.get(task.id) ?? responsible(task, links, days, today);
    if (
      !owner ||
      !allowed.includes(task.id) ||
      !Number.isSafeInteger(row.syncVersion) ||
      (!parent && owner.id !== grant?.child)
    )
      return [];
    if (daily && !parent && pauseTask(task, school, keepLunch(owner.id))) return [];
    return [{ task, row, owner }];
  });
  const stillActive = () => parent || (!!grant && currentGrant(req) === grant);
  if (!stillActive()) return scanError(req, res);
  if (parent) {
    // Pending work can be submitted by someone other than the current assignee.
    for (const { task, owner } of tasks) {
      if (submitters.has(task.id) || !task.pending || (write && task.id !== req.body.id)) continue;
      try {
        const rows = await fetchChoreHistory(origin, process.env.DONETICK_API_TOKEN ?? '', task.id);
        const pending = rows.filter((r) => r.choreId === task.id && r.status === 3);
        if (!pending.length || pending.some((r) => r.id !== pending[0].id || r.completedBy !== owner.remote))
          throw new SyncError('Erlediger unklar. Bitte direkt in Donetick prüfen.');
      } catch (e) {
        if (write || !daily) throw e;
        uncertain.add(task.id);
      }
    }
  }
  if (!write) {
    const blocked = await pool.query(
      'SELECT chore,version FROM donetick_pilot_requests WHERE origin=$1 AND chore=ANY($2::bigint[]) AND version=ANY($3::bigint[])',
      [origin, allowed, tasks.map((t) => t.row.syncVersion)],
    );
    if (!stillActive()) return scanError(req, res);
    return res.json({
      today,
      paired: paired(req),
      grant: grant?.id,
      ttl: grant ? grant.expires - Date.now() : undefined,
      tasks: tasks.map(({ task, row, owner }) => {
        const version = Number(row.syncVersion);
        const prior = blocked.rows.find((r) => Number(r.chore) === task.id && Number(r.version) === version);
        let available = false;
        try {
          planAction(row, links, actor, parent ? 'approve' : 'do', version, new Date(), days);
          available = !prior && !uncertain.has(task.id);
        } catch {}
        return {
          id: task.id,
          title: task.title,
          owner: owner.name,
          pending: task.pending,
          available,
          version,
          blocked: !!prior || uncertain.has(task.id),
          start: task.start,
          approval: task.approval,
          date: task.date,
          due: task.due,
        };
      }),
    });
  }
  const selected = tasks.find((t) => t.task.id === req.body.id);
  if (!selected)
    return res.status(403).json({ error: 'Aufgabe nicht mehr verfügbar. Bitte den aktuellen Stand prüfen.' });
  const { id, version } = req.body;
  const plan = planAction(selected.row, links, actor, action, version, new Date(), days);
  if (daily !== (await boardEnabled())) return res.sendStatus(409);
  const args = [origin, id, version];
  const reserved = await pool.query(
    'INSERT INTO donetick_pilot_requests(origin,chore,version,action) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING chore',
    [...args, action],
  );
  if (!reserved.rows.length)
    return res.status(409).json({ error: 'Bereits übermittelt oder unklar. Bitte Verlauf prüfen.' });
  if (!stillActive()) {
    await pool.query(
      "DELETE FROM donetick_pilot_requests WHERE origin=$1 AND chore=$2 AND version=$3 AND state='unknown'",
      args,
    );
    return scanError(req, res);
  }
  const response = await fetch(origin + plan.path, {
    method: 'POST',
    headers: { secretkey: token, 'Content-Type': 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    body: JSON.stringify(plan.body),
  });
  await response.body?.cancel();
  if (!response.ok) {
    if ([400, 401, 403, 409, 422].includes(response.status)) {
      await pool.query(
        "DELETE FROM donetick_pilot_requests WHERE origin=$1 AND chore=$2 AND version=$3 AND state='unknown'",
        args,
      );
    }
    return res
      .status(409)
      .json({ error: 'Donetick meldet HTTP ' + response.status + '. Bitte Verlauf prüfen.' });
  }
  await pool.query(
    "UPDATE donetick_pilot_requests SET state='accepted' WHERE origin=$1 AND chore=$2 AND version=$3",
    args,
  );
  // The shared stream must never carry task details, identities or grants.
  emitSSE({ type: 'donetick_updated' });
  if(daily)void syncShop();
  return res.sendStatus(204);
}
const handle =
  (parent: boolean): RequestHandler =>
  (req, res) => {
    void run(req, res, parent).catch((err) =>
      res.status(err instanceof SyncError ? 409 : 503).json({
        error:
          err instanceof SyncError ? err.message : 'Status unklar. Bitte neu laden und den Verlauf prüfen.',
      }),
    );
  };
pilotRouter.get(['/child', '/daily-child'], handle(false));
pilotRouter.post(['/child', '/daily-child'], handle(false));
pilotRouter.get(['/parent', '/daily-parent'], requireParentAuth, handle(true));
pilotRouter.post(['/parent', '/daily-parent'], requireParentAuth, handle(true));
