import { APP_TZ, formatDateInAppTz } from '../utils/date';

export type Member = { id: number; name: string };
export type Child = { id: string; name: string };
export type Entry = {
  title: string;
  due: string | null;
  start: string | null;
  points: number;
  approval: boolean;
  pending: boolean;
};
export type LocalTask = Entry & { child: string };
export type Chore = Entry & {
  id: number;
  owner: number | null;
  date: string | null;
  frequency: string;
  rotation: number[];
};
export type Snapshot = { at: string; members: Member[]; tasks: Chore[] };
export class SyncError extends Error {}

function invalid(): never {
  throw new SyncError('Unerwartetes Datenformat von Donetick.');
}
function positive(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
}
function list(payload: unknown) {
  const rows = (payload as { res?: unknown })?.res;
  if (!Array.isArray(rows) || rows.some((x) => !x || typeof x !== 'object')) invalid();
  return rows as Record<string, unknown>[];
}
const clock = new Intl.DateTimeFormat('de-DE', {
  timeZone: APP_TZ,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export function parseTasks(payload: unknown): Chore[] {
  const seen = new Set<number>();
  return list(payload)
    .filter((row) => row.isActive !== false)
    .map((row) => {
      const { id, name, nextDueDate, assignedTo, requireApproval } = row;
      const points = row.points ?? 0;
      if (
        !positive(id) ||
        seen.has(id) ||
        typeof name !== 'string' ||
        !name.trim() ||
        (assignedTo != null && !positive(assignedTo)) ||
        typeof requireApproval !== 'boolean' ||
        typeof points !== 'number' ||
        !Number.isSafeInteger(points)
      )
        invalid();
      seen.add(id);
      if (
        nextDueDate != null &&
        (typeof nextDueDate !== 'string' ||
          !/(Z|[+-]\d\d:\d\d)$/.test(nextDueDate) ||
          !Number.isFinite(Date.parse(nextDueDate)))
      )
        invalid();
      const date = typeof nextDueDate === 'string' ? new Date(nextDueDate) : null;
      const order = (row.assignmentRotation as { order?: unknown } | null)?.order;
      const start =
        typeof row.description === 'string'
          ? (/^Ab ((?:[01]\d|2[0-3]):[0-5]\d) Uhr\.?$/i.exec(row.description.trim())?.[1] ?? null)
          : null;
      return {
        id,
        title: name.trim(),
        owner: assignedTo ?? null,
        points,
        approval: requireApproval,
        pending: row.status === 3,
        date: date ? formatDateInAppTz(date) : null,
        due: date ? clock.format(date) : null,
        start,
        frequency: typeof row.frequencyType === 'string' ? row.frequencyType : '',
        rotation: Array.isArray(order) && order.every(positive) ? order : [],
      };
    });
}

// Fixed paths only. Never forward a credential across a redirect.
export function checkedOrigin(origin: string, token: string) {
  const base = origin.replace(/\/$/, '');
  if (
    !/^https:\/\/[a-z\d.-]+(?::\d+)?$/i.test(base) &&
    !/^http:\/\/(donetick-app|localhost|127\.0\.0\.1):\d+$/.test(base)
  )
    throw new SyncError('Donetick-URL prüfen. Bitte nur den Ursprung ohne Pfad angeben.');
  if (!token.trim()) throw new SyncError('Donetick-Token fehlt.');
  return base;
}
function reader(origin: string, token: string, request: typeof fetch) {
  const base = checkedOrigin(origin, token);
  const signal = AbortSignal.timeout(10000);
  return async (path: string) => {
    const response = await request(base + path, {
      method: 'GET',
      redirect: 'error',
      signal,
      headers: { secretkey: token, Accept: 'application/json' },
    });
    if (!response.ok)
      throw new SyncError('Donetick meldet HTTP ' + response.status + '. Zugang und URL prüfen.');
    return response.json();
  };
}
export async function fetchChoreHistory(origin: string, token: string, id: number) {
  if (!positive(id)) invalid();
  return list(await reader(origin, token, fetch)('/api/v1/chores/' + id + '/history'));
}
export async function fetchHistory(
  origin: string,
  token: string,
  request = fetch,
  days = 8,
): Promise<unknown> {
  if (!positive(days)) invalid();
  return reader(origin, token, request)('/api/v1/chores/history?members=true&limit=' + days);
}
export async function fetchTaskData(origin: string, token: string, request = fetch) {
  const read = reader(origin, token, request);
  const [users, chores] = await Promise.all([read('/api/v1/circles/members'), read('/api/v1/chores/')]);
  const members = list(users).map((row) => {
    const name = row.displayName || row.username;
    if (!positive(row.userId) || typeof name !== 'string' || !name.trim()) invalid();
    return { id: row.userId, name: name.trim() };
  });
  if (!members.length || new Set(members.map((m) => m.id)).size !== members.length) invalid();
  const snapshot = { at: new Date().toISOString(), members, tasks: parseTasks(chores) };
  return { snapshot, raw: list(chores).filter((row) => row.isActive !== false) };
}
export async function fetchSnapshot(origin: string, token: string, request = fetch): Promise<Snapshot> {
  return (await fetchTaskData(origin, token, request)).snapshot;
}

// Only history consumers need completed one-offs. Never expose archived tasks in the daily list.
export async function fetchHistorySnapshot(
  origin: string,
  token: string,
  request = fetch,
): Promise<Snapshot> {
  const [snapshot, archive] = await Promise.all([
    fetchSnapshot(origin, token, request),
    reader(origin, token, request)('/api/v1/chores/archived'),
  ]);
  const active = new Set(snapshot.tasks.map((task) => task.id));
  const once = list(archive).filter(
    (row) => row.isActive === false && row.frequencyType === 'once' && !active.has(Number(row.id)),
  );
  const archived = parseTasks({ res: once.map((row) => ({ ...row, isActive: true })) });
  return { ...snapshot, tasks: [...snapshot.tasks, ...archived] };
}

const norm = (s: string) => s.trim().toLocaleLowerCase('de-DE').replace(/\s+/g, ' ');
export function linkChildren(children: Child[], members: Member[], raw: string) {
  const links = new Map<string, number>();
  const used = new Set<number>();
  for (const pair of raw.trim() ? raw.split(',') : []) {
    const [remote, local, ...rest] = pair.trim().split('=');
    const id = Number(remote);
    if (
      !/^\d+$/.test(remote) ||
      rest.length ||
      used.has(id) ||
      links.has(local) ||
      !members.some((m) => m.id === id) ||
      !children.some((c) => c.id === local)
    )
      throw new SyncError('Zuordnung ungültig. IDs und doppelte Einträge prüfen.');
    links.set(local, id);
    used.add(id);
  }
  return children.map((child) => {
    const candidates = members.filter((m) => norm(m.name) === norm(child.name) && !used.has(m.id));
    const unique = children.filter((c) => norm(c.name) === norm(child.name)).length === 1;
    return {
      ...child,
      remote: links.get(child.id) ?? null,
      suggestion: !links.has(child.id) && unique && candidates.length === 1 ? candidates[0].id : null,
    };
  });
}

function key(row: Entry) {
  let name = norm(row.title);
  if (name === 'zähneputzen' && row.due) name += row.due < '12:00' ? ' morgens' : ' abends';
  if (name === 'geschirrspüler') return 'geschirrspüler ausräumen';
  if (name === 'müll rausbringen') return 'zimmermüll leeren';
  return name;
}

// Match only for display. A title never establishes a persistent identity.
export function compare(
  day: string,
  local: LocalTask[],
  tasks: Chore[],
  links: ReturnType<typeof linkChildren>,
) {
  return links.map((child) => {
    const old = local.filter((x) => x.child === child.id);
    if (child.remote === null)
      return { ...child, localCount: old.length, remoteCount: null, differences: [] };
    const today = tasks.filter((x) => x.owner === child.remote && x.date === day);
    const remaining = old.slice();
    const differences: string[] = [];
    for (const item of today) {
      const match = remaining.findIndex((x) => key(x) === key(item));
      if (match < 0) {
        differences.push(item.title + ' · nur in Donetick');
        continue;
      }
      const [prev] = remaining.splice(match, 1);
      const delta = [];
      if (prev.points !== item.points) delta.push('Punkte ' + prev.points + ' → ' + item.points);
      if (prev.approval !== item.approval) delta.push(item.approval ? 'mit Bestätigung' : 'ohne Bestätigung');
      if (prev.start !== item.start) delta.push('ab ' + (item.start ?? '–'));
      if (prev.due !== item.due) delta.push('bis ' + (item.due ?? '–'));
      if (prev.pending !== item.pending) delta.push('Prüfstatus');
      if (delta.length) differences.push(item.title + ' · ' + delta.join(', '));
    }
    for (const prev of remaining) differences.push(prev.title + ' · nur in der Familien-App');
    return { ...child, localCount: old.length, remoteCount: today.length, differences };
  });
}
