import { heatingRules as rules, heatingSync } from '@family/shared';
import { p0, validMode, writing } from './heatingPolicy';
import { randomUUID, createHash } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import type { PoolClient } from 'pg';
import type { HeatingAction as Action, HeatingSync as Sync, HeatingResult as Result } from '@family/shared';
import { pool } from '../db/pool';
import { formatDateInAppTz } from '../utils/date';

const scope = 'local:loki';
type Snapshot = Omit<Sync, 'results'>;
type Gateway = {
  snapshot: Snapshot | null;
  received_at: Date | null;
  last_action: Date | null;
  journal_hash: string | null;
  conflict: string | null;
};
type Command = Action & { commandId: string; issuedAt: string; expiresAt: string };
type Row = {
  payload: Command;
  actor: string;
  status: string;
  result: Result | null;
  offered_at: Date | null;
};
const open = ['queued', 'offered', 'pending', 'unresolved'];
// Temporary device changes are open to every signed-in family member; vacation plans need a
// parent confirmed by PIN. Device releases, write locks and configuration live outside the app.
export const needsParent = (a: Action) => a.type === 'setVacation' || a.type === 'cancelVacation';
export class ControlError extends Error {
  constructor(
    public status: number,
    reason: string,
  ) {
    super(reason);
  }
}

