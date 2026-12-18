import { Router, RequestHandler } from 'express';
import { pool } from '../db/pool';
import { requireParentAuth } from '../middleware/auth';
import { currentGrant } from '../lib/donetickKiosk';
import { boardEnabled, readBoard } from '../lib/donetickBoard';
import { fetchHistorySnapshot, SyncError } from '../lib/donetick';
import {
  check,
  applyShop,
  loadShop,
  markActive,
  notifyShop,
  present,
  shopActive,
  syncShop,
} from '../lib/shop';

export const shopRouter = Router();
let legacy = 0,
  switching = false;
// The deployed single backend drains in-flight legacy writes before changing units.
export const legacyGuard: RequestHandler = (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const path = req.path.toLowerCase();
  if (
    !(/^\/(rewards|points|tasks)(\/|$)/.test(path) && !/^\/tasks\/verify-parent-pin\/?$/.test(path)) &&
    !(path.startsWith('/users/') && req.method === 'DELETE') &&
    !/^\/donetick\/pilot\/mode\/?$/.test(path)
  )
    return next();
  if (switching || shopActive())
    return res.status(409).json({ error: 'Die neue Punkteverwaltung ist aktiv. Bitte neu laden.' });
  legacy++;
  let finished = false;
  const done = () => {
    if (!finished) {
      legacy--;
      finished = true;
    }
  };
  res.once('finish', done);
  res.once('close', done);
  next();
};
shopRouter.use((req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  if (
    req.method !== 'GET' &&
    (!req.is('application/json') ||
      req.get('X-Family-Action') !== '1' ||
      req.get('Sec-Fetch-Site') === 'cross-site')
  )
    return res.sendStatus(403);
  next();
});
const handle =
  (parent: boolean): RequestHandler =>
  async (req, res) => {
    const grant = parent ? undefined : currentGrant(req);
    const valid = () =>
      parent || (!!grant && currentGrant(req) === grant && req.get('X-Profile') === grant.child);
    const write = req.method === 'POST';
    if (!valid() || (write && !parent && grant?.id !== req.body?.grant))
      return res.status(403).json({ error: 'Bitte die eigene Figur neu auflegen.' });
    const activate = parent && write && req.body?.action === 'activate';
    if (activate && (switching || legacy || shopActive()))
      return res.status(409).json({ error: 'Umstellung läuft oder alte Buchung offen. Bitte neu laden.' });
    if (activate) switching = true;
    try {
      if (activate) {
        check(await boardEnabled(), 'Zuerst Donetick aktivieren.');
        const board = await readBoard();
        check(!board.tasks.some((t) => t.pending), 'Bitte offene Donetick-Aufgaben zuerst prüfen.');
        await fetchHistorySnapshot(process.env.DONETICK_URL ?? '', process.env.DONETICK_API_TOKEN ?? '');
      }
      if (!parent && !shopActive()) return res.sendStatus(404);
      if (parent && write && req.body?.action === 'sync') {
        await syncShop();
        return res.sendStatus(204);
      }
      const db = await pool.connect();
      try {
        await db.query(write ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const v = await loadShop(db, write);
        check(valid(), 'Bitte die Figur neu auflegen.');
        if (write) {
          if (activate) {
            const older = await db.query(`SELECT 1 FROM task_instances i JOIN task_templates t ON i.template_id=t.id
              WHERE i.completed_at IS NOT NULL AND i.approved_at IS NULL AND t.requires_approval LIMIT 1`);
            check(!older.rows.length, 'Bitte unter „Nutzer“ die alten offenen Aufgaben abschließen.');
          }
          await applyShop(db, v, req.body, grant?.child);
          check(valid(), 'Bitte die Figur neu auflegen.');
          await db.query('COMMIT');
          if (activate) markActive();
          notifyShop();
          return res.sendStatus(204);
        }
        const view = present(v, grant?.child);
        await db.query('COMMIT');
        check(valid(), 'Bitte die Figur neu auflegen.');
        return res.json({ ...view, grant: grant?.id, ttl: grant ? grant.expires - Date.now() : undefined });
      } catch (e) {
        await db.query('ROLLBACK');
        throw e;
      } finally {
        db.release();
      }
    } catch (e) {
      return res
        .status(e instanceof SyncError ? 409 : 503)
        .json({ error: e instanceof SyncError ? e.message : 'Buchungsstand prüfen. Bitte neu laden.' });
    } finally {
      if (activate) switching = false;
    }
  };
shopRouter.get('/parent', requireParentAuth, handle(true));
shopRouter.post('/parent', requireParentAuth, handle(true));
shopRouter.get('/child', handle(false));
shopRouter.post('/child', handle(false));
