import { absences, responsible, pendingDishwasher, dishwasher } from './absences';
import { allBreaks, pauseTask, hint, keepLunch } from './schoolDays';
import { pool } from '../db/pool';
import { Child, checkedOrigin, fetchTaskData, fetchHistory, linkChildren, SyncError } from './donetick';
import { formatDateInAppTz, getTodayInAppTz } from '../utils/date';
import { emitSSE } from '../sse';

const url = () => checkedOrigin(process.env.DONETICK_URL ?? '', process.env.DONETICK_API_TOKEN ?? '');
let ready: Promise<unknown> | undefined;
async function setup() {
  if (!ready)
    ready = pool.query('CREATE TABLE IF NOT EXISTS donetick_board (origin text PRIMARY KEY)').catch((e) => {
      ready = undefined;
      throw e;
    });
  await ready;
}
export async function boardEnabled() {
  if (process.env.DONETICK_ENABLED !== 'true') return false;
  await setup();
  return (await pool.query('SELECT origin FROM donetick_board WHERE origin=$1', [url()])).rows.length > 0;
}
export function regularId(id: number) {
  return !(process.env.DONETICK_TEST_IDS ?? '').split(',').map(Number).includes(id);
}
export async function readBoard(includeCredits = false) {
  const origin = url();
  const token = process.env.DONETICK_API_TOKEN!;
  const [{ snapshot }, children, history] = await Promise.all([
    fetchTaskData(origin, token),
    pool.query<Child>("SELECT id,name FROM users WHERE role='child'"),
    fetchHistory(origin, token, fetch, 2),
  ]);
  const links = linkChildren(children.rows, snapshot.members, process.env.DONETICK_USER_MAP ?? '');
  if (!links.length || links.some((c) => !c.remote))
    throw new SyncError('Bitte zuerst alle Kinder zuordnen.');
  const today = getTodayInAppTz();
  const school = allBreaks();
  const days = await absences();
  const waiting = new Map<number, (typeof links)[number]>();
  for (const t of snapshot.tasks) {
    if (t.pending && t.title === dishwasher && regularId(t.id)) {
      const performer = await pendingDishwasher(origin, t, links).catch(() => undefined);
      if (performer) waiting.set(t.id, performer);
    }
  }
  let needsParents = false;
  const tasks = snapshot.tasks.flatMap((t) => {
    const owner = waiting.get(t.id) ?? responsible(t, links, days, today);
    if (!owner && t.title === dishwasher && regularId(t.id) && t.date === today && !t.pending)
      needsParents = true;
    if (!owner || !regularId(t.id) || !t.date || (!t.pending && t.date > today)) return [];
    if (pauseTask(t, school, keepLunch(owner.id))) return [];
    return [
      {
        id: 'dt-' + t.id,
        assigned_to: owner.id,
        title: t.title,
        available_from: t.start,
        due_time: t.due,
        date: t.date,
        approval: t.approval,
        pending: t.pending,
        completed_at: null as string | null,
        points: 0,
      },
    ];
  });
  const events = (history as { res?: unknown[] })?.res;
  if (!Array.isArray(events)) throw new SyncError('Verlauf nicht erreichbar.');
  const seen = new Set<number>();
  const refs = new Map<string, (typeof tasks)[number]>();
  for (const e of events as Record<string, unknown>[]) {
    if (
      e?.status !== 1 ||
      typeof e.performedAt !== 'string' ||
      typeof e.id !== 'number' ||
      seen.has(e.id) ||
      !Number.isFinite(Date.parse(e.performedAt)) ||
      formatDateInAppTz(new Date(e.performedAt)) !== today
    )
      continue;
    const task = snapshot.tasks.find((t) => t.id === e.choreId);
    const owner = links.find((c) => c.remote === e.completedBy);
    if (!owner || !task || !regularId(task.id)) continue;
    seen.add(e.id);
    const done = {
      id: 'done-' + e.id,
      assigned_to: owner.id,
      title: task.title,
      available_from: null,
      due_time: null,
      date: today,
      approval: false,
      pending: false,
      completed_at: e.performedAt,
      points: 0,
    };
    tasks.push(done);
    refs.set('donetick:family:' + task.id + ':' + e.id, done);
  }
  if (includeCredits && refs.size) {
    // A completed chore may still be awaiting the asynchronous shop sync.
    const credits = await pool.query<{ external_ref: string; user_id: string; points: number }>(
      'SELECT external_ref,user_id,points FROM point_events WHERE external_ref = ANY($1::text[]) AND points > 0',
      [Array.from(refs.keys())],
    );
    for (const credit of credits.rows) {
      const done = refs.get(credit.external_ref);
      if (done && done.assigned_to === credit.user_id) done.points = credit.points;
    }
  }
  tasks.sort((a, b) => a.date.localeCompare(b.date) || (a.due_time ?? '').localeCompare(b.due_time ?? ''));
  return { today, tasks, needsParents, schoolHint: hint(today, school) };
}
export async function setBoard(enabled: boolean) {
  await setup();
  const origin = url();
  if (enabled) {
    if (!process.env.DONETICK_WRITE_TOKEN?.trim()) throw new SyncError('Schreibschlüssel fehlt.');
    await readBoard();
    await pool.query('INSERT INTO donetick_board(origin) VALUES ($1) ON CONFLICT DO NOTHING', [origin]);
  } else await pool.query('DELETE FROM donetick_board WHERE origin=$1', [origin]);
  emitSSE({ type: 'donetick_updated' });
}
