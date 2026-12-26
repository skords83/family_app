'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useDonetickRefresh } from '@/hooks/useDonetickRefresh';
import { TaskIcon } from './TaskPresentation';
import { BonusIcon } from './BonusIcon';
import { Coins, coinsByAge } from './ShopPoints';

type Item = {
  key: string;
  id: string;
  title: string;
  points: number;
  frequency: string;
  status: 'open' | 'held' | 'pending' | 'closed' | 'paid';
  version: string;
  name?: string;
  remaining?: number;
  returned?: boolean;
};
export type View = { items: Item[]; grant?: string; ttl?: number; loaded: number };
type Props = {
  due?: string[];
  unavailable?: boolean;
  profile?: string;
  birthdate?: string | null;
  scan?: number;
  authFetch?: (url: string, options?: RequestInit) => Promise<Response>;
};
const base = (process.env.NEXT_PUBLIC_API_URL ?? '') + '/api/donetick/shop/bonus/';
const button = 'rounded-xl font-semibold text-sm min-h-[44px] px-3 py-2 disabled:opacity-50 ';
export function BonusTasks({ profile, birthdate, scan, authFetch, due = [], unavailable }: Props) {
  const parent = !!authFetch;
  const blocked = unavailable || due.length > 0;
  const coins = !parent && coinsByAge(birthdate);
  const request = authFetch ?? fetch;
  const url = base + (parent ? 'parent' : 'child');
  const [view, set] = useState<View>();
  const [message, tell] = useState('');
  const [busy, working] = useState(false);
  const serial = useRef(0);
  const writing = useRef(false);
  const read = useCallback(async () => {
    const seq = ++serial.current;
    try {
      const r = await request(url, { cache: 'no-store', headers: profile ? { 'X-Profile': profile } : {} });
      if (!r.ok)
        throw Error(
          r.status === 403 ? 'Lege deine Figur auf.' : 'Bonusaufgaben konnten nicht geladen werden.',
        );
      const data = await r.json();
      if (seq === serial.current) {
        set({ ...data, loaded: Date.now() });
      }
    } catch (e) {
      if (seq === serial.current) {
        set(undefined);
        tell(e instanceof Error ? e.message : 'Bitte neu laden.');
      }
    }
  }, [profile, url, request]);
  useEffect(() => {
    tell('');
    set(undefined);
    void read();
    return () => {
      serial.current++;
    };
  }, [read, scan]);
  useEffect(() => {
    if (!view?.grant) return;
    const timer = setTimeout(
      () => {
        serial.current++;
        set(undefined);
        tell('Lege deine Figur erneut auf.');
      },
      Math.max(0, view.ttl ?? 0),
    );
    return () => clearTimeout(timer);
  }, [view]);
  useDonetickRefresh(
    !!view,
    () => {
      if (!writing.current) void read();
    },
    15000,
  );
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    if (!view?.items.some((i) => i.status === 'held')) return;
    tick(Date.now());
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [view]);
  async function act(item: Item, action: string) {
    if (!view || writing.current) return;
    writing.current = true;
    working(true);
    tell('');
    serial.current++;
    try {
      const r = await request(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Family-Action': '1',
          ...(profile ? { 'X-Profile': profile } : {}),
        },
        body: JSON.stringify({ action, key: item.key, version: item.version, grant: view.grant }),
      });
      if (!r.ok) {
        const data = await r.json().catch(() => ({}));
        throw Error(data.error || 'Bitte neu laden oder Figur auflegen.');
      }
      window.dispatchEvent(new Event('family:donetick'));
      tell(
        item.title +
          ' · ' +
          (
            {
              take: 'Für dich reserviert',
              release: 'Wieder frei',
              submit: 'Wartet auf Eltern',
              approve: '+' + item.points + ' Punkte gutgeschrieben',
              return: 'Zurückgegeben',
              open: 'Freigegeben',
              close: 'Zurückgezogen',
            } as Record<string, string>
          )[action],
      );
    } catch (e) {
      tell(e instanceof Error ? e.message : 'Bitte den Stand prüfen.');
    } finally {
      await read();
      writing.current = false;
      working(false);
    }
  }
  const items = view?.items ?? [];
  const manual = (i: Item) => ['bei Bedarf', 'saisonal'].includes(i.frequency);
  const hasOffer = items.some((i) => manual(i) && i.status === 'open');
  function row(i: Item) {
    const seconds = Math.max(
      0,
      Math.ceil(((i.remaining ?? 0) - Math.max(0, now - (view?.loaded ?? 0))) / 1000),
    );
    const action = (code: string, label: string, primary = true) => (
      <button
        type="button"
        className={button + (primary ? 'bg-emerald-800 text-white' : 'bg-family-surface2 text-family-text')}
        disabled={busy || (i.status === 'held' && !seconds)}
        onClick={() => act(i, code)}
      >
        {label}
      </button>
    );
    return (
      <div key={i.key} className="flex flex-wrap gap-2 items-center justify-between border-t py-3">
        <div className="flex items-center gap-2 flex-1 min-w-[min(100%,190px)]">
          <BonusIcon id={i.id} />
          <div className="min-w-0 [overflow-wrap:anywhere]">
            <strong className="block leading-tight">
              {i.name && i.name + ' · '}
              {i.title}
            </strong>
            <span className="text-sm text-family-text2">
              {i.points} Pkt.
              {i.status === 'held' && (
                <b className="text-family-success">
                  {' '}
                  · {i.returned ? 'Noch mal prüfen' : 'Reserviert'} · {Math.floor(seconds / 60)}:
                  {String(seconds % 60).padStart(2, '0')}
                </b>
              )}
              {i.status === 'pending' && !parent && ' · Wartet auf Eltern'}
              {i.status === 'paid' && ' · ✓ Gutgeschrieben'}
              {parent && i.status === 'open' && ' · Frei'}
            </span>
            {coins && <Coins amount={i.points} />}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {parent ? (
            <>
              {i.status === 'pending' && (
                <>
                  {action('return', 'Zurückgeben', false)}
                  {action('approve', '✓ Bestätigen')}
                </>
              )}
              {manual(i) &&
                (['closed', 'paid'].includes(i.status)
                  ? action('open', i.status === 'paid' ? 'Erneut freigeben' : 'Freigeben')
                  : i.status === 'open'
                    ? action('close', 'Zurückziehen', false)
                    : null)}
            </>
          ) : (
            <>
              {i.status === 'open' &&
                (blocked ? (
                  <svg
                    aria-label="Gesperrt"
                    role="img"
                    width="24"
                    height="24"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="#57534e"
                    strokeWidth="2"
                  >
                    <rect x="4" y="10" width="16" height="11" rx="3" />
                    <path d="M7 10V7a5 5 0 0 1 10 0v3M12 14v3" />
                  </svg>
                ) : (
                  action('take', '＋ Übernehmen')
                ))}
              {i.status === 'held' && (
                <>
                  {action('release', 'Abgeben', false)}
                  {action('submit', '✓ Fertig')}
                </>
              )}
            </>
          )}
        </div>
      </div>
    );
  }
  function group(title: string, list: Item[], expanded = false) {
    if (!list.length) return null;
    return (
      <details key={title} open={expanded} className="border rounded-xl bg-family-surface px-3">
        <summary className="py-3 font-semibold cursor-pointer">
          {title} · {list.length}
        </summary>
        {list.map(row)}
      </details>
    );
  }
  return (
    <section className="rounded-2xl bg-family-surface border p-4 space-y-3 mt-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-bold">{parent ? 'Bonusaufgaben' : 'Wer möchte helfen?'}</h3>
        {!view && (
          <button
            type="button"
            className="underline text-sm"
            onClick={() => {
              tell('');
              void read();
            }}
          >
            Neu laden
          </button>
        )}
      </div>
      <p
        role="status"
        className="sticky top-2 z-10 rounded-xl bg-family-surface2 p-2 text-sm font-semibold text-family-text2 empty:hidden"
      >
        {busy ? 'Speichere …' : message}
      </p>
      {view && (
        <>
          <p className="text-sm text-family-text2">
            {parent
              ? 'Tägliche Aufgaben starten um Mitternacht, wöchentliche am Montag. Weitere Aufgaben kannst du einzeln freigeben. Erst deine Bestätigung schreibt die Punkte gut.'
              : 'Such dir eine Aufgabe aus, wenn du helfen möchtest. Du hast 30 Minuten. Lege danach deine Figur auf und tippe auf „Fertig“.'}
          </p>
          {!parent && blocked && (
            <div className="bg-family-warm rounded-xl p-3 text-sm text-family-warning">
              {unavailable ? (
                'Warte kurz, bis deine Aufgaben geladen sind.'
              ) : (
                <>
                  <strong>Erst noch erledigen</strong>
                  <div className="flex flex-wrap gap-2 mt-1">
                    {due.map((name, index) => (
                      <span key={index}>
                        <TaskIcon title={name} size={30} /> {name}
                      </span>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}
          {group(
            parent ? 'Bitte prüfen' : 'Wartet auf Eltern',
            items.filter((i) => i.status === 'pending'),
            true,
          )}
          {group(
            parent ? 'Reserviert' : 'Für dich reserviert',
            items.filter((i) => i.status === 'held'),
            true,
          )}
          {parent ? (
            <>
              {group(
                'Bei Bedarf',
                items.filter((i) => i.frequency === 'bei Bedarf' && !['held', 'pending'].includes(i.status)),
              )}
              {group(
                'Saison',
                items.filter((i) => i.frequency === 'saisonal' && !['held', 'pending'].includes(i.status)),
              )}
              {group(
                'Täglich und wöchentlich',
                items.filter((i) => !manual(i) && !['held', 'pending'].includes(i.status)),
              )}
            </>
          ) : (
            <>
              {group(
                'Jetzt freigegeben',
                items.filter((i) => manual(i) && i.status === 'open'),
                true,
              )}
              {group(
                'Heute',
                items.filter((i) => i.frequency === 'täglich' && i.status === 'open'),
                coins && !blocked && !hasOffer && !items.some((i) => i.status === 'held'),
              )}
              {group(
                'Diese Woche',
                items.filter((i) => i.frequency === 'wöchentlich' && i.status === 'open'),
              )}
              {group(
                'Heute gutgeschrieben',
                items.filter((i) => i.status === 'paid'),
              )}
              {!items.length && <p>Gerade sind keine Bonusaufgaben frei.</p>}
            </>
          )}
        </>
      )}
    </section>
  );
}
