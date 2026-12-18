import { randomUUID, createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import catalog from './catalog.json';
import { pool } from '../db/pool';
import { catchUp } from './donetickRecovery';
import { checkedOrigin, SyncError } from './donetick';
import { emitSSE } from '../sse';

export const shopSchema = `
ALTER TABLE point_events ADD COLUMN IF NOT EXISTS external_ref TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS point_events_external_ref_unique ON point_events(external_ref);
CREATE TABLE IF NOT EXISTS donetick_sync_progress(instance text PRIMARY KEY,cutover timestamptz NOT NULL,checked_until timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS family_shop(
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), rev int NOT NULL DEFAULT 0,
 started timestamptz, source text, opening jsonb, wishes jsonb NOT NULL DEFAULT '[]',
 cinema text, checked timestamptz, problem text);
INSERT INTO family_shop(singleton) VALUES(true) ON CONFLICT DO NOTHING;`;
export type DB = Pick<PoolClient, 'query'>;
type Offer = (typeof catalog)[number];
type Wish = Offer & {
  key: string;
  detail: string;
  owner?: string;
  amounts: Record<string, number>;
  stage: 'open' | 'approved' | 'paid' | 'cancelled' | 'refunded';
  cinema?: string;
};
type State = {
  rev: number;
  started: Date | null;
  source: string;
  wishes: Wish[];
  cinema: string | null;
  opening: unknown;
  checked: Date | null;
  problem: string | null;
};
type Account = {
  id: string;
  name: string;
  balance: number;
  reserved: number;
  free: number;
  converted: number;
};
export function check(value: unknown, message = 'Bitte aktualisieren und erneut prüfen.'): asserts value {
  if (!value) throw new SyncError(message);
}
export const total = (w: Wish) => Object.values(w.amounts).reduce((a, b) => a + b, 0);
const held = (w: Wish) => w.stage === 'open' || w.stage === 'approved';
function source() {
  const origin = checkedOrigin(process.env.DONETICK_URL ?? '', process.env.DONETICK_API_TOKEN ?? '');
  const map = process.env.DONETICK_USER_MAP ?? '';
  return {
    origin,
    map,
    hash: createHash('sha256')
      .update(JSON.stringify([origin, map.split(',').sort()]))
      .digest('hex'),
  };
}
let active = false;
export const shopActive = () => active;
export async function initializeShop() {
  await pool.query(shopSchema);
  active = !!(await pool.query('SELECT started FROM family_shop')).rows[0].started;
}
export async function loadShop(db: DB, lock = false) {
  const state: State = (
    await db.query('SELECT * FROM family_shop WHERE singleton' + (lock ? ' FOR UPDATE' : ''))
  ).rows[0];
  const { rows } = await db.query<{ id: string; name: string; balance: number }>(
    `SELECT u.id,u.name,COALESCE(sum(p.points),0)::int balance FROM users u LEFT JOIN point_events p ON p.user_id=u.id WHERE u.role='child' GROUP BY u.id,u.name ORDER BY u.id`,
  );
  const accounts: Account[] = rows.map((a) => {
    const reserved = state.wishes.filter(held).reduce((s, w) => s + (w.amounts[a.id] ?? 0), 0);
    return { ...a, reserved, free: a.balance - reserved, converted: Math.round(a.balance / 10) };
  });
  const pending = state.started
    ? 0
    : (
        await db.query(
          'SELECT count(*)::int AS n FROM reward_claims WHERE approved_at IS NULL AND rejected_at IS NULL',
        )
      ).rows[0].n;
  const preview = createHash('sha256')
    .update(JSON.stringify([accounts, pending, state.rev]))
    .digest('hex');
  return { state, accounts, pending, preview };
}
type View = Awaited<ReturnType<typeof loadShop>>;
export function present(v: View, child?: string) {
  const { state: s, accounts, pending, preview } = v;
  const me = accounts.find((a) => a.id === child);
  if (child) check(me && s.started);
  const wishes = s.wishes
    .filter((w) => !child || ((!w.owner || w.owner === child) && held(w)))
    .map((w) => {
      const { amounts, owner, ...rest } = w;
      return { ...rest, paid: total(w), ...(child ? { mine: amounts[child] ?? 0 } : { amounts, owner }) };
    });
  return {
    catalog,
    rev: s.rev,
    started: s.started,
    cinema: s.cinema,
    wishes,
    ...(child
      ? { me }
      : { accounts, pending, preview, opening: s.opening, checked: s.checked, problem: s.problem }),
  };
}
export async function publicCinema() {
  if (!active) return;
  const s: State = (await pool.query('SELECT cinema,wishes FROM family_shop')).rows[0];
  if (!s.cinema) return;
  const items = s.wishes.filter((w) => w.cinema === s.cinema && (held(w) || w.stage === 'paid'));
  return {
    date: s.cinema,
    goal: items.reduce((sum, w) => sum + w.price, 0),
    saved: items.reduce((sum, w) => sum + total(w), 0),
  };
}
async function post(db: DB, user: string, amount: number, reason: string, ref: string) {
  await db.query('INSERT INTO point_events(user_id,points,reason,external_ref) VALUES($1,$2,$3,$4)', [
    user,
    amount,
    reason,
    ref,
  ]);
}
export async function applyShop(db: DB, v: View, b: Record<string, unknown>, child?: string) {
  const { state: s, accounts, pending, preview } = v;
  check(b.rev === s.rev, 'Stand geändert. Bitte den aktuellen Betrag prüfen.');
  const action = b.action;
  const offer = catalog.find((c) => c.id === b.offer);
  const detail = typeof b.detail === 'string' ? b.detail.trim().slice(0, 90) : '';
  const add = (o: Offer, owner?: string, cinema?: string) => {
    check(
      !s.wishes.some(
        (w) => w.id === o.id && w.owner === owner && (held(w) || (cinema && w.cinema === cinema)),
      ),
      'Dieser Wunsch ist bereits vorhanden.',
    );
    const w: Wish = {
      ...o,
      key: randomUUID(),
      amounts: {},
      stage: 'open',
      detail: o.id === 'kino-01' || o.group !== 'kino' ? detail : '',
      owner,
      cinema,
    };
    s.wishes.unshift(w);
    return w;
  };
  const find = () => s.wishes.find((w) => w.key === b.key);
  if (action === 'activate') {
    check(
      !child &&
        !s.started &&
        b.preview === preview &&
        b.confirm === true &&
        accounts.length &&
        !pending &&
        accounts.every((a) => a.balance >= 0),
      'Bitte Salden und offene Einlösungen prüfen.',
    );
    const src = source();
    for (const a of accounts)
      await post(db, a.id, a.converted - a.balance, 'Umstellung 10:1', 'conversion:' + a.id);
    await db.query('UPDATE family_shop SET started=$1,source=$2,opening=$3,rev=rev+1', [
      new Date(),
      src.hash,
      JSON.stringify(accounts),
    ]);
    return;
  }
  check(s.started);
  if (child) {
    const me = accounts.find((a) => a.id === child);
    check(me && action === 'contribute');
    let w = find();
    if (!w) {
      check(!b.key && offer && ['persoenlich', 'gemeinsam'].includes(offer.group));
      w = add(offer, offer.group === 'persoenlich' ? child : undefined);
    }
    check(w.stage === 'open' && (!w.owner || w.owner === child) && total(w) < w.price);
    const old = w.amounts[child] ?? 0;
    const value = b.amount;
    check(
      typeof value === 'number' &&
        Number.isSafeInteger(value) &&
        value >= 0 &&
        value !== old &&
        value <= me.free + old &&
        value <= w.price - total(w) + old,
      'Beitrag oder Guthaben prüfen.',
    );
    check(!w.owner || value === w.price, 'Persönliche Wünsche werden vollständig bezahlt.');
    if (value) w.amounts[child] = value;
    else delete w.amounts[child];
    if (!total(w) && w.group === 'gemeinsam') w.stage = 'cancelled';
  } else if (action === 'goal') {
    check(offer?.group === 'sparziel');
    add(offer);
  } else if (action === 'cinema') {
    const date = b.date;
    check(
      !s.cinema &&
        typeof date === 'string' &&
        /^\d{4}-\d\d-\d\d$/.test(date) &&
        Number.isFinite(Date.parse(date)) &&
        new Date(date).toISOString().startsWith(date),
    );
    check(!s.wishes.some((w) => w.cinema === date), 'Dieser Kinoabend ist schon abgeschlossen.');
    check(Array.isArray(b.items) && b.items.length <= 8);
    s.cinema = date;
    for (const id of b.items) {
      const o = catalog.find((c) => c.id === id);
      check(o?.group === 'kino');
      check(id !== 'kino-01' || detail, 'Bitte den Film festlegen.');
      add(o, undefined, date);
    }
  } else if (action === 'end') {
    check(s.cinema);
    for (const w of s.wishes) if (w.cinema === s.cinema && held(w)) w.stage = 'cancelled';
    s.cinema = null;
  } else if (action === 'adjust') {
    const a = accounts.find((a) => a.id === b.user);
    check(
      a &&
        detail &&
        typeof b.amount === 'number' &&
        Number.isSafeInteger(b.amount) &&
        b.amount !== 0 &&
        b.amount >= -a.free,
      'Freies Guthaben und Grund prüfen.',
    );
    await post(db, a.id, b.amount, detail, 'manual:' + s.rev);
  } else {
    const w = find();
    check(w);
    if (action === 'cancel') {
      check(held(w));
      w.stage = 'cancelled';
    } else if (action === 'approve') {
      check(w.stage === 'open' && total(w) === w.price);
      w.stage = 'approved';
    } else {
      const refund = action === 'refund';
      check(refund ? w.stage === 'paid' : action === 'pay' && w.stage === 'approved');
      check(total(w) === w.price);
      for (const [id, n] of Object.entries(w.amounts).sort()) {
        const a = accounts.find((a) => a.id === id);
        check(a && (refund || a.free >= 0), 'Guthaben prüfen.');
        await post(
          db,
          id,
          refund ? n : -n,
          (refund ? 'Erstattung · ' : 'Einlösung · ') + w.title,
          'wish:' + w.key + ':' + action + ':' + id,
        );
      }
      w.stage = refund ? 'refunded' : 'paid';
    }
  }
  await db.query('UPDATE family_shop SET wishes=$1,cinema=$2,rev=rev+1', [
    JSON.stringify(s.wishes),
    s.cinema,
  ]);
}
export function notifyShop() {
  emitSSE({ type: 'points_updated' });
  emitSSE({ type: 'donetick_updated' });
}
let busy = false;
export async function syncShop() {
  if (!active || busy) return;
  busy = true;
  try {
    const s: State = (await pool.query('SELECT started,source FROM family_shop')).rows[0];
    const { origin, map, hash } = source();
    check(process.env.DONETICK_ENABLED === 'true' && hash === s.source, 'Quelle oder Zuordnung geändert.');
    const result = await catchUp(pool, {
      instance: 'family',
      origin,
      map,
      token: process.env.DONETICK_API_TOKEN!,
      cutover: new Date(s.started!),
    });
    await pool.query('UPDATE family_shop SET checked=now(),problem=$1', [
      result.review.length ? 'Verlauf prüfen (IDs) ' + result.review.slice(0, 20).join(', ') : null,
    ]);
    if (result.credited) notifyShop();
  } catch (e) {
    await pool
      .query('UPDATE family_shop SET problem=$1', [
        e instanceof SyncError ? e.message : 'Abgleich fehlgeschlagen.',
      ])
      .catch(() => {});
  } finally {
    busy = false;
  }
}
export function markActive() {
  active = true;
}
