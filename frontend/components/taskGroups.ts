// Visual prioritisation of a child's daily tasks.
//
// This module only decides WHERE a task is shown. Whether the child may act on
// it is still decided by the server (`available` in the NFC report). A task in
// the "now" group without a valid NFC grant is shown with "Figur auflegen".
//
// All dates are Berlin calendar dates (YYYY-MM-DD) and all times zero-padded
// Berlin wall-clock times (HH:MM), as delivered by board and report.
import { chronological } from './TaskPresentation';

// Mirrors the catch-up allowlist in backend/src/lib/donetickActions.ts.
// A test compares both lists so they cannot drift apart silently.
export const CATCH_UP_TITLES = [
  'Zimmer aufräumen',
  'Bett ab- und beziehen',
  'Geige üben',
  'Harfe üben',
  'Zimmermüll leeren',
];

export type GroupTask = {
  title: string;
  date?: string;
  start?: string | null;
  due?: string | null;
  pending?: boolean;
  blocked?: boolean;
  done?: boolean;
};

// now      – A: may be done now (time window open, or blocked/needs help)
// catchup  – B: from an earlier day, still allowed to be done today
// expired  – B: window or day is over, can no longer be done
// later    – C: window has not started yet
// waiting  – D: finished by the child, waiting for a parent
// done     – D: completed
export type Kind = 'now' | 'catchup' | 'expired' | 'later' | 'waiting' | 'done';

export function classify(task: GroupTask, today: string, time: string): Kind {
  if (task.done) return 'done';
  if (task.pending) return 'waiting';
  // Unclear transmissions must stay visible and are never hidden in "later".
  if (task.blocked) return 'now';
  const date = task.date || today;
  if (date < today) return CATCH_UP_TITLES.includes(task.title) ? 'catchup' : 'expired';
  if (date > today) return 'later';
  if (task.due && time > task.due) return 'expired';
  if (task.start && time < task.start) return 'later';
  return 'now';
}

export type Groups<T> = Record<Kind, T[]>;

// Every task lands in exactly one group. Order inside a group stays chronological.
export function groupTasks<T extends GroupTask>(tasks: T[], today: string, time: string): Groups<T> {
  const groups: Groups<T> = { now: [], catchup: [], expired: [], later: [], waiting: [], done: [] };
  for (const t of tasks) groups[classify(t, today, time)].push(t);
  for (const key of ['now', 'catchup', 'expired', 'later', 'waiting'] as const)
    groups[key].sort((a, b) =>
      chronological(
        { title: a.title, date: a.date, start: a.start, due: a.due },
        { title: b.title, date: b.date, start: b.start, due: b.due },
      ),
    );
  return groups;
}

// A recurring chore may have separate Donetick IDs for different weekdays.
// Keep each real appointment, but don't present the same overdue chore as a
// stack of identical cards. Exact repeated IDs are only one appointment.
export function catchupGroups<T extends GroupTask & { id: string | number }>(tasks: T[]): T[][] {
  const groups = new Map<string, T[]>();
  const seen = new Set<string | number>();
  for (const task of tasks) {
    if (seen.has(task.id)) continue;
    seen.add(task.id);
    const key = task.title.trim();
    const group = groups.get(key);
    if (group) group.push(task);
    else groups.set(key, [task]);
  }
  return [...groups.values()];
}

// Start of the next window among "later" tasks of today, if known.
export function nextStart(later: GroupTask[], today: string): string | undefined {
  return later
    .filter((t) => (t.date || today) === today && t.start)
    .map((t) => t.start!)
    .sort()[0];
}

const dateFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' });
const timeFormat = new Intl.DateTimeFormat('de-DE', {
  timeZone: 'Europe/Berlin',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
export function berlinNow(at = new Date()) {
  return { today: dateFormat.format(at), time: timeFormat.format(at) };
}
