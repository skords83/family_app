'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useDonetickRefresh } from '@/hooks/useDonetickRefresh';

type Account = {
  id: string;
  name: string;
  balance: number;
  converted: number;
  reserved: number;
  free: number;
};
type Offer = { id: string; title: string; price: number; group: string };
type Wish = Offer & {
  cinema?: string;
  key: string;
  stage: string;
  detail: string;
  mine?: number;
  paid: number;
  amounts?: Record<string, number>;
};
type View = {
  rev: number;
  started?: string;
  opening?: Account[];
  preview: string;
  pending: number;
  accounts: Account[];
  me?: Account;
  catalog: Offer[];
  wishes: Wish[];
  cinema?: string;
  grant?: string;
  ttl?: number;
  checked?: string;
  problem?: string;
};
type Props = {
  profile?: string;
  scan?: number;
  points?: boolean;
  authFetch?: (url: string, init?: RequestInit) => Promise<Response>;
};
const box = 'rounded-2xl bg-white border border-stone-200 p-4 space-y-3';
const input = 'min-w-0 max-w-full border border-stone-300 bg-white rounded-xl p-2';
const btn = 'rounded-xl bg-stone-100 border px-3 py-2 font-semibold disabled:opacity-40';
const primary = 'rounded-xl bg-emerald-800 text-white px-4 py-3 font-semibold disabled:opacity-40';
const labels: Record<string, string> = {
  persoenlich: 'Für mich',
  gemeinsam: 'Für alle',
  kino: 'Familienkino',
  sparziel: 'Sparziele',
};
const stage: Record<string, string> = {
  open: 'Offen',
  approved: 'Freigegeben',
  paid: 'Eingelöst',
  refunded: 'Erstattet',
  cancelled: 'Abgesagt',
};
const date = (v: string) => v.split('-').reverse().join('.');
type Send = (action: string, data?: Record<string, unknown>) => void;

