import { Pool } from 'pg';
import { Child, fetchHistory, fetchHistorySnapshot, linkChildren, SyncError } from './donetick';
import { creditHistory } from './donetickHistory';

type Source = { instance: string; origin: string; token: string; map: string; cutover: Date };
// Called only by the future cutover worker, never from the pilot routes.
// Capture the start of the pull, so changes during the read remain eligible.
export async function catchUp(db: Pick<Pool, 'query'>, source: Source, now = new Date(), request = fetch) {
  const { origin, instance, token, map, cutover } = source;
  const saved = await db.query('SELECT cutover,checked_until FROM donetick_sync_progress WHERE instance=$1', [
    instance,
  ]);
  const last = saved.rows[0];
  if (last && new Date(last.cutover).getTime() !== cutover.getTime())
    throw new SyncError('Abweichender Umstellungszeitpunkt.');
  const from = last ? new Date(last.checked_until) : cutover;
  const elapsed = now.getTime() - from.getTime();
  if (!Number.isFinite(elapsed) || elapsed < 0) throw new SyncError('Zeitpunkt des Abgleichs prüfen.');
  // Upstream filters by updated_at. Include late approvals and an overlap across DST.
  const days = Math.ceil(elapsed / 86400000) + 2;
  const [snapshot, payload, children] = await Promise.all([
    fetchHistorySnapshot(origin, token, request),
    fetchHistory(origin, token, request, days),
    db.query<Child>("SELECT id,name FROM users WHERE role='child'"),
  ]);
  const links = linkChildren(children.rows, snapshot.members, map);
  if (!links.some((c) => c.remote !== null)) throw new SyncError('Zuordnung fehlt.');
  const tests = (process.env.DONETICK_TEST_IDS ?? '').split(',').map(Number);
  const rows = (payload as {res?:Record<string,unknown>[]})?.res;
  const filtered = Array.isArray(rows) ? {res: rows.filter(row => !tests.includes(Number(row?.choreId)))} : payload;
  const result = await creditHistory(db, filtered, snapshot, links, instance, cutover, now);
  // Crashes or ambiguous rows leave the cursor in place. Earlier credits are safe to replay.
  if (!result.review.length) {
    const updated = await db.query(
      `INSERT INTO donetick_sync_progress(instance,cutover,checked_until) VALUES ($1,$2,$3)
 ON CONFLICT(instance) DO UPDATE SET checked_until=GREATEST(donetick_sync_progress.checked_until,EXCLUDED.checked_until)
 WHERE donetick_sync_progress.cutover=EXCLUDED.cutover RETURNING instance`,
      [instance, cutover, now],
    );
    if (!updated.rows.length) throw new SyncError('Umstellungszeitpunkt prüfen.');
  }
  return result;
}
