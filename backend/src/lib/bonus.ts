import { randomUUID } from 'node:crypto';
import catalog from './bonusCatalog.json';
import { APP_TZ, formatDateInAppTz, getDayOfWeek } from '../utils/date';
import { check, DB } from './shop';
import type { readBoard } from './donetickBoard';

type Board = Awaited<ReturnType<typeof readBoard>>;
type Entry = (typeof catalog)[number];
type Slot = {
  status: 'closed' | 'open' | 'held' | 'pending' | 'paid';
  period: string;
  version: string;
  owner?: string;
  expires?: number;
  returned?: boolean;
  paidOn?: string;
};
type Slots = Record<string, Slot>;
type Child = { id: string; name: string };
type Action = { action: string; key: string; version: string };
const clock = new Intl.DateTimeFormat('de-DE', {
  timeZone: APP_TZ,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export function dueNow(board: Board, child: string, now: Date) {
  const today = formatDateInAppTz(now);
  check(board.today === today, 'Der Tag hat gewechselt. Bitte neu laden.');
  const time = clock.format(now);
  return board.tasks.filter(
    (t) =>
      t.assigned_to === child &&
      !t.completed_at &&
      !t.pending &&
      (t.date < today ||
        (t.date === today &&
          (!t.available_from || t.available_from <= time) &&
          (!t.due_time || time <= t.due_time))),
  );
}
function periodOf(item: Entry, today: string) {
  if (item.frequency === 'täglich') return today;
  if (item.frequency !== 'wöchentlich') return 'manual';
  const date = new Date(today + 'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() - ((getDayOfWeek(today) + 6) % 7));
  return formatDateInAppTz(date);
}

// One slot per household task, except for the children's own rooms. Expiry is
// computed on every read and write, so it works across restarts without a timer.
function current(item: Entry, stored: Slot | undefined, now: Date): Slot {
  const period = periodOf(item, formatDateInAppTz(now));
  if (stored?.status === 'pending' || (stored?.status === 'held' && stored.expires! > now.getTime()))
    return stored;
  if (stored?.period === period && stored.status !== 'held') return stored;
  return {
    period,
    status: period === 'manual' && !stored ? 'closed' : 'open',
    version: period + ':' + (stored?.version ?? 'initial'),
  };
}
function options(slots: Slots, children: Child[], now: Date, child?: string) {
  return catalog.flatMap((item) => {
    const people = item.individual ? children.filter((c) => !child || child === c.id) : [undefined];
    return people.map((person) => {
      const key = item.id + (person ? ':' + person.id : '');
      return { key, item, person, slot: current(item, slots[key], now) };
    });
  });
}
export async function bonusView(db: DB, children: Child[], child?: string, now = new Date()) {
  const slots: Slots = (await db.query('SELECT bonus FROM family_shop WHERE singleton')).rows[0].bonus;
  const today = formatDateInAppTz(now);
  return options(slots, children, now, child)
    .filter(
      ({ slot }) =>
        !child ||
        slot.status === 'open' ||
        (slot.owner === child && (slot.status !== 'paid' || slot.paidOn === today)),
    )
    .map(({ key, item, person, slot }) => ({
      key,
      ...item,
      version: slot.version,
      status: slot.status,
      returned: slot.returned,
      remaining: slot.expires ? Math.max(0, slot.expires - now.getTime()) : undefined,
      name: child ? undefined : (person?.name ?? children.find((c) => c.id === slot.owner)?.name),
    }));
}

// Caller holds the family_shop row lock in the same transaction as the credit.
export async function changeBonus(
  db: DB,
  children: Child[],
  request: Action,
  child?: string,
  board?: Board,
  now = new Date(),
) {
  const slots: Slots = (await db.query('SELECT bonus FROM family_shop WHERE singleton FOR UPDATE')).rows[0]
    .bonus;
  const entry = options(slots, children, now, child).find((o) => o.key === request.key);
  check(entry && entry.slot.version === request.version, 'Aufgabe nicht mehr verfügbar. Bitte neu laden.');
  const { key, item, slot } = entry;
  const { action } = request;
  const next: Slot = { period: slot.period, version: randomUUID(), status: 'open' };
  const hold = (owner: string, returned = false) =>
    Object.assign(next, { status: 'held', owner, returned, expires: now.getTime() + 30 * 60000 });
  if (child) {
    check(children.some((c) => c.id === child));
    if (action === 'take') {
      check(slot.status === 'open' && board);
      const due = dueNow(board, child, now);
      check(!due.length, 'Zuerst erledigen · ' + due.map((t) => t.title).join(', '));
      hold(child);
    } else {
      check(slot.status === 'held' && slot.owner === child && (action === 'submit' || action === 'release'));
      if (action === 'submit') Object.assign(next, { status: 'pending', owner: child });
    }
  } else if (action === 'approve' || action === 'return') {
    const owner = slot.owner;
    check(slot.status === 'pending' && owner && children.some((c) => c.id === owner));
    if (action === 'return') hold(owner, true);
    else {
      await db.query('INSERT INTO point_events(user_id,points,reason,external_ref) VALUES($1,$2,$3,$4)', [
        owner,
        item.points,
        'Bonus · ' + item.title,
        'bonus:' + slot.version,
      ]);
      Object.assign(next, { status: 'paid', owner, paidOn: formatDateInAppTz(now) });
    }
  } else if (action === 'open') {
    check(slot.period === 'manual' && (slot.status === 'closed' || slot.status === 'paid'));
  } else if (action === 'close') {
    check(slot.period === 'manual' && slot.status === 'open');
    next.status = 'closed';
  } else {
    check(false);
  }
  slots[key] = next;
  await db.query('UPDATE family_shop SET bonus=$1 WHERE singleton', [JSON.stringify(slots)]);
}