function Contribution({ offer, wish, free, send }: { offer: Offer; wish?: Wish; free: number; send: Send }) {
  const mine = wish?.mine ?? 0;
  const rest = offer.price - (wish?.paid ?? 0);
  const max = Math.min(free, rest) + mine;
  const personal = offer.group === 'persoenlich';
  const [amount, edit] = useState(mine || Math.min(1, max));
  const value = personal ? offer.price : amount;
  return (
    <details className="border-t py-3">
      <summary className="cursor-pointer font-medium">
        {offer.title} · {offer.price} Pkt.
      </summary>
      {wish?.detail && <p>{wish.detail}</p>}
      {wish && (
        <>
          <progress className="w-full accent-emerald-700" max={offer.price} value={wish.paid} />
          <p className="text-sm">
            Von dir {mine} · Noch {rest} Punkte
          </p>
        </>
      )}
      {!rest ? (
        <p>{wish?.stage === 'approved' ? 'Freigegeben' : 'Wartet auf Eltern'}</p>
      ) : (
        <div className="space-y-2 mt-2">
          {!personal && (
            <label className="flex items-center gap-2">
              Dein Anteil
              <input
                className={input + ' w-20'}
                type="number"
                min={0}
                max={max}
                value={amount || ''}
                onChange={(e) => edit(Number(e.target.value))}
              />
            </label>
          )}
          {max < (personal ? offer.price : 1) && <p>Du brauchst noch Punkte.</p>}
          <div className="flex gap-2 flex-wrap">
            <button
              className={primary}
              disabled={value <= 0 || value === mine || value > max || !Number.isInteger(value)}
              onClick={() => send('contribute', { offer: offer.id, key: wish?.key, amount: value })}
            >
              {value} Pkt. {mine ? 'als neuen Anteil setzen' : 'reservieren'}
            </button>
            {mine > 0 && (
              <button className={btn} onClick={() => send('contribute', { key: wish?.key, amount: 0 })}>
                Zurückziehen
              </button>
            )}
          </div>
        </div>
      )}
    </details>
  );
}
export function FamilyShop({ authFetch, profile, scan, points }: Props) {
  const [view, set] = useState<View>();
  const [busy, working] = useState(false);
  const [message, tell] = useState('');
  const [confirmed, confirm] = useState('');
  const pending = useRef(false);
  const seq = useRef(0);
  const url =
    (process.env.NEXT_PUBLIC_API_URL ?? '') + '/api/donetick/shop/' + (authFetch ? 'parent' : 'child');
  const request = authFetch ?? fetch;
  const read = useCallback(async () => {
    const n = ++seq.current;
    try {
      const r = await request(url, { cache: 'no-store', headers: profile ? { 'X-Profile': profile } : {} });
      if (!r.ok)
        throw Error(
          r.status === 403
            ? 'Lege deine Figur auf, um deine Punkte zu sehen.'
            : 'Bitte erneut anmelden oder neu laden.',
        );
      const data = await r.json();
      if (n === seq.current) set(data);
    } catch (e) {
      if (n === seq.current) {
        set(undefined);
        tell(e instanceof Error ? e.message : 'Verbindung prüfen.');
      }
    }
  }, [profile, url, request]);
  useEffect(() => {
    tell('');
    void read();
    return () => {
      seq.current++;
    };
  }, [read, scan]);
  useEffect(() => {
    if (!view?.grant) return;
    const t = setTimeout(
      () => {
        set(undefined);
        tell('Bitte deine Figur neu auflegen.');
      },
      Math.max(0, view.ttl ?? 0),
    );
    return () => clearTimeout(t);
  }, [view]);
  useDonetickRefresh(
    !!view && !busy,
    () => {
      if (!pending.current) void read();
    },
    authFetch ? 30000 : 10000,
  );
  async function send(action: string, data: Record<string, unknown> = {}) {
    if (!view || pending.current) return;
    pending.current = true;
    working(true);
    tell('');
    seq.current++;
    try {
      const r = await request(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Family-Action': '1',
          ...(profile ? { 'X-Profile': profile } : {}),
        },
        body: JSON.stringify({ ...data, action, rev: view.rev, grant: view.grant }),
      });
      if (!r.ok) throw Error((await r.json().catch(() => ({}))).error || 'Bitte den aktuellen Stand prüfen.');
      tell(action === 'activate' ? 'Die neuen Guthaben sind aktiv.' : 'Gespeichert.');
      window.dispatchEvent(new Event('family:donetick'));
    } catch (e) {
      tell(e instanceof Error ? e.message : 'Stand unklar. Bitte prüfen.');
    } finally {
      await read();
      working(false);
      pending.current = false;
    }
  }
  if (!view)
    return (
      <div className={box}>
        {message || 'Lade Guthaben …'}{' '}
        {message && (
          <button
            className={btn}
            onClick={() => {
              tell('');
              void read();
            }}
          >
            Aktualisieren
          </button>
        )}
      </div>
    );
  const v = view;
  const live = v.wishes.filter((w) => ['open', 'approved'].includes(w.stage));
  const decision = (w: Wish) => (
    <article key={w.key} className={box}>
      <strong>
        {w.title} · {w.paid}/{w.price} Pkt.
      </strong>
      <p>
        {w.detail} {w.cinema && date(w.cinema)} · {stage[w.stage]}
      </p>
      <p>
        {Object.entries(w.amounts ?? {})
          .map(([id, n]) => (v.accounts.find((a) => a.id === id)?.name ?? '?') + ' ' + n)
          .join(' · ')}
      </p>
      <div className="flex flex-wrap gap-2">
        {w.stage === 'open' && w.price === w.paid && (
          <button className={primary} onClick={() => send('approve', { key: w.key })}>
            Freigeben
          </button>
        )}
        {w.stage === 'approved' && (
          <button className={primary} onClick={() => send('pay', { key: w.key })}>
            Einlösen und abbuchen
          </button>
        )}
        {['open', 'approved'].includes(w.stage) && (
          <button className={btn} onClick={() => send('cancel', { key: w.key })}>
            Absagen
          </button>
        )}
        {w.stage === 'paid' && (
          <button className={btn} onClick={() => send('refund', { key: w.key })}>
            Alle Anteile erstatten
          </button>
        )}
      </div>
    </article>
  );
  return (
    <fieldset disabled={busy} className="min-w-0 space-y-3">
      <p role="status">{busy ? 'Speichere …' : message}</p>
      {v.me ? (
        <>
          <div className={box}>
            <strong className="text-2xl">{v.me.free} Punkte frei</strong>
            <p>
              {v.me.reserved} reserviert · {v.me.balance} insgesamt
            </p>
            <p className="text-sm">
              Du entscheidest, wie viel du gibst. Bei gemeinsamen Wünschen dürfen alle mitmachen.
            </p>
          </div>
          {['kino', 'gemeinsam', 'persoenlich', 'sparziel'].map((g) => {
            const offers = v.catalog.filter(
              (o) =>
                o.group === g &&
                (['persoenlich', 'gemeinsam'].includes(g) || live.some((w) => w.id === o.id)),
            );
            if (!offers.length) return null;
            return (
              <section className={box} key={g}>
                <h3 className="font-bold">
                  {labels[g]} {g === 'kino' && v.cinema && date(v.cinema)}
                </h3>
                {offers.map((o) => {
                  const w = live.find((x) => x.id === o.id);
                  return (
                    <Contribution key={o.id + '-' + v.rev} offer={o} wish={w} free={v.me!.free} send={send} />
                  );
                })}
              </section>
            );
          })}
        </>
      ) : points ? (
        <section className={box}>
          <h3 className="font-bold">{v.started ? 'Guthaben' : 'Punkte umstellen · Vorschau 10:1'}</h3>
          {v.accounts.map((a) => (
            <p key={a.id}>
              <strong>{a.name}</strong> ·{' '}
              {v.started
                ? a.free + ' frei · ' + a.reserved + ' reserviert · ' + a.balance + ' gesamt'
                : a.balance + ' → ' + a.converted}
            </p>
          ))}
          {!v.started ? (
            <>
              <p>
                Einmalige Umrechnung auf ganze Punkte. Ab 5 Restpunkten wird aufgerundet. Die alten Buchungen
                bleiben erhalten.
              </p>
              <p>
                Ab diesem Zeitpunkt zählen neu erledigte und bestätigte Donetick-Aufgaben. Die bisherigen
                Aufgaben und der alte Shop werden gesperrt. Es gibt keinen automatischen Rückweg.
              </p>
              <p>Offene alte Aufgaben unter „Nutzer“ prüfen. Negative Salden vorab korrigieren.</p>
              {v.pending > 0 && (
                <p role="alert">Bitte erst unter Belohnungen {v.pending} offene Anträge abschließen.</p>
              )}
              <label className="block">
                <input
                  type="checkbox"
                  checked={confirmed === v.preview}
                  onChange={(e) => confirm(e.target.checked ? v.preview : '')}
                />{' '}
                Salden geprüft, Sicherung vorhanden und Einlösung nur noch hier.
              </label>
              <button
                className={primary}
                disabled={!!v.pending || confirmed !== v.preview || v.accounts.some((a) => a.balance < 0)}
                onClick={() => send('activate', { preview: v.preview, confirm: true })}
              >
                Guthaben umrechnen und neuen Shop starten
              </button>
              <details>
                <summary>Katalog ansehen ({v.catalog.length})</summary>
                {v.catalog.map((o) => (
                  <p key={o.id}>
                    {o.title} · {o.price}
                  </p>
                ))}
              </details>
            </>
          ) : (
            <>
              <p>Start {new Date(v.started).toLocaleString('de-DE', { timeZone: 'Europe/Berlin' })}</p>
              <details>
                <summary>Umrechnung ansehen</summary>
                {v.opening?.map((a) => (
                  <p key={a.id}>
                    {a.name} · {a.balance} → {a.converted}
                  </p>
                ))}
              </details>
              {v.problem && <p role="alert">{v.problem}</p>}
              <p>
                Letzter Abgleich{' '}
                {v.checked
                  ? new Date(v.checked).toLocaleString('de-DE', { timeZone: 'Europe/Berlin' })
                  : 'steht aus'}
              </p>
              <button className={btn} onClick={() => send('sync')}>
                Jetzt abgleichen
              </button>
              <form
                className="grid gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  const f = new FormData(e.currentTarget);
                  void send('adjust', {
                    user: f.get('user'),
                    amount: Number(f.get('amount')),
                    detail: f.get('reason'),
                  });
                  e.currentTarget.reset();
                }}
              >
                <strong>Punkte korrigieren</strong>
                <select className={input} name="user">
                  {v.accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
                <input
                  required
                  className={input}
                  type="number"
                  name="amount"
                  placeholder="Punkte mit Vorzeichen"
                />
                <input required className={input} name="reason" placeholder="Grund" />
                <button className={btn}>Korrektur buchen</button>
              </form>
            </>
          )}
        </section>
      ) : (
        <>
          <section className={box}>
            <strong>Familienkino · kostenlos</strong>
            {v.cinema ? (
              <>
                <p>{date(v.cinema)}</p>
                <button
                  className={btn}
                  onClick={() => {
                    if (window.confirm('Abend beenden und alle nicht eingelösten Kinoanteile freigeben?'))
                      void send('end');
                  }}
                >
                  Kinoabend beenden
                </button>
              </>
            ) : (
              <form
                className="grid gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  const f = new FormData(e.currentTarget);
                  void send('cinema', {
                    date: f.get('date'),
                    items: f.getAll('item'),
                    detail: f.get('film'),
                  });
                }}
              >
                <input aria-label="Kinodatum" type="date" name="date" className={input} required />
                {v.catalog
                  .filter((o) => o.group === 'kino')
                  .map((o) => (
                    <label key={o.id}>
                      <input type="checkbox" name="item" value={o.id} /> {o.title} · {o.price} Pkt.
                    </label>
                  ))}
                <input className={input} name="film" placeholder="Vereinbarter Film bei Filmauswahl" />
                <button className={primary}>Kinoabend öffnen</button>
              </form>
            )}
          </section>
          <details className={box}>
            <summary>Sparziel freigeben</summary>
            {v.catalog
              .filter((o) => o.group === 'sparziel')
              .map((o) => (
                <button
                  key={o.id}
                  className={btn}
                  disabled={live.some((w) => w.id === o.id)}
                  onClick={() => send('goal', { offer: o.id })}
                >
                  {o.title} · {o.price}
                </button>
              ))}
          </details>
          <h3 className="font-bold">Offene Wünsche · {live.length}</h3>
          {live.map(decision)}
          <details>
            <summary>Abgeschlossene Wünsche und Erstattungen</summary>
            {v.wishes.filter((w) => !live.includes(w)).map(decision)}
          </details>
        </>
      )}
    </fieldset>
  );
}
