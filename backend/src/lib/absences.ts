import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { pool } from '../db/pool';
import { requireParentAuth } from '../middleware/auth';
import { emitSSE } from '../sse';
import { getTodayInAppTz } from '../utils/date';
import { shift } from './schoolDays';
import { Chore, linkChildren, fetchChoreHistory, SyncError } from './donetick';

const modes = ['sick', 'grandparents', 'away', 'school'] as const;
type Mode = (typeof modes)[number];
export type Absence = { child: string; day: string; mode: Mode };
type Links = ReturnType<typeof linkChildren>;
export const dishwasher = 'Geschirrspüler ausräumen';
const hygiene = new Set(['Zahnspange', 'Zähneputzen morgens', 'Zähneputzen abends', 'Windel ausziehen']);
export function off(days: Absence[], id: string, date: string) {
  const m = days.find((a) => a.child === id && a.day === date)?.mode;
  return m && m !== 'school';
}
export function paused(days: Absence[], id: string, title: string, date: string) {
  const mode = days.find((a) => a.child === id && a.day === date)?.mode;
  if (mode === 'away' || mode === 'grandparents') return true;
  if (mode === 'sick' && !hygiene.has(title)) return true;
  if (title === 'Schulranzen packen') return days.some((a) => a.child === id && a.day === shift(date, 1));
  return mode === 'school' && (title === 'Hausaufgaben' || title === 'Brotdose auspacken');
}
function rotation(t: Chore, links: Links) {
  return (
    t.title === dishwasher &&
    t.owner !== null &&
    t.frequency === 'daily' &&
    t.rotation.includes(t.owner) &&
    new Set(t.rotation).size === t.rotation.length &&
    t.rotation.every((id) => links.some((c) => c.remote === id))
  );
}
export function responsible(t: Chore, links: Links, days: Absence[], today: string) {
  const owner = links.find((c) => c.remote !== null && c.remote === t.owner);
  if (!owner || t.pending || !t.date) return owner;
  if (t.title === dishwasher) {
    if (!off(days, owner.id, today)) return owner;
    if (!rotation(t, links)) return;
    const start = t.rotation.indexOf(t.owner!);
    for (let i = 1; i < t.rotation.length; i++) {
      const next = links.find((c) => c.remote === t.rotation[(start + i) % t.rotation.length]);
      if (next && !off(days, next.id, today)) return next;
    }
    return;
  }
  if (paused(days, owner.id, t.title, t.date)) return;
  if (t.date < today && off(days, owner.id, today) && paused(days, owner.id, t.title, today)) return;
  return owner;
}
// The submitter remains the reviewer-visible owner even if the absence ends before approval.
export async function pendingDishwasher(origin: string, t: Chore, links: Links) {
  const pending = (await fetchChoreHistory(origin, process.env.DONETICK_API_TOKEN ?? '', t.id)).filter(
    (r) => r.choreId === t.id && r.status === 3,
  );
  const performer = links.find((c) => c.remote !== null && c.remote === pending[0]?.completedBy);
  if (
    !performer ||
    !rotation(t, links) ||
    !t.rotation.includes(performer.remote!) ||
    pending.some((r) => r.id !== pending[0].id || r.completedBy !== performer.remote)
  )
    throw new SyncError('Erlediger unklar. Bitte direkt in Donetick prüfen.');
  return performer;
}
let ready: Promise<unknown> | undefined;
async function setup() {
  if (!ready)
    ready = pool
      .query(
        `CREATE TABLE IF NOT EXISTS family_absences(
 child text NOT NULL,day date NOT NULL,mode text NOT NULL,period uuid NOT NULL,PRIMARY KEY(child,day))`,
      )
      .catch((e) => {
        ready = undefined;
        throw e;
      });
  await ready;
}
// Keep a short catch-up window for offline rollover, never truncate active periods.
let cleanedOn = '';
export async function absences() {
  await setup();
  const today = getTodayInAppTz();
  if (cleanedOn !== today) {
    await pool.query(
      `DELETE FROM family_absences WHERE period IN (
         SELECT period FROM family_absences GROUP BY period HAVING max(day) < $1::date - 31
       )`,
      [today],
    );
    cleanedOn = today;
  }
  return (
    await pool.query<Absence>("SELECT child,mode,to_char(day,'YYYY-MM-DD') AS day FROM family_absences")
  ).rows;
}
function valid(day: unknown): day is string {
  return (
    typeof day === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    Number.isFinite(Date.parse(day)) &&
    shift(day, 0) === day
  );
}
export const absenceRouter = Router();
absenceRouter.use(requireParentAuth);
absenceRouter.all('/', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    await setup();
    const today = getTodayInAppTz();
    const { rows: children } = await pool.query("SELECT id,name FROM users WHERE role='child' ORDER BY name");
    if (req.method === 'POST') {
      if (
        req.get('Sec-Fetch-Site') === 'cross-site' ||
        !req.is('application/json') ||
        req.get('X-Family-Action') !== '1'
      )
        return res.sendStatus(403);
      const { period, child, mode, start, end } = req.body ?? {};
      if (period !== undefined) {
        if (typeof period !== 'string' || !/^[a-f0-9-]{36}$/.test(period)) return res.sendStatus(400);
        const deleted = await pool.query(
          'DELETE FROM family_absences WHERE period::text=$1 AND day >= $2 RETURNING child',
          [period, today],
        );
        if (!deleted.rows.length) return res.sendStatus(409);
      } else {
        if (
          !children.some((c) => c.id === child) ||
          !modes.includes(mode) ||
          !valid(start) ||
          !valid(end) ||
          start < today ||
          end < start ||
          end > shift(start, 365)
        )
          return res.sendStatus(400);
        await pool.query(
          `INSERT INTO family_absences(child,mode,period,day)
 SELECT $1,$2,$3,$4::date+n FROM generate_series(0,$5::date-$4::date) n`,
          [child, mode, randomUUID(), start, end],
        );
      }
      emitSSE({ type: 'donetick_updated' });
    } else if (req.method !== 'GET') return res.sendStatus(405);
    const { rows: periods } = await pool.query(
      `SELECT child,mode,period,to_char(min(day),'YYYY-MM-DD') AS start,to_char(max(day),'YYYY-MM-DD') AS "end"
 FROM family_absences GROUP BY child,mode,period HAVING max(day)>=$1 ORDER BY min(day)`,
      [today],
    );
    return res.json({ children, today, periods });
  } catch (e) {
    return res.sendStatus((e as { code?: string })?.code === '23505' ? 409 : 503);
  }
});
