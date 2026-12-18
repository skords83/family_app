import { responsible, type Absence } from './absences';
import { SyncError, parseTasks, linkChildren } from './donetick';
import { APP_TZ, formatDateInAppTz } from '../utils/date';

type Actor = { kind: 'child'; sessionUserId: string } | { kind: 'parent' };
type Action = 'do' | 'approve' | 'reject';
const clock = new Intl.DateTimeFormat('de-DE', {
  timeZone: APP_TZ,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

// Actor and links must come from verified server-side sessions and configuration.
// Use a fresh task and the version that was visible when the user clicked.
export function planAction(
  raw: Record<string, unknown>,
  links: ReturnType<typeof linkChildren>,
  actor: Actor,
  action: Action,
  expectedVersion: number,
  now: Date,
  days: Absence[] = [],
) {
  const task = parseTasks({ res: [raw] })[0];
  if (
    !task ||
    !Number.isSafeInteger(expectedVersion) ||
    expectedVersion <= 0 ||
    raw.syncVersion !== expectedVersion
  )
    throw new SyncError('Aufgabe wurde geändert. Bitte neu laden.');
  const actionOptions = {
    syncVersion: expectedVersion,
    createdAt: now.toISOString(),
    nextDueDate: raw.nextDueDate,
  };
  const path = '/api/v1/chores/' + task.id + '/';
  if (action === 'do') {
    const remote = actor.kind === 'child' ? links.find((c) => c.id === actor.sessionUserId)?.remote : null;
    const time = clock.format(now);
    const today = formatDateInAppTz(now);
    const carry =
      task.date &&
      task.date < today &&
      ['Zimmer aufräumen', 'Bett ab- und beziehen', 'Geige üben', 'Harfe üben', 'Zimmermüll leeren'].includes(
        task.title,
      );
    if (
      !remote ||
      remote !== responsible(task, links, days, today)?.remote ||
      raw.status !== 0 ||
      (!carry && task.date !== today) ||
      !task.due ||
      (!carry && time > task.due) ||
      (task.start && time < task.start)
    )
      throw new SyncError('Aufgabe ist für dieses Kind gerade nicht verfügbar.');
    return { path: path + 'do', body: { completedBy: remote, actionOptions } };
  }
  if (actor.kind !== 'parent' || !task.pending || !task.approval || !['approve', 'reject'].includes(action))
    throw new SyncError('Keine offene Elternprüfung.');
  return { path: path + action, body: { actionOptions } };
}
