import { APP_TZ, formatDateInAppTz } from '../utils/date';
import { checkedOrigin, SyncError } from './donetick';

type Raw = Record<string, unknown>;
const daily = new Set([
  'Bett richten',
  'Zähneputzen morgens',
  'Zähneputzen abends',
  'Zahnspange',
  'Windel ausziehen',
  'Schmutzwäsche wegpacken',
]);
const school = new Set(['Brotdose auspacken', 'Hausaufgaben', 'Schulranzen packen']);
const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const time = new Intl.DateTimeFormat('en-GB', {
  timeZone: APP_TZ,
  hourCycle: 'h23',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});
const positive = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) > 0;
export type Step = {
  id: number;
  title: string;
  version: number;
  date: string;
  next: string;
  owner: number;
  nextOwner: number;
  rotation: boolean;
  waiting: boolean;
};

// Keep the Berlin wall clock across both DST transitions. Never guess an
// ambiguous or nonexistent 02:xx appointment.
function nextDate(due: Date, weekdays: string[], first = 1) {
  const day = formatDateInAppTz(due);
  const clock = time.format(due);
  for (let offset = first; offset <= first + 6; offset++) {
    const d = new Date(day + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + offset);
    if (!weekdays.includes(days[d.getUTCDay()])) continue;
    const date = d.toISOString().slice(0, 10);
    const times = ['+01:00', '+02:00']
      .map((zone) => new Date(date + 'T' + clock + zone))
      .filter((t) => formatDateInAppTz(t) === date && time.format(t) === clock);
    return times.length === 1 ? times[0].toISOString() : undefined;
  }
}
// This separate path only applies to an explicitly excused date. Never
// add these catch-up chores to the ordinary daily rollover allowlist.
export function excusedStep(row: Raw, children: Set<number>): Step | undefined {
  if (row.status !== 0 || typeof row.name !== 'string' ||
      !['Bett ab- und beziehen', 'Geige üben', 'Harfe üben', 'Zimmer aufräumen', 'Zimmermüll leeren'].includes(row.name)) return;
  return scheduleStep(row, children, true);
}

export function planStep(row: Raw, children: Set<number>): Step | undefined {
  return scheduleStep(row, children, false);
}

function scheduleStep(row: Raw, children: Set<number>, excused: boolean): Step | undefined {
  const fortnight = excused && row.name === 'Bett ab- und beziehen';
  const { id, name, assignedTo: owner, nextDueDate, syncVersion: version } = row;
  const meta = row.frequencyMetadata as Raw | undefined;
  if (
    !positive(id) ||
    !positive(owner) ||
    !children.has(owner) ||
    !positive(version) ||
    typeof name !== 'string' ||
    row.isActive !== true ||
    row.frequency !== (fortnight ? 14 : 1) ||
    row.isRolling !== false ||
    meta?.timezone !== APP_TZ ||
    typeof nextDueDate !== 'string' ||
    !/(Z|[+-]\d\d:\d\d)$/.test(nextDueDate) ||
    !Number.isFinite(Date.parse(nextDueDate))
  )
    return;
  const due = new Date(nextDueDate);
  const rotation = name === 'Geschirrspüler ausräumen';
  let nextOwner = owner;
  let schedule = days;
  if (rotation) {
    const policy = row.assignmentRotation as Raw | undefined;
    const order = policy?.order;
    if (
      row.frequencyType !== 'daily' ||
      row.assignStrategy !== 'round_robin' ||
      policy?.mode !== 'default' ||
      !Array.isArray(order) ||
      order.length < 2 ||
      new Set(order).size !== order.length ||
      !order.includes(owner) ||
      !order.every((n) => children.has(n))
    )
      return;
    nextOwner = order[(order.indexOf(owner) + 1) % order.length];
  } else {
    if ((!excused && row.points !== 0) || row.assignStrategy !== 'keep_last_assigned' || row.assignmentRotation != null)
      return;
    if (fortnight) {
      if (row.frequencyType !== 'interval' || meta.unit !== 'days') return;
    } else if (excused || school.has(name)) {
      if (
        row.frequencyType !== 'days_of_the_week' ||
        meta.weekPattern !== 'every_week' ||
        !Array.isArray(meta.days) ||
        !meta.days.length ||
        !meta.days.every((d) => days.includes(d))
      )
        return;
      schedule = meta.days;
    } else if (!daily.has(name) || row.frequencyType !== 'daily') return;
  }
  const next = nextDate(due, schedule, fortnight ? 14 : 1);
  if (!next) return;
  return {
    id,
    title: name,
    owner,
    nextOwner,
    version,
    date: formatDateInAppTz(due),
    next,
    rotation,
    waiting: row.status !== 0,
  };
}
export function forecast(step: Step, raw: Raw, children: Set<number>, today: string) {
  let cursor = step;
  for (let count = 1; count <= 31; count++) {
    const date = formatDateInAppTz(new Date(cursor.next));
    if (date >= today) return { date, owner: cursor.nextOwner, count };
    const next = planStep({ ...raw, nextDueDate: cursor.next, assignedTo: cursor.nextOwner }, children);
    if (!next) return;
    cursor = next;
  }
}
export async function skipStep(step: Step, origin: string, token: string, now: Date, request = fetch) {
  if (step.waiting || step.date >= formatDateInAppTz(now)) throw new SyncError('Termin bleibt offen.');
  const response = await request(checkedOrigin(origin, token) + '/api/v1/chores/' + step.id + '/skip', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    headers: { secretkey: token, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      actionOptions: { createdAt: now.toISOString(), nextDueDate: step.next, syncVersion: step.version },
    }),
  });
  if (!response.ok) throw new SyncError('Überspringen abgelehnt (HTTP ' + response.status + ').');
  const row = ((await response.json()) as { res?: Raw })?.res;
  if (
    row?.id !== step.id ||
    row.status !== 0 ||
    row.assignedTo !== step.nextOwner ||
    !positive(row.syncVersion) ||
    row.syncVersion <= step.version ||
    typeof row.nextDueDate !== 'string' ||
    Date.parse(row.nextDueDate) !== Date.parse(step.next)
  )
    throw new SyncError('Termin oder Rotation weicht ab. Bitte in Donetick prüfen.');
  return row as Raw;
}
