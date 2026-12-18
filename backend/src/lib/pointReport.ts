import type { DB, loadShop } from './shop';
import { formatDateInAppTz, getTodayInAppTz } from '../utils/date';

type View = Awaited<ReturnType<typeof loadShop>>;
type Event = { user_id: string; day: string; points: number; external_ref: string | null };
function offset(day: string, n: number) {
  return new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10);
}
const empty = () => ({ duties: 0, bonus: 0, practice: 0, spent: 0, refunds: 0, corrections: 0 });
type Counts = ReturnType<typeof empty>;
function add(a: Counts, b: Counts) {
  for (const key of Object.keys(a) as (keyof Counts)[]) a[key] += b[key];
}
function change(a: Counts) {
  return a.duties + a.bonus + a.practice + a.refunds - a.spent + a.corrections;
}
// Same read-only database snapshot as the wallet. Dates are local posting days,
// including today. A wish may have several payers, but only one redemption.
export async function pointReport(db: DB, v: View, today = getTodayInAppTz()) {
  if (!v.state.started) return;
  const first = formatDateInAppTz(v.state.started);
  const { rows } = await db.query<Event>(
    `
 SELECT user_id,to_char(created_at AT TIME ZONE 'Europe/Berlin','YYYY-MM-DD') AS day,
 points,external_ref FROM point_events
 WHERE created_at >= $1::timestamptz
 AND created_at >= ($2::date::timestamp AT TIME ZONE 'Europe/Berlin')
 AND created_at < (($3::date + 1)::timestamp AT TIME ZONE 'Europe/Berlin')
 AND (external_ref IS NULL OR external_ref NOT LIKE 'conversion:%')`,
    [v.state.started, offset(today, -27), today],
  );
  const wishes = new Map(v.state.wishes.map((w) => [w.key, w]));
  const undated = v.state.wishes.some(
    (w) => !w.paidDay && !Object.keys(w.amounts).length && ['paid', 'refunded'].includes(w.stage),
  );
  function period(span: number) {
    const start = [first, offset(today, 1 - span)].sort().pop()!;
    const days = Math.max(1, 1 + (Date.parse(today) - Date.parse(start)) / 86400000);
    const people = new Map(
      v.accounts.map((a) => [
        a.id,
        { id: a.id, name: a.name, balance: a.balance, reserved: a.reserved, free: a.free, ...empty() },
      ]),
    );
    const movements = new Map<string, number>();
    const transactions = new Map<
      string,
      { title: string; count: number; returned: number; points: number }
    >();
    const seen = new Set<string>();
    function reward(key: string, action: string, points: number) {
      const w = wishes.get(key);
      const title = w?.title ?? 'Frühere Belohnung';
      const stat = transactions.get(title) ?? { title, count: 0, returned: 0, points: 0 };
      const ref = key + ':' + action;
      if (!seen.has(ref)) {
        if (action === 'pay') stat.count++;
        else stat.returned++;
        seen.add(ref);
      }
      stat.points -= points;
      transactions.set(title, stat);
    }
    for (const row of rows) {
      const a = people.get(row.user_id);
      if (!a || row.day < start) continue;
      const [kind, key, action] = (row.external_ref ?? '').split(':');
      const n = row.points;
      if (kind === 'donetick' && n > 0) a.duties += n;
      else if (kind === 'bonus' && n > 0) a.bonus += n;
      else if (kind === 'practice' && n > 0) a.practice += n;
      else if (kind === 'wish' && key && ((action === 'pay' && n < 0) || (action === 'refund' && n > 0))) {
        if (action === 'pay') a.spent -= n;
        else a.refunds += n;
        reward(key, action, n);
      } else a.corrections += n;
      movements.set(row.day, (movements.get(row.day) ?? 0) + n);
    }
    for (const w of wishes.values()) {
      if (Object.keys(w.amounts).length) continue;
      if (w.paidDay && w.paidDay >= start && w.paidDay <= today) reward(w.key, 'pay', 0);
      if (w.refundDay && w.refundDay >= start && w.refundDay <= today) reward(w.key, 'refund', 0);
    }
    const total = empty();
    const children = Array.from(people.values()).sort((a, b) => a.name.localeCompare(b.name, 'de'));
    for (const a of children) add(total, a);
    const balance = children.reduce((s, a) => s + a.balance, 0);
    const reserved = children.reduce((s, a) => s + a.reserved, 0);
    const opening = balance - change(total);
    let running = opening;
    const trend = Array.from({ length: days }, (_, i) => {
      const day = offset(start, i);
      running += movements.get(day) ?? 0;
      return { day, balance: running };
    });
    return {
      start,
      today,
      days,
      opening,
      balance,
      reserved,
      free: balance - reserved,
      total,
      children,
      trend,
      rewards: Array.from(transactions.values()).sort(
        (a, b) => b.count - a.count || a.title.localeCompare(b.title, 'de'),
      ),
    };
  }
  return { week: period(7), month: period(28), undated };
}
