'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { chronological, TaskIcon } from '@/components/TaskPresentation';
import { BonusIcon } from '@/components/BonusIcon';
import { RewardIcon } from '@/components/RewardIcon';
import type { Report } from '@/components/DonetickPilot';
import type { View as Bonus } from '@/components/BonusTasks';
import type { View as Practice } from '@/components/Practice';
import type { View as Shop } from '@/components/FamilyShop';
import { labels, type Data as Absences } from './Absences';
import type { useDonetickBoard } from '@/hooks/useDonetickBoard';
import { useDonetickRefresh } from '@/hooks/useDonetickRefresh';

type Props = {
  board: ReturnType<typeof useDonetickBoard>;
  users: { id: string; name: string }[];
  authFetch: (url: string, init?: RequestInit) => Promise<Response>;
  open: (tab: 'tasks' | 'rewards' | 'practice' | 'calendar' | 'points', key?: string) => void;
};
type Sources = { tasks: Report; bonus: Bonus; practice: Practice; shop: Shop; away: Absences };
const base = (process.env.NEXT_PUBLIC_API_URL ?? '') + '/api/donetick/';
const routes = {
  tasks: 'pilot/daily-parent',
  bonus: 'shop/bonus/parent',
  practice: 'shop/practice/parent',
  shop: 'shop/parent',
  away: 'pilot/absences',
};
const names = {
  tasks: 'Aufgaben',
  bonus: 'Bonusaufgaben',
  practice: 'Ziele',
  shop: 'Belohnungen',
  away: 'Abwesenheiten',
};
const date = (v: string) => v.split('-').reverse().join('.');
const panel = 'rounded-2xl bg-family-surface border border-family-border p-4';
const link = 'font-semibold text-teal-800 min-h-10 text-sm underline underline-offset-4';
const row = 'flex flex-wrap gap-2 items-center justify-between';
const button = 'min-h-11 rounded-xl px-3 py-2 text-sm font-semibold disabled:opacity-50 ';
type Review = {
  source: 'tasks' | 'bonus' | 'practice';
  key: string;
  title: string;
  name: string;
  info: string;
  icon: React.ReactNode;
  body: Record<string, unknown>;
  blocked?: boolean;
};
function reviews(data: Partial<Sources>): Review[] {
  const items: Review[] = [];
  for (const t of data.tasks?.tasks ?? [])
    if (t.pending)
      items.push({
        source: 'tasks',
        key: 'task' + t.id,
        name: t.owner,
        title: t.title,
        icon: <TaskIcon title={t.title} size={30} />,
        info: 'Pflichtaufgabe' + (t.date ? ' · ' + date(t.date) : ''),
        body: { id: t.id, version: t.version },
        blocked: t.blocked || !t.available,
      });
  for (const b of data.bonus?.items ?? [])
    if (b.status === 'pending')
      items.push({
        source: 'bonus',
        key: 'bonus' + b.key,
        name: b.name ?? 'Unbekannt',
        title: b.title,
        icon: <BonusIcon id={b.id} />,
        info: 'Bonus · ' + b.points + ' Pkt.',
        body: { key: b.key, version: b.version },
      });
  for (const person of data.practice?.people ?? [])
    for (const step of person.pending ?? [])
      items.push({
        source: 'practice',
        key: 'goal' + step.id,
        name: person.name,
        title: step.label,
        icon: (
          <span aria-hidden className="text-2xl">
            🎯
          </span>
        ),
        info: 'Persönliches Ziel · ' + date(step.day) + ' · ' + step.points + ' Pkt.',
        body: { owner: person.id, id: step.id, today: data.practice?.today },
      });
  return items;
}
export default function Overview({ board, users, authFetch, open }: Props) {
  const [data, set] = useState<Partial<Sources>>({});
  const [failed, fail] = useState<(keyof Sources)[]>([]);
  const [busy, wait] = useState(false);
  const [message, tell] = useState('');
  const [updated, stamp] = useState('');
  const writing = useRef(false);
  const inflight = useRef<AbortController | null>(null);
  const { enabled, shop, refresh } = board;
  const load = useCallback(async () => {
    if (!enabled || writing.current) return;
    inflight.current?.abort();
    const request = new AbortController();
    inflight.current = request;
    const next: Partial<Sources> = {};
    const errors: (keyof Sources)[] = [];
    async function read<K extends keyof Sources>(k: K) {
      try {
        const r = await authFetch(base + routes[k], { signal: request.signal, cache: 'no-store' });
        if (!r.ok || r.status === 204) throw Error();
        next[k] = await r.json();
      } catch {
        errors.push(k);
      }
    }
    await Promise.all([
      read('tasks'),
      read('away'),
      ...(shop ? [read('practice'), read('bonus'), read('shop')] : []),
    ]);
    if (!request.signal.aborted) {
      set(next);
      fail(errors);
      stamp(new Date().toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin' }));
    }
  }, [enabled, shop, authFetch]);
  useEffect(() => {
    void load();
    return () => inflight.current?.abort();
  }, [load]);
  useDonetickRefresh(!!enabled, load, 30000);
  async function decide(item: Review, accept: boolean) {
    if (writing.current || item.blocked) return;
    const action =
      item.source === 'practice'
        ? accept
          ? 'confirm'
          : 'dismiss'
        : accept
          ? 'approve'
          : item.source === 'bonus'
            ? 'return'
            : 'reject';
    writing.current = true;
    inflight.current?.abort();
    wait(true);
    tell('');
    try {
      const r = await authFetch(base + routes[item.source], {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Family-Action': '1' },
        body: JSON.stringify({ ...item.body, action }),
      });
      if (!r.ok)
        throw Error((await r.json().catch(() => ({}))).error || 'Stand geändert. Bitte erneut prüfen.');
      tell(
        item.name +
          ' · ' +
          item.title +
          ' · ' +
          (accept ? 'Bestätigt' : action === 'dismiss' ? 'Zurückgenommen' : 'Zurückgegeben'),
      );
    } catch (e) {
      tell(
        e instanceof Error && !(e instanceof TypeError)
          ? e.message
          : 'Übermittlung unklar. Bitte den Verlauf prüfen.',
      );
    } finally {
      writing.current = false;
      await Promise.all([load(), refresh()]);
      wait(false);
    }
  }
  const pending = reviews(data);
  const held = data.bonus?.items.filter((b) => b.status === 'held') ?? [];
  const periods = data.away?.periods ?? [];
  const people = data.away?.children ?? users;
  const wishes = data.shop?.wishes.filter((w) => w.stage === 'approved' || w.stage === 'open' || (w.group==='individual' && w.stage==='proposed')) ?? [];
  const film = data.shop?.selection;
  const checkFilm = !!film?.ready && !!film.title && !film.approved;
  const funded = wishes.filter(
    (w) => w.stage === 'open' && w.price === w.paid && !(w.id === 'kino-01' && film?.mode === 'children'),
  );
  const today = data.away?.today ?? board.today;
  const missing = failed.some((k) => ['tasks', 'bonus', 'practice'].includes(k));
  return (
    <div className="space-y-4 text-stone-900 text-sm">
      <div className={row}>
        <div>
          <h2 className="text-xl font-bold">Familie heute</h2>
          <p className="text-family-text2">
            {today && date(today)} {updated ? ' · Stand ' + updated : enabled ? 'Wird geladen …' : ''}
          </p>
        </div>
        <button
          className={link}
          disabled={busy}
          onClick={() => {
            void refresh();
            void load();
          }}
        >
          Aktualisieren
        </button>
      </div>
      {board.error && (
        <p role="alert" className="rounded-xl bg-family-warm p-3">
          {board.error}
        </p>
      )}
      {!!failed.length && (
        <p role="alert" className="rounded-xl bg-family-warm p-3">
          Derzeit nicht verfügbar · {failed.map((k) => names[k]).join(', ')}
        </p>
      )}
      {board.needsParents && (
        <p className="bg-family-warm p-3 rounded-xl font-semibold">
          Geschirrspüler ausräumen · Heute bitte die Eltern übernehmen.
        </p>
      )}
      <section className={panel}>
        <div className={row}>
          <h3 className="text-base font-bold">Bitte prüfen</h3>
          {updated && (
            <span
              className={
                'rounded-full px-3 py-1 font-bold ' +
                (pending.length || missing ? 'bg-family-warm text-family-warning' : 'bg-family-good text-family-success')
              }
            >
              {missing ? 'Unvollständig' : pending.length}
            </span>
          )}
        </div>
        <p role="status" className="mt-2 text-family-success empty:hidden">
          {busy ? 'Wird gespeichert …' : message}
        </p>
        {!updated && enabled && <p className="mt-2">Bestätigungen werden geladen …</p>}
        {updated && !pending.length && !missing && (
          <p className="mt-2 text-family-text2">Keine offenen Aufgabenbestätigungen.</p>
        )}
        {pending.map((item) => (
          <div key={item.key} className={row + ' mt-3 border-t pt-3'}>
            <div className="flex items-center gap-3 min-w-0 break-words">
              <span className="shrink-0">{item.icon}</span>
              <div>
                <strong>
                  {item.name} · {item.title}
                </strong>
                <p className="text-family-text2">{item.info}</p>
              </div>
            </div>
            {item.blocked ? (
              <span className="text-family-warning">Bitte den Donetick-Verlauf prüfen.</span>
            ) : (
              <div className="flex gap-2 flex-wrap">
                <button className={button + 'border'} disabled={busy} onClick={() => decide(item, false)}>
                  {item.source === 'practice' ? 'Zurücknehmen' : 'Zurückgeben'}
                </button>
                <button
                  className={button + 'bg-teal-800 text-white'}
                  disabled={busy}
                  onClick={() => decide(item, true)}
                >
                  Bestätigen
                </button>
              </div>
            )}
          </div>
        ))}
      </section>
      {(checkFilm || funded.length > 0 || wishes.some(w=>w.stage==='proposed')) && (
        <section className={panel}>
          <h3 className="text-base font-bold">Zur Freigabe</h3>
          {checkFilm && (
            <button className={link} onClick={() => open('rewards')}>
              Film prüfen · {film?.title} ›
            </button>
          )}
          {[...funded,...wishes.filter(w=>w.stage==='proposed')].map((w) => (
            <button key={w.key} className={link + ' block text-left'} onClick={() => open('rewards', w.key)}>
              {w.title} · {w.stage==='proposed'?'Wunsch bestätigen':w.price+' Pkt.'} ›
            </button>
          ))}
        </section>
      )}
      {board.today && !board.error && (
        <section className={panel}>
          <div className={row}>
            <h3 className="font-bold text-base">Pflichtaufgaben</h3>
            <button className={link} onClick={() => open('tasks')}>
              Aufgaben öffnen
            </button>
          </div>
          {board.schoolHint && <p className="text-teal-800 mb-2">{board.schoolHint}</p>}
          <div className="grid gap-2 sm:grid-cols-2">
            {people.map((p) => {
              const tasks = board.tasks.filter((t) => t.assigned_to === p.id);
              const done = tasks.filter((t) => t.completed_at).length;
              const review = tasks.filter((t) => !t.completed_at && t.pending).length;
              const todo = tasks.filter((t) => !t.completed_at && !t.pending).sort(chronological);
              const active = periods.find(
                (a) => a.child === p.id && today && a.start <= today && a.end >= today,
              );
              return (
                <article key={p.id} className="p-3 bg-family-surface2 rounded-xl">
                  <div className={row}>
                    <b>{p.name}</b>
                    {active && (
                      <span className="text-xs font-semibold bg-family-warm rounded-full px-2 py-1">
                        {labels[active.mode]}
                      </span>
                    )}
                  </div>
                  {tasks.length ? (
                    <>
                      <p className="mt-1">
                        {done === tasks.length
                          ? 'Alles erledigt'
                          : done + ' von ' + tasks.length + ' erledigt'}
                        {review ? ' · ' + review + ' zur Prüfung' : ''}
                      </p>
                      <div className="h-1.5 my-2 bg-family-surface3 rounded-full overflow-hidden flex">
                        <span className="bg-teal-700" style={{ width: (100 * done) / tasks.length + '%' }} />
                        <span
                          className="bg-amber-400"
                          style={{ width: (100 * review) / tasks.length + '%' }}
                        />
                      </div>
                      {!!todo.length && (
                        <details>
                          <summary className="cursor-pointer font-semibold py-1">{todo.length} offen</summary>
                          {todo.map((t) => (
                            <p key={t.id} className="mt-1">
                              <TaskIcon title={t.title} /> {t.title}{' '}
                              {t.date < board.today!
                                ? '· vom ' + date(t.date)
                                : t.due_time
                                  ? '· bis ' + t.due_time
                                  : ''}
                            </p>
                          ))}
                        </details>
                      )}
                    </>
                  ) : (
                    <p>Keine Aufgaben heute</p>
                  )}
                </article>
              );
            })}
          </div>
          {board.tasks.some((t) => t.date < board.today!) && (
            <p className="mt-2">Einschließlich offener Aufgaben aus früheren Tagen.</p>
          )}
        </section>
      )}
      {data.bonus && (
        <section className={panel}>
          <div className={row}>
            <h3 className="font-bold text-base">Übernommene Bonusaufgaben</h3>
            <button className={link} onClick={() => open('tasks', 'bonus')}>
              Verwalten
            </button>
          </div>
          {held.length === 0 && <p className="text-family-text2">Gerade ist keine Aufgabe reserviert.</p>}
          {held.map((b) => (
            <div key={b.key} className="flex items-center gap-2 border-t py-2">
              <BonusIcon id={b.id} />
              <div>
                <b>
                  {b.name} · {b.title}
                </b>
                <p>
                  {b.returned ? 'Zurückgegeben' : 'Reserviert'} · {b.points} Pkt.
                </p>
              </div>
            </div>
          ))}
        </section>
      )}
      {data.shop && (
        <section className={panel}>
          <div className={row}>
            <h3 className="font-bold text-base">Wünsche &amp; Sparziele</h3>
            <button className={link} onClick={() => open('rewards')}>
              Belohnungen öffnen
            </button>
          </div>
          {data.shop.problem && (
            <button className="text-left text-family-warning underline" onClick={() => open('points')}>
              {data.shop.problem} · Punkte prüfen
            </button>
          )}
          {data.shop.cinema && (
            <button
              onClick={() => open('rewards')}
              className="w-full text-left my-2 bg-stone-800 text-white rounded-xl p-3"
            >
              <strong>Familienkino · {date(data.shop.cinema)} ›</strong>
              <p>
                {film?.title || 'Film noch offen'}
                {film?.approved ? ' · Freigegeben' : film?.ready ? ' · Film prüfen' : ''}
              </p>
              {film?.names && <p>Am Zug · {film.names}</p>}
            </button>
          )}
          {!wishes.length && <p>Keine offenen Wünsche.</p>}
          {wishes.map((w) => {
            const personal=w.group==='individual';
            const owner=personal?data.shop?.accounts.find(a=>a.id===w.owner):undefined;
            const saved=personal&&w.stage==='open'&&w.paid===0?Math.min(w.price,Math.max(0,owner?.free??0)):w.paid;
            const pick = w.id === 'kino-01' && film?.mode === 'children' && w.stage === 'open';
            const amounts = Object.entries(w.amounts ?? {})
              .filter(([, n]) => n > 0)
              .map(([id, n]) => (data.shop?.accounts.find((a) => a.id === id)?.name ?? 'Kind') + ' ' + n);
            if (w.subsidy) amounts.push('Eltern ' + w.subsidy);
            return (
              <button
                key={w.key}
                className="block w-full text-left border-t py-3"
                onClick={() => open('rewards', pick ? undefined : w.key)}
              >
                <span className={row}>
                  <strong className="flex items-center gap-2">
                    <RewardIcon id={w.icon??w.id} size={26} />
                    {w.title}{owner?' · '+owner.name:''}
                  </strong>
                  <b>
                    {w.stage==='proposed'?'Prüfen':saved+'/'+w.price+' Pkt.'} ›
                  </b>
                </span>
                <span className="block my-2 h-1.5 rounded-full bg-family-surface3 overflow-hidden">
                  <span
                    className="block h-full bg-teal-700"
                    style={{ width: (100 * saved) / Math.max(1, w.price) + '%' }}
                  />
                </span>
                <span className="block text-family-text2">{amounts.join(' · ')}</span>
                <span className="font-semibold text-teal-800">
                  {w.stage==='proposed'?'Wunsch bestätigen':personal&&w.stage==='open'&&w.paid===0?
                    (saved>=w.price?'Sparziel erreicht · wartet auf Einlösewunsch':'Noch '+(w.price-saved)+' Pkt.'):
                    w.stage === 'approved'
                    ? 'Bereit zum Einlösen'
                    : w.paid < w.price
                      ? 'Noch ' + (w.price - w.paid) + ' Pkt.'
                      : pick
                        ? 'Filmauswahl ansehen'
                        : 'Bereit zur Freigabe'}
                </span>
              </button>
            );
          })}
        </section>
      )}
      {data.away && (
        <section className={panel}>
          <div className={row}>
            <h3 className="font-bold text-base">Abwesenheiten &amp; Ausnahmen</h3>
            <button className={link} onClick={() => open('calendar')}>
              Kalender öffnen
            </button>
          </div>
          {!periods.length && <p>Keine aktiven oder geplanten Ausnahmen.</p>}
          {periods.map((p) => (
            <div key={p.period} className="border-t py-2">
              <b>
                {people.find((c) => c.id === p.child)?.name} · {labels[p.mode]}
              </b>
              <p>
                {p.start > data.away!.today ? 'Geplant · ' + date(p.start) : 'Aktiv'} bis {date(p.end)}
              </p>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