const iso = (ts: number) => new Date(ts).toISOString();
const day = (ts: number) => formatDateInAppTz(new Date(ts));
export function validPlan(p: { startDate: string; endDate: string }) {
  const span = Date.parse(p.endDate) - Date.parse(p.startDate);
  return span >= 0 && span < 90 * 86400000;
}
// Device actions are confirmed by read-back, plan actions by the stored plan revision.
const onDevice = (type: Action['type']) => type === 'setTarget' || type === 'restoreProgram';
function matches(c: Command, s: Snapshot) {
  if (c.type === 'setTarget' || c.type === 'restoreProgram' || s.revision !== c.expectedRevision + 1) return false;
  return c.type === 'cancelVacation'
    ? s.plan === null
    : s.plan?.startDate === c.startDate && s.plan.endDate === c.endDate;
}
export function manualBlock(d: Snapshot['devices'][number], now: number) {
  if (d.blocked !== null) return d.blocked;
  if (d.last === 'pending') return 'busy';
  if (!d.observedAt || now < Date.parse(d.observedAt) || now - Date.parse(d.observedAt) > rules.freshMs)
    return 'stale';
  if (d.targetC === null) return 'unknown_value';
  const gap = d.nextAt ? Date.parse(d.nextAt) - now : 0;
  if (d.nextC === null || gap <= rules.switchMarginMs || gap > rules.maxSwitchAheadMs) return 'next_unknown_or_close';
  return null;
}
function lock(g: Gateway, now: number) {
  const s = g.snapshot;
  if (g.conflict) return g.conflict;
  if (!s || !g.received_at || now - g.received_at.getTime() >= 60000 || now - Date.parse(s.sentAt) >= 60000)
    return 'sync_stale';
  if (!writing() || !s.writeEnabled) return 'disabled';
  return null;
}
function reason(s: Snapshot, a: Action, now: number) {
  if (s.revision !== a.expectedRevision) return 'revision_conflict';
  if (a.type === 'setVacation') return !validPlan(a) || a.startDate < day(now) ? 'invalid' : null;
  if (a.type === 'cancelVacation') return !s.plan || s.plan.endDate < day(now) ? 'no_plan' : null;
  const d = s.devices.find((d) => d.deviceId === a.deviceId)!;
  const block =
    manualBlock(d, now) ??
    (d.targetC !== a.expectedTargetC || d.nextAt !== a.expectedNextAt || d.nextC !== a.expectedNextC
      ? 'state_conflict'
      : null);
  if (block) return block;
  if (a.type === 'restoreProgram') return d.lastKind === 'manual' && d.last === 'confirmed' ? null : 'restore_unverified';
  if (a.untilAt !== undefined) {
    // At least ten minutes, and ending before the switch point would end it anyway.
    const until = Date.parse(a.untilAt);
    if (until - now < rules.minDurationMs || until > Date.parse(a.expectedNextAt) - rules.switchMarginMs)
      return 'invalid';
  }
  return null;
}
async function transaction<T>(work: (db: PoolClient, g: Gateway, now: number) => Promise<T>) {
  const db = await pool.connect();
  let discard = false;
  try {
    await db.query('BEGIN');
    await db.query('INSERT INTO heating_control(scope) VALUES($1) ON CONFLICT DO NOTHING', [scope]);
    const g = (await db.query<Gateway>('SELECT * FROM heating_control WHERE scope=$1 FOR UPDATE', [scope]))
      .rows[0];
    const response = await work(db, g, Date.now());
    await db.query('COMMIT');
    return response;
  } catch (e) {
    try {
      await db.query('ROLLBACK');
    } catch {
      discard = true;
    }
    throw e;
  } finally {
    db.release(discard);
  }
}
async function current(db: PoolClient, now: number) {
  const row = (
    await db.query<Row>('SELECT * FROM heating_commands WHERE scope=$1 ORDER BY created_at DESC LIMIT 1', [
      scope,
    ])
  ).rows[0];
  if (!row) return;
  const expiry = Date.parse(row.payload.expiresAt);
  if (
    (['queued', 'offered'].includes(row.status) && expiry <= now) ||
    (row.status === 'pending' && now - Date.parse(row.result!.at) > 210000)
  ) {
    row.status = row.offered_at ? 'unresolved' : 'expired';
    await db.query('UPDATE heating_commands SET status=$2 WHERE command_id=$1', [
      row.payload.commandId,
      row.status,
    ]);
  }
  return row;
}
function summary(row?: Row) {
  if (!row) return null;
  const { commandId, ...action } = row.payload;
  return { action, status: row.status, reason: row.result?.reason ?? null };
}
export function viewControl() {
  return transaction(async (db, g, now) => {
    if (p0()) await assertObservationScope(db, g);
    const row = await current(db, now);
    return {
      serverAt: iso(now),
      snapshot: g.snapshot,
      receivedAt: g.received_at,
      latest: summary(row),
      blocked: lock(g, now) ?? (row && open.includes(row.status) ? 'busy' : null),
      availableAt: g.last_action ? iso(g.last_action.getTime() + rules.actionGapMs) : null,
    };
  });
}
export function enqueue(actor: string, key: string, a: Action, until: number) {
  return transaction(async (db, g, now) => {
    if (!writing()) throw new ControlError(403, 'disabled');
    if (now >= until) throw new ControlError(403, 'expired');
    const who = (await db.query<{ role: string }>('SELECT role FROM users WHERE id=$1 FOR SHARE', [actor])).rows[0];
    if (needsParent(a) ? who?.role !== 'parent' : !['parent', 'child'].includes(who?.role ?? ''))
      throw new ControlError(403, needsParent(a) ? 'parent' : 'member');
    const same = (
      await db.query<Row>('SELECT * FROM heating_commands WHERE scope=$1 AND request_key=$2', [scope, key])
    ).rows[0];
    if (same) {
      const { commandId, issuedAt, expiresAt, ...prior } = same.payload;
      if (same.actor !== actor || !equal(prior, a)) throw new ControlError(409, 'idempotency_conflict');
      return summary(same);
    }
    const last = await current(db, now);
    if (last && open.includes(last.status)) throw new ControlError(409, 'busy');
    const block = lock(g, now) ?? reason(g.snapshot!, a, now);
    if (block) throw new ControlError(409, block);
    if (g.last_action && now - g.last_action.getTime() < rules.actionGapMs) throw new ControlError(429, 'wait');
    const payload = { ...a, commandId: randomUUID(), issuedAt: iso(now), expiresAt: iso(now + rules.commandTtlMs) };
    const row = await db.query<Row>(
      `INSERT INTO heating_commands(command_id,scope,actor,request_key,payload,created_at,expires_at,status)
    VALUES($1,$2,$3,$4,$5,$6,$7,'queued') RETURNING *`,
      [payload.commandId, scope, actor, key, payload, payload.issuedAt, payload.expiresAt],
    );
    await db.query('UPDATE heating_control SET last_action=$2 WHERE scope=$1', [scope, payload.issuedAt]);
    return summary(row.rows[0]);
  });
}
// Journal reconciliation precedes any decision to offer a command. Never reconstruct
// missing commands from a sender report, nor rewrite a terminal outcome.
async function reconcile(db: PoolClient, g: Gateway, s: Sync) {
  if (!s.results.length) return;
  const rows = await db.query<Row>(
    'SELECT * FROM heating_commands WHERE scope=$1 AND command_id=ANY($2::uuid[])',
    [scope, s.results.map((r) => r.commandId)],
  );
  const known = new Map(rows.rows.map((r) => [r.payload.commandId, r]));
  for (const r of s.results) {
    const row = known.get(r.commandId);
    if (!row) {
      g.conflict = 'unknown_command';
      continue;
    }
    const old = row.result,
      c = row.payload;
    if (equal(old, r)) continue;
    if (old && r.at < old.at && r.status === 'pending') continue;
    if (
      !row.offered_at ||
      Date.parse(r.at) < Date.parse(c.issuedAt) - 5000 ||
      (old && (r.at <= old.at || old.status !== 'pending')) ||
      (r.status === 'stored' && !matches(c, s)) ||
      (r.status !== 'stored' && r.status !== 'rejected' && !onDevice(c.type)) ||
      (r.reason !== null &&
        r.status !== 'rejected' &&
        !(r.status === 'confirmed' && r.reason === 'already_set'))
    ) {
      g.conflict = 'journal_conflict';
      continue;
    }
    await db.query('UPDATE heating_commands SET status=$2,result=$3 WHERE command_id=$1', [
      r.commandId,
      r.status,
      r,
    ]);
  }
}
function observation(s: Sync) {
  return (
    s.revision === 0 &&
    !s.plan &&
    !s.active &&
    !s.writeEnabled &&
    !s.eveningExtension &&
    s.results.length === 0 &&
    (s.events ?? []).length === 0 &&
    s.devices.every(
      (d) => d.ownedUntil === null && d.last === null && d.lastKind === null && d.lastAt === null,
    )
  );
}
function reportHash(s: Sync) {
  return createHash('sha256').update(JSON.stringify(s)).digest('hex');
}
// Under the same row lock as enqueue and reconciliation. Never turn an old
// journal into a fresh P0 baseline, even when there is no currently open command.
async function assertObservationScope(db: PoolClient, g: Gateway) {
  if (
    g.conflict !== null ||
    g.last_action !== null ||
    (await db.query('SELECT 1 FROM heating_commands WHERE scope=$1 LIMIT 1', [scope])).rows.length
  )
    throw new ControlError(409, 'p0_history');
  if (g.snapshot === null) {
    if (g.received_at !== null || g.journal_hash !== null) throw new ControlError(409, 'p0_history');
    return;
  }
  const old = heatingSync.safeParse({ ...g.snapshot, results: [] });
  if (
    typeof g.snapshot !== 'object' ||
    'results' in g.snapshot ||
    !old.success ||
    !observation(old.data) ||
    !g.received_at ||
    reportHash(old.data) !== g.journal_hash
  )
    throw new ControlError(409, 'p0_history');
}

