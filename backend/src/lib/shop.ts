import { getTodayInAppTz } from '../utils/date';
import { cleanPractice, practiceSchema } from './practice';
import { randomUUID, createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import catalog from './catalog.json';
import { pool } from '../db/pool';
import { catchUp } from './donetickRecovery';
import { checkedOrigin, SyncError } from './donetick';
import { emitSSE } from '../sse';

export const shopSchema = `
${practiceSchema}
ALTER TABLE point_events ADD COLUMN IF NOT EXISTS external_ref TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS point_events_external_ref_unique ON point_events(external_ref);
CREATE TABLE IF NOT EXISTS donetick_sync_progress(instance text PRIMARY KEY,cutover timestamptz NOT NULL,checked_until timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS family_shop(
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), rev int NOT NULL DEFAULT 0,
 started timestamptz, source text, opening jsonb, wishes jsonb NOT NULL DEFAULT '[]',
 cinema text, checked timestamptz, problem text);
ALTER TABLE family_shop ADD COLUMN IF NOT EXISTS selection jsonb;
ALTER TABLE family_shop ADD COLUMN IF NOT EXISTS bonus jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE family_shop ADD COLUMN IF NOT EXISTS last_turn text;
INSERT INTO family_shop(singleton) VALUES(true) ON CONFLICT DO NOTHING;`;
export type DB = Pick<PoolClient, 'query'>;
type Offer = (typeof catalog)[number];
type Wish = Offer & {
  key: string;
  detail: string;
  owner?: string;
  icon?: string;
  subsidy?: number;
  paidDay?: string;
  refundDay?: string;
  amounts: Record<string, number>;
  stage: 'proposed' | 'open' | 'approved' | 'paid' | 'cancelled' | 'refunded';
  cinema?: string;
};
type Selection = {
  mode: 'family' | 'parents' | 'children' | 'rotation';
  title: string;
  turn?: string;
  votes: string[];
  approved: boolean;
};
type State = {
  selection: Selection | null;
  last_turn: string | null;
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
export const total = (w: Wish) => (w.subsidy ?? 0) + Object.values(w.amounts).reduce((a, b) => a + b, 0);
const held = (w: Wish) => w.stage === 'open' || w.stage === 'approved';
const personalGoal = (w: Wish) => w.group === 'individual';
const activeGoal = (w: Wish) => personalGoal(w) && (held(w) || w.stage === 'proposed');
export const publicCatalog = () => ({ active: shopActive(), catalog: shopActive() ? catalog : [] });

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
  await cleanPractice(pool);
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
function nextTurn(v: View) {
  const order = [...v.accounts].sort(
    (a, b) => a.name.localeCompare(b.name, 'de') || a.id.localeCompare(b.id),
  );
  return order[(order.findIndex((a) => a.id === v.state.last_turn) + 1) % order.length];
}
function currentFilm(s: Pick<State, 'wishes' | 'cinema'>) {
  return s.wishes.find((w) => w.id === 'kino-01' && w.cinema === s.cinema && (held(w) || w.stage === 'paid'));
}
function chooserIds(s: State) {
  const film = currentFilm(s);
  if (s.selection?.mode === 'rotation' && s.selection.turn) return [s.selection.turn];
  return s.selection?.mode === 'children' && film && total(film) === film.price
    ? Object.keys(film.amounts)
    : [];
}
function selectionView(v: View, child?: string) {
  const s = v.state;
  if (!s.cinema) return;
  const x = s.selection;
  if (!x)
    return {
      mode: currentFilm(s) ? 'legacy' : 'family',
      title: currentFilm(s)?.detail ?? '',
      approved: true,
    };
  const ids = chooserIds(s);
  return {
    mode: x.mode,
    title: x.title,
    approved: x.approved,
    names: ids
      .map((id) => v.accounts.find((a) => a.id === id)?.name)
      .filter(Boolean)
      .join(' und '),
    canChoose: !!child && ids.includes(child) && !x.approved,
    agreed: !!child && x.votes.includes(child),
    ready: !!ids.length && ids.every((id) => x.votes.includes(id)),
  };
}
export function present(v: View, child?: string) {
  const { state: s, accounts, pending, preview } = v;
  const me = accounts.find((a) => a.id === child);
  if (child) check(me && s.started);
  const wishes = s.wishes
    .filter((w) => !child || ((!w.owner || w.owner === child) && (held(w) || (personalGoal(w) && w.stage === 'proposed'))))
    .map((w) => {
      const { amounts, owner, ...rest } = w;
      return {
        ...rest,
        seatsTaken: w.id === 'kino-01' && Object.keys(amounts).length >= 2,
        paid: total(w),
        ...(child ? { mine: amounts[child] ?? 0 } : { amounts, owner }),
      };
    });
  return {
    catalog,
    rev: s.rev,
    started: s.started,
    cinema: s.cinema,
    selection: selectionView(v, child),
    nextTurn: child ? undefined : nextTurn(v)?.name,
    wishes,
    ...(child
      ? { me }
      : { accounts, pending, preview, opening: s.opening, checked: s.checked, problem: s.problem }),
  };
}
export async function publicCinema() {
  if (!active) return;
  const s: State = (await pool.query('SELECT cinema,wishes,selection FROM family_shop')).rows[0];
  return cinemaSummary(s);
}
export function cinemaSummary(s: Pick<State, 'cinema' | 'wishes' | 'selection'>) {
  if (!s.cinema) return;
  const items = s.wishes.filter((w) => w.cinema === s.cinema && (held(w) || w.stage === 'paid'));
  return {
    date: s.cinema,
    items: items
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((w) => ({
        id: w.id,
        title: w.title,
        goal: w.price,
        saved: total(w),
        stage: w.stage,
      })),
    mode: s.selection?.mode ?? (currentFilm(s) ? 'legacy' : 'family'),
    title: s.selection?.approved ? s.selection.title : '',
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
  if (
    action === 'propose' ||
    action === 'agree' ||
    action === 'returnFilm' ||
    action === 'approveFilm' ||
    action === 'setTitle'
  ) {
    const x = s.selection;
    check(x && s.cinema);
    const ids = chooserIds(s);
    if (action === 'setTitle') {
      check(!child && (x.mode === 'family' || x.mode === 'parents') && detail);
      x.title = detail;
      x.approved = true;
    } else {
      check(!x.approved && ids.length);
      if (action === 'propose' || action === 'agree') {
        check(child && ids.includes(child));
        if (action === 'propose') {
          check(detail);
          x.title = detail;
          x.votes = [child];
        } else {
          check(x.title && !x.votes.includes(child));
          x.votes.push(child);
        }
      } else {
        check(!child && x.title);
        if (action === 'returnFilm') {
          x.title = '';
          x.votes = [];
        } else {
          check(
            ids.every((id) => x.votes.includes(id)),
            'Die gemeinsame Auswahl ist noch offen.',
          );
          x.approved = true;
          if (x.mode === 'children') {
            const film = currentFilm(s);
            check(film && film.stage === 'open');
            film.detail = x.title;
            film.stage = 'approved';
          }
        }
      }
    }
  } else if (action === 'personalGoalPropose' || action === 'personalGoalCreate') {
    const owner = child ?? b.user;
    const proposal = action === 'personalGoalPropose';
    check(proposal ? !!child : !child);
    check(typeof owner === 'string' && accounts.some(a => a.id === owner));
    check(detail && !s.wishes.some(w => activeGoal(w) && w.owner === owner),
      'Es gibt bereits ein persönliches Sparziel.');
    const price = proposal ? 0 : b.price;
    check(typeof price === 'number' && Number.isSafeInteger(price) && (proposal || (price >= 1 && price <= 10000)),
      'Bitte ganze Punkte zwischen 1 und 10000 eintragen.');
    const icon = catalog.find(o => o.id === b.icon)?.id ?? 'personal-goal';
    s.wishes.unshift({ id: 'personal-goal', group: 'individual', title: detail, price,
      key: randomUUID(), detail: '', icon, owner, amounts: {}, stage: proposal ? 'proposed' : 'open' });
  } else if (action === 'personalGoalConfirm' || action === 'personalGoalEdit') {
    const w = find();
    check(!child && w && activeGoal(w) && total(w) === 0 &&
      (action === 'personalGoalConfirm' ? w.stage === 'proposed' : w.stage === 'open'));
    const price = b.price;
    check(typeof price === 'number' && Number.isSafeInteger(price) && price >= 1 && price <= 10000);
    w.price = price;
    if (detail) w.title = detail;
    w.icon = b.icon === 'personal-goal' ? 'personal-goal' : catalog.find(o => o.id === b.icon)?.id ?? w.icon;
    w.stage = 'open';
  } else if (action === 'personalGoalRedeem') {
    const w = find();
    const me = accounts.find(a => a.id === child);
    check(child && me && w && personalGoal(w) && w.owner === child && w.stage === 'open' && total(w) === 0);
    check(me.free >= w.price, 'Du brauchst noch Punkte.');
    // Only the explicit redemption request reserves the full price; saving itself never does.
    w.amounts[child] = w.price;
  } else if (child) {
    const me = accounts.find((a) => a.id === child);
    check(me && action === 'contribute');
    let w = find();
    if (!w) {
      check(!b.key && offer && ['persoenlich', 'gemeinsam'].includes(offer.group));
      w = add(offer, offer.group === 'persoenlich' ? child : undefined);
    }
    check(!personalGoal(w) && w.stage === 'open' && (!w.owner || w.owner === child) && total(w) < w.price);
    const old = w.amounts[child] ?? 0;
    if (w.id === 'kino-01')
      check(old > 0 || Object.keys(w.amounts).length < 2, 'Es wählen schon zwei Kinder.');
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
  } else if (action === 'subsidy') {
    const w = find();
    check(w?.group === 'sparziel' && w.stage === 'open');
    const n = b.amount;
    check(
      typeof n === 'number' &&
        Number.isSafeInteger(n) &&
        n >= 0 &&
        n <= w.price - total(w) + (w.subsidy ?? 0),
      'Bitte höchstens den offenen Betrag zuschießen.',
    );
    w.subsidy = n;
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
    const mode = b.mode ?? 'family';
    check(mode === 'family' || mode === 'parents' || mode === 'rotation' || mode === 'children');
    check(!b.items.includes('kino-01'), 'Bitte neu laden und den Kinomodus wählen.');
    check(mode !== 'parents' || detail, 'Bitte den Elternfilm eintragen.');
    const turn = mode === 'rotation' ? nextTurn(v)?.id : undefined;
    check(mode !== 'rotation' || turn);
    const title = mode === 'parents' || mode === 'family' ? detail : '';
    s.selection = { mode, turn, title, approved: !!title, votes: [] };
    s.cinema = date;
    if (mode === 'children') {
      const film = add(
        catalog.find((c) => c.id === 'kino-01')!,
        undefined,
        date,
      );
      film.detail = '';
    }
    for (const id of b.items) {
      const o = catalog.find((c) => c.id === id);
      check(o?.group === 'kino');

      add(o, undefined, date);
    }
  } else if (action === 'end') {
    check(s.cinema);
    for (const w of s.wishes) if (w.cinema === s.cinema && held(w)) w.stage = 'cancelled';
    if (s.selection?.mode === 'rotation' && s.selection.approved) s.last_turn = s.selection.turn!;
    s.selection = null;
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
    const choice = w.id === 'kino-01' && s.selection?.mode === 'children' && s.cinema === w.cinema;
    if (choice && (action === 'cancel' || action === 'refund'))
      s.selection = { mode: 'family', title: '', votes: [], approved: false };
    if (action === 'cancel') {
      check(held(w) || (personalGoal(w) && w.stage === 'proposed'));
      w.stage = 'cancelled';
    } else if (action === 'approve') {
      check(!choice, 'Bitte zuerst den Film prüfen.');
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
      // A fully subsidised wish has no child ledger entry to date its redemption.
      if (!Object.keys(w.amounts).length) {
        if (refund) w.refundDay = getTodayInAppTz();
        else w.paidDay = getTodayInAppTz();
      }
      w.stage = refund ? 'refunded' : 'paid';
    }
  }
  await db.query('UPDATE family_shop SET wishes=$1,cinema=$2,selection=$3,last_turn=$4,rev=rev+1', [
    JSON.stringify(s.wishes),
    s.cinema,
    s.selection ? JSON.stringify(s.selection) : null,
    s.last_turn,
  ]);
}
export function notifyShop() {
  emitSSE({ type: 'points_updated' });
  emitSSE({ type: 'donetick_updated' });
}
let reviewCount: number | undefined;
export const lastReviewCount = () => reviewCount;
let busy = false;
export async function syncShop() {
  if (!active || busy) return;
  busy = true;
  try {
    await cleanPractice(pool).catch(() => console.warn('Practice cleanup deferred.'));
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
    reviewCount = result.review.length;
    if (result.credited) notifyShop();
  } catch (e) {
    reviewCount = undefined;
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
