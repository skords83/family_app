import { pointReport } from '../lib/pointReport';
import { changePractice, practiceView } from '../lib/practice';
import { bonusView, changeBonus } from '../lib/bonus';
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
  publicCatalog,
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
  (parent: boolean, mode: 'shop' | 'bonus' | 'practice' = 'shop'): RequestHandler =>
  async (req, res) => {
    const grant = parent ? undefined : currentGrant(req);
    const valid = () =>
      parent || (!!grant && currentGrant(req) === grant && req.get('X-Profile') === grant.child);
    const write = req.method === 'POST';
    if (!valid() || (write && !parent && grant?.id !== req.body?.grant))
      return res.status(403).json({ error: 'Bitte die eigene Figur neu auflegen.' });
    const activate = mode === 'shop' && parent && write && req.body?.action === 'activate';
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
      if ((mode !== 'shop' || !parent) && !shopActive()) return res.sendStatus(404);
      if (mode === 'shop' && parent && write && req.body?.action === 'sync') {
        await syncShop();
        return res.sendStatus(204);
      }
      // Never hold the database lock during a Donetick request.
      const board =
        mode === 'bonus' && write && !parent && req.body?.action === 'take' ? await readBoard() : undefined;
      const db = await pool.connect();
      try {
        await db.query(write ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const v = await loadShop(db, write);
        check(valid(), 'Bitte die Figur neu auflegen.');
        if (mode === 'practice') {
          check(v.state.started);
          if (write) await changePractice(db, v.accounts, req.body, grant?.child);
          const data = write ? undefined : await practiceView(db, v.accounts, grant?.child);
          check(valid(), 'Bitte deine Figur neu auflegen.');
          await db.query('COMMIT');
          if (write) {
            if (req.body.action === 'confirm') notifyShop();
            return res.sendStatus(204);
          }
          check(valid());
          return res.json({ ...data, grant: grant?.id, ttl: grant ? grant.expires - Date.now() : undefined });
        }
        if (mode === 'bonus') {
          check(v.state.started && (parent || v.accounts.some((a) => a.id === grant?.child)));
          if (write) await changeBonus(db, v.accounts, req.body, grant?.child, board);
          const items = write ? undefined : await bonusView(db, v.accounts, grant?.child);
          check(valid(), 'Bitte die Figur neu auflegen.');
          await db.query('COMMIT');
          if (write) {
            notifyShop();
            return res.sendStatus(204);
          }
          return res.json({ items, grant: grant?.id, ttl: grant ? grant.expires - Date.now() : undefined });
        }
        if (write) {
          if (activate) {
            const older =
              await db.query(`SELECT 1 FROM task_instances i JOIN task_templates t ON i.template_id=t.id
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
        const report = parent && req.query.report === '1' ? await pointReport(db, v) : undefined;
        await db.query('COMMIT');
        check(valid(), 'Bitte die Figur neu auflegen.');
        return res.json({ ...view, report, grant: grant?.id, ttl: grant ? grant.expires - Date.now() : undefined });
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
shopRouter.get('/catalog', (_req, res) => res.json(publicCatalog()));
shopRouter.get('/parent', requireParentAuth, handle(true));
shopRouter.post('/parent', requireParentAuth, handle(true));
shopRouter.get('/child', handle(false));
shopRouter.post('/child', handle(false));

shopRouter.get('/bonus/parent', requireParentAuth, handle(true, 'bonus'));
shopRouter.post('/bonus/parent', requireParentAuth, handle(true, 'bonus'));
shopRouter.get('/bonus/child', handle(false, 'bonus'));
shopRouter.post('/bonus/child', handle(false, 'bonus'));

shopRouter.get('/practice/parent', requireParentAuth, handle(true, 'practice'));
shopRouter.post('/practice/parent', requireParentAuth, handle(true, 'practice'));
shopRouter.get('/practice/child', handle(false, 'practice'));
shopRouter.post('/practice/child', handle(false, 'practice'));