// System events new since the stored snapshot, as lines for the central heating log.
function newEvents(old: Snapshot | null, s: Sync) {
  const seen = new Set((old?.events ?? []).map((e) => e.id));
  return (s.events ?? []).filter((e) => !seen.has(e.id));
}
export async function synchronize(s: Sync) {
  const lines: string[] = [];
  const command = await transaction(async (db, g, now) => {
    const sent = Date.parse(s.sentAt);
    const old = g.snapshot;
    const { results, ...next } = s;
    const hash = reportHash(s);
    if (!validMode()) throw new ControlError(503, 'configuration');
    if (p0()) {
      if (!observation(s) || now - sent >= 60000) throw new ControlError(400, 'p0_status_only');
      await assertObservationScope(db, g);
    }
    if (
      sent > now + 5000 ||
      s.results.some((r) => Date.parse(r.at) > sent + 5000) ||
      (s.events ?? []).some((e) => Date.parse(e.at) > sent + 5000) ||
      s.devices.some((d) => [d.observedAt, d.lastAt].some((t) => t && Date.parse(t) > sent + 5000)) ||
      (s.plan && !validPlan(s.plan)) ||
      s.active !== !!(s.plan && s.plan.startDate <= day(sent) && s.plan.endDate >= day(sent))
    )
      throw new ControlError(400, 'clock_or_plan');
    if (old && s.sentAt <= old.sentAt) {
      if (s.sentAt === old.sentAt && hash === g.journal_hash) return null;
      throw new ControlError(409, 'snapshot_conflict');
    }
    if (old && (s.revision < old.revision || (s.revision === old.revision && !equal(old.plan, s.plan)))) {
      await db.query("UPDATE heating_control SET conflict='revision_conflict' WHERE scope=$1", [scope]);
      return null;
    }
    await reconcile(db, g, s);
    for (const e of newEvents(old, s)) lines.push(JSON.stringify({ ...e, source: 'loki' }));
    const priorFresh =
      !!g.received_at &&
      now - g.received_at.getTime() < 60000 &&
      !!old &&
      now - Date.parse(old.sentAt) < 60000;
    if (results.length >= 2048) next.writeEnabled = false;
    g.snapshot = next;
    g.received_at = new Date(now);
    await db.query(
      `UPDATE heating_control SET snapshot=$2,received_at=$3,journal_hash=$4,conflict=$5 WHERE scope=$1`,
      [scope, next, g.received_at, hash, g.conflict],
    );
    const row = await current(db, now);
    if (
      !row ||
      !['queued', 'offered'].includes(row.status) ||
      lock(g, now) ||
      !priorFresh ||
      results.length >= 2048
    )
      return null;
    const c = row.payload;
    if (Date.parse(c.expiresAt) - now <= 30000 || Date.parse(c.issuedAt) > now + 5000) return null;
    if (reason(s, c, now)) {
      if (!row.offered_at)
        await db.query("UPDATE heating_commands SET status='changed' WHERE command_id=$1", [c.commandId]);
      return null;
    }
    if (!row.offered_at)
      await db.query("UPDATE heating_commands SET status='offered',offered_at=$2 WHERE command_id=$1", [
        c.commandId,
        new Date(now),
      ]);
    return c;
  });
  // Only after the commit, so a rolled-back report never leaves a log line behind.
  for (const line of lines) console.info('[heating] event', line);
  return command;
}
