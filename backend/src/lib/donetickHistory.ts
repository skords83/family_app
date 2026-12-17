import { Snapshot, SyncError, linkChildren } from './donetick';
import { formatDateInAppTz } from '../utils/date';

type Links = ReturnType<typeof linkChildren>;
type Event = {
  id: number;
  choreId: number;
  performedAt?: unknown;
  completedBy?: unknown;
  points?: unknown;
  status: number;
};
const positive = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
function invalid(): never {
  throw new SyncError('Donetick-Verlauf unvollständig oder widersprüchlich. Bitte erneut abrufen.');
}

// Multiple time sessions can repeat a history row. Never sum conflicting copies.
function events(payload: unknown) {
  const rows = (payload as { res?: unknown })?.res;
  if (!Array.isArray(rows)) invalid();
  const unique = new Map<number, Event>();
  for (const row of rows) {
    if (!positive(row?.id) || !positive(row.choreId) || !Number.isInteger(row.status)) invalid();
    const { id, choreId, performedAt, completedBy, points, status } = row;
    const event = { id, choreId, performedAt, completedBy, points, status };
    if (unique.has(id) && JSON.stringify(unique.get(id)) !== JSON.stringify(event)) invalid();
    unique.set(id, event);
  }
  return [...unique.values()];
}

export function previewHistory(payload: unknown, snapshot: Snapshot, links: Links, now = new Date()) {
  const today = formatDateInAppTz(now);
  const children = links
    .filter((c) => c.remote !== null)
    .map((c) => ({
      name: c.name,
      remote: c.remote!,
      completed: 0,
      pending: 0,
      rejected: 0,
      points: 0,
    }));
  const tasks = new Map(snapshot.tasks.map((t) => [t.id, t]));
  let review = 0,
    ignored = 0;
  for (const row of events(payload)) {
    if ([0, 2, 5, 6].includes(row.status)) {
      ignored++;
      continue;
    }
    const { performedAt, points, status } = row;
    if (
      typeof performedAt !== 'string' ||
      !/(Z|[+-]\d\d:\d\d)$/.test(performedAt) ||
      !Number.isFinite(Date.parse(performedAt)) ||
      Date.parse(performedAt) > now.getTime()
    ) {
      review++;
      continue;
    }
    if (formatDateInAppTz(new Date(performedAt)) !== today) continue;
    const child = children.find((c) => c.remote === row.completedBy);
    const task = tasks.get(row.choreId);
    if (!child || !task) {
      review++;
      continue;
    }
    if (status === 3) {
      child.pending++;
      continue;
    }
    if (status === 4) {
      child.rejected++;
      continue;
    }
    if (status !== 1) {
      review++;
      continue;
    }
    child.completed++;
    // A missing value never earns points, even if a template now has a reward.
    if (points === 0 || (points == null && task.points === 0)) continue;
    if (!positive(points) || points > 2147483647 || !Number.isSafeInteger(child.points + points)) {
      review++;
      continue;
    }
    child.points += points;
  }
  return { day: today, at: now.toISOString(), children, review, ignored };
}

// Not mounted. Run the separate migration and disable legacy task credits before
// connecting this worker. The instance key must survive URL and token changes.
export async function creditHistory(
  db: Pick<import('pg').Pool, 'query'>,
  payload: unknown,
  snapshot: Snapshot,
  links: Links,
  instance: string,
  cutover: Date,
  now: Date,
) {
  if (
    !/^[a-z0-9_-]{1,64}$/.test(instance) ||
    !Number.isFinite(cutover.getTime()) ||
    !Number.isFinite(now.getTime()) ||
    cutover > now
  )
    invalid();
  const review: number[] = [];
  let credited = 0;
  for (const row of events(payload)) {
    if ([0, 2, 3, 4, 5, 6].includes(row.status)) continue;
    const { performedAt, points } = row;
    if (
      row.status !== 1 ||
      typeof performedAt !== 'string' ||
      !/(Z|[+-]\d\d:\d\d)$/.test(performedAt) ||
      !Number.isFinite(Date.parse(performedAt)) ||
      Date.parse(performedAt) > now.getTime()
    ) {
      review.push(row.id);
      continue;
    }
    if (Date.parse(performedAt) <= cutover.getTime()) continue;
    const child = links.find((c) => c.remote !== null && c.remote === row.completedBy);
    const task = snapshot.tasks.find((t) => t.id === row.choreId);
    if (!child || !task) {
      review.push(row.id);
      continue;
    }
    if (points === 0 || (points == null && task.points === 0)) continue;
    if (!positive(points) || points > 2147483647) {
      review.push(row.id);
      continue;
    }
    const source = 'donetick:' + instance + ':' + row.choreId + ':' + row.id;
    const args = [child.id, points, source];
    const result = await db.query(
      `
     INSERT INTO point_events(user_id,points,reason,external_ref)
     SELECT id,$2,'Donetick',$3 FROM users WHERE id=$1 AND role='child'
     ON CONFLICT (external_ref) DO NOTHING RETURNING id`,
      args,
    );
    if (result.rows.length) {
      credited++;
      continue;
    }
    // Replays with changed actor or points are not silent corrections.
    const prior = await db.query(
      'SELECT id FROM point_events WHERE user_id=$1 AND points=$2 AND external_ref=$3',
      args,
    );
    if (!prior.rows.length) review.push(row.id);
  }
  return { credited, review };
}
