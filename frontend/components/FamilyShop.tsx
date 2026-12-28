'use client';
import { PointReport, type Report } from './PointReport';
import { CoinPicker, Coins, coinsByAge } from './ShopPoints';
import { RewardIcon } from './RewardIcon';
import { GoalProposal } from './GoalProposal';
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
  icon?: string;
  owner?: string;
  seatsTaken?: boolean;
  subsidy?: number;
  cinema?: string;
  key: string;
  stage: string;
  detail: string;
  mine?: number;
  paid: number;
  amounts?: Record<string, number>;
};
export type View = {
  report?: Report;
  selection?: {
    mode: string;
    title: string;
    names?: string;
    canChoose?: boolean;
    agreed?: boolean;
    ready?: boolean;
    approved: boolean;
  };
  nextTurn?: string;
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
  birthdate?: string | null;
  profile?: string;
  scan?: number;
  points?: boolean;
  focusWish?: string;
  authFetch?: (url: string, init?: RequestInit) => Promise<Response>;
};
const box = 'min-w-0 rounded-2xl bg-family-surface border border-family-border p-4 space-y-3';
const input = 'min-w-0 max-w-full border border-family-border-ui bg-family-surface rounded-xl p-2';
const btn = 'rounded-xl bg-family-surface2 border px-3 py-2 font-semibold disabled:opacity-40';
const primary = 'rounded-xl bg-emerald-800 text-white px-4 py-3 font-semibold disabled:opacity-40';
const labels: Record<string, string> = {
  persoenlich: 'Für mich',
  gemeinsam: 'Für alle',
  kino: 'Familienkino',
  sparziel: 'Sparziele',
};
const stage: Record<string, string> = {
  proposed: 'Wartet auf Eltern',
  open: 'Offen',
  approved: 'Freigegeben',
  paid: 'Eingelöst',
  refunded: 'Erstattet',
  cancelled: 'Abgesagt',
};
const date = (v: string) => v.split('-').reverse().join('.');
type Send = (action: string, data?: Record<string, unknown>) => void;

const modes: Record<string, string> = {
  family: 'Familienentscheidung',
  parents: 'Elternkino',
  rotation: 'Wunschkino',
  children: 'Kinderwahl',
  legacy: 'Bisherige Filmauswahl',
};
function Selection({ v, send }: { v: View; send: Send }) {
  const x = v.selection;
  if (!x || !v.cinema) return null;
  const chosen = x.mode === 'children' || x.mode === 'rotation';
  const edit = !v.me && !chosen && x.mode !== 'legacy';
  return (
    <div className="space-y-2 bg-family-warm rounded-xl p-3">
      <strong>
        {modes[x.mode]} · {date(v.cinema)}
      </strong>
      {x.names && <p>Am Zug · {x.names}</p>}
      {x.mode === 'children' && !x.names && (
        <p>
          Ein oder zwei Kinder können für zusammen 15 Punkte den Film wählen. Ohne Kauf entscheidet die
          Familie.
        </p>
      )}
      {x.title && (
        <p>
          {x.approved ? 'Film' : 'Vorschlag'} · <strong>{x.title}</strong>
        </p>
      )}
      {chosen && !x.approved && x.names && (
        <p>
          {!x.title
            ? 'Die Filmauswahl ist offen.'
            : x.ready
              ? 'Die Eltern prüfen den Film.'
              : 'Die zweite Stimme fehlt noch.'}
        </p>
      )}
      {x.canChoose && x.title && !x.agreed && (
        <button className={primary} onClick={() => send('agree')}>
          Ich bin einverstanden
        </button>
      )}
      {(edit || x.canChoose) && (
        <form
          className="grid gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void send(edit ? 'setTitle' : 'propose', { detail: new FormData(e.currentTarget).get('film') });
          }}
        >
          <input
            aria-label="Filmtitel"
            name="film"
            required
            maxLength={90}
            className={input}
            placeholder="Filmtitel"
          />
          <button className={btn}>
            {edit ? 'Film festlegen' : x.title ? 'Anderen Film vorschlagen' : 'Film vorschlagen'}
          </button>
        </form>
      )}
      {!v.me && chosen && !x.approved && x.title && (
        <div className="flex flex-wrap gap-2">
          <button className={primary} disabled={!x.ready} onClick={() => send('approveFilm')}>
            Film freigeben
          </button>
          <button className={btn} onClick={() => send('returnFilm')}>
            Neue Auswahl erbitten
          </button>
        </div>
      )}
    </div>
  );
}
function Contribution({
  offer,
  wish,
  free,
  send,
  coins,
}: {
  coins: boolean;
  offer: Offer;
  wish?: Wish;
  free: number;
  send: Send;
}) {
  const mine = wish?.mine ?? 0;
  const rest = offer.price - (wish?.paid ?? 0);
  const max = Math.min(free, rest) + mine;
  const personal = offer.group === 'persoenlich';
  const [amount, edit] = useState(mine || Math.min(1, max));
  const value = personal
    ? offer.price
    : coins && (!Number.isInteger(amount) || amount < 1 || amount > max)
      ? mine || Math.min(1, max)
      : amount;
  const seatsFull = !!wish?.seatsTaken && !mine && rest > 0;
  const affordable = !seatsFull && rest > 0 && free >= rest;
  const saved = wish?.paid ?? 0;
  return (
    <details className="group border-t py-2">
      <summary className="flex items-center gap-2 min-h-[56px] cursor-pointer list-none [&::-webkit-details-marker]:hidden">
        <span className="grid place-items-center shrink-0 rounded-xl bg-family-warm w-12 h-12">
          <RewardIcon id={offer.id} />
        </span>
        <span className="min-w-0 flex-1 font-semibold leading-tight [overflow-wrap:anywhere]">
          {offer.title}
        </span>
        <span
          className={
            'shrink-0 rounded-lg px-1.5 py-1 text-sm font-bold ' +
            (affordable ? 'bg-family-good text-family-success' : 'text-family-text2')
          }
        >
          {affordable && (
            <span aria-label="Genug Punkte" role="img">
              ✓{' '}
            </span>
          )}
          {saved > 0 && rest > 0 ? 'Noch ' + rest : offer.price} Pkt.
        </span>
        <svg
          aria-hidden="true"
          className="shrink-0 group-open:rotate-180"
          width="16"
          height="16"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
        >
          <path d="M2 5L8 11L14 5" />
        </svg>
      </summary>
      {!!wish?.subsidy && <p>Elternzuschuss · {wish.subsidy} Pkt.</p>}
      {wish?.detail && <p>{wish.detail}</p>}
      {personal && coins && <Coins amount={offer.price} />}
      {!personal && (
        <div className="space-y-1">
          <p className="text-sm font-semibold">
            {saved} von {offer.price} Punkten · Noch {rest}
          </p>
          {coins && offer.price <= 20 ? (
            <Coins amount={saved} goal={offer.price} />
          ) : (
            <progress
              aria-label="Gemeinsam gespart"
              className="w-full accent-emerald-700"
              max={offer.price}
              value={saved}
            />
          )}
          {mine > 0 && <p className="text-sm">Dein bisheriger Anteil · {mine} Pkt.</p>}
        </div>
      )}
      {seatsFull ? (
        <p>Es wählen schon zwei Kinder. Bei den Snacks kannst du mitmachen.</p>
      ) : !rest ? (
        <p>
          {wish?.stage === 'approved'
            ? 'Freigegeben'
            : wish?.id === 'kino-01'
              ? 'Finanziert · siehe Filmauswahl'
              : 'Wartet auf Eltern'}
        </p>
      ) : (
        <div className="space-y-2 mt-2">
          {!personal &&
            (coins ? (
              <CoinPicker value={value} max={max} onChange={edit} />
            ) : (
              <label className="flex items-center gap-2">
                Dein Anteil
                <input
                  className={input + ' w-20'}
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={max}
                  value={amount || ''}
                  onChange={(e) => edit(Number(e.target.value))}
                />
              </label>
            ))}
          {max < (personal ? offer.price : 1) && <p>Du brauchst noch Punkte.</p>}
          <div className="flex gap-2 flex-wrap">
            <button
              className={primary}
              disabled={value <= 0 || value === mine || value > max || !Number.isInteger(value)}
              onClick={() => send('contribute', { offer: offer.id, key: wish?.key, amount: value })}
            >
              {coins && <span aria-hidden="true">✓ </span>}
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
function GoalProgress({value,max,label}:{value:number;max:number;label:string}){
  return <div role="progressbar" aria-label={label} aria-valuemax={max} aria-valuemin={0} aria-valuenow={value}
    className="h-2 w-full rounded-full bg-family-surface3 overflow-hidden"><div className="h-full rounded-full bg-[#829875]" style={{width:100*value/Math.max(1,max)+'%'}}/></div>;
}
function GoalIconPicker({ catalog, initial }: { catalog: Offer[]; initial?: string }) {
  const [icon, setIcon] = useState(initial ?? 'personal-goal');
  return <label className="flex min-w-0 items-center gap-2">
    <RewardIcon id={icon} size={36}/>
    <span>Bild</span>
    <select name="icon" className={input + ' flex-1 w-0'} value={icon} onChange={e => setIcon(e.target.value)}>
      <option value="personal-goal">Stern · eigener Wunsch</option>
      {catalog.map(o => <option key={o.id} value={o.id}>{o.title}</option>)}
    </select>
  </label>;
}

export function PersonalGoal({ goal, free, send }: { goal: Wish; free: number; send: Send }) {
  const requested = goal.paid > 0;
  const progress = requested ? goal.price : Math.max(0, Math.min(free, goal.price));
  const remaining = Math.max(0, goal.price - progress);
  return <section className={box} aria-label="Mein Sparziel">
    <div className="flex gap-3 items-center">
      <span className="shrink-0 rounded-xl bg-family-warm p-2"><RewardIcon id={goal.icon ?? goal.id} size={48}/></span>
      <div className="min-w-0">
        <h3 className="text-sm font-semibold text-family-text2">Mein Sparziel</h3>
        <p className="text-lg font-semibold [overflow-wrap:anywhere]">{goal.title}</p>
      </div>
    </div>
    {goal.stage === 'proposed' ? <p>Deine Eltern prüfen deinen Wunsch.</p> : <>
      <div className="flex items-baseline justify-between gap-2 flex-wrap">
        <strong className="text-xl tabular-nums">{progress} / {goal.price} Punkte</strong>
        <span className="text-sm">{requested ? 'Einlösung angefragt' : remaining ? 'Noch ' + remaining : 'Ziel erreicht!'}</span>
      </div>
      <GoalProgress label="Fortschritt Sparziel" value={progress} max={goal.price}/>
      {requested ? <p className="text-sm">Deine Eltern bestätigen und buchen die Einlösung.</p> : <>
        <p className="text-sm text-family-text2">Deine Punkte bleiben frei verfügbar.</p>
        <button className={primary + ' w-full'} disabled={remaining > 0} onClick={() => send('personalGoalRedeem', { key: goal.key })}>Einlösung anfragen</button>
      </>}
    </>}
  </section>;
}

export function FamilyShop({ authFetch, focusWish, profile, scan, points, birthdate }: Props) {
  const target = useRef<HTMLElement>(null);
  const focused = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (focusWish && target.current && focused.current !== focusWish) {
      focused.current = focusWish;
      target.current.focus({ preventScroll: true });
      target.current.scrollIntoView({ block: 'center' });
    }
  });
  const [manualCoins, setManualCoins] = useState<boolean>();
  const coins = manualCoins ?? coinsByAge(birthdate);
  const [mode, setMode] = useState('family');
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
      const r = await request(points && authFetch ? url + '?report=1' : url, { cache: 'no-store', headers: profile ? { 'X-Profile': profile } : {} });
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
  }, [profile, url, request, points, authFetch]);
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
    if (!view || pending.current) return false;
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
      return true;
    } catch (e) {
      tell(e instanceof Error ? e.message : 'Stand unklar. Bitte prüfen.');
      return false;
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
  const live = v.wishes.filter((w) => ['proposed', 'open', 'approved'].includes(w.stage));
  const goal = live.find(w => w.group === 'individual');
  const decision = (w: Wish) => (
    <article key={w.key} ref={focusWish === w.key ? target : undefined} tabIndex={-1}
      className={box + ' focus:ring-2 focus:ring-teal-700'}>
      <strong>
        <RewardIcon id={w.icon ?? w.id} size={32} /> {w.title}
        {w.group === 'individual' ? ' · ' + (v.accounts.find(a => a.id === w.owner)?.name ?? '?') : ''}
        {w.stage !== 'proposed' && ' · ' + w.paid + '/' + w.price + ' Pkt.'}
      </strong>
      <p>
        {w.detail} {w.cinema && date(w.cinema)} · {stage[w.stage]}
      </p>
      <p>
        {Object.entries(w.amounts ?? {})
          .map(([id, n]) => (v.accounts.find((a) => a.id === id)?.name ?? '?') + ' ' + n)
          .join(' · ')}
      </p>
      {w.group === 'individual' && (w.stage === 'proposed' || (w.stage === 'open' && w.paid === 0)) && (
        <form className="grid min-w-0 gap-2" onSubmit={e => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          send(w.stage === 'proposed' ? 'personalGoalConfirm' : 'personalGoalEdit', { key: w.key, detail: f.get('title'), price: Number(f.get('price')), icon: f.get('icon') });
        }}>
          <label className="grid min-w-0 gap-1">Wunsch<input name="title" required maxLength={90} defaultValue={w.title} className={input+' w-full'}/></label>
          <label className="grid gap-1">Punkte<input name="price" type="number" min={1} max={10000} required defaultValue={w.price || undefined} className={input + ' w-24'}/></label>
          <GoalIconPicker catalog={v.catalog} initial={w.icon}/>
          <button className={primary}>{w.stage==='proposed'?'Sparziel bestätigen':'Änderung speichern'}</button>
        </form>
      )}
      {w.group === 'individual' && w.stage === 'open' && w.paid === 0 && <p className="text-sm text-family-text2">Das Kind spart frei. Noch keine Punkte reserviert.</p>}
      {!!w.subsidy && <p>Elternzuschuss · {w.subsidy} Pkt.</p>}
      {w.stage === 'open' && w.group === 'sparziel' && (
        <form
          key={w.key + '-' + v.rev}
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void send('subsidy', {
              key: w.key,
              amount: Number(new FormData(e.currentTarget).get('subsidy')),
            });
          }}
        >
          <label className="grid gap-1">
            Elternzuschuss gesamt
            <input
              name="subsidy"
              type="number"
              min={0}
              required
              max={w.price - w.paid + (w.subsidy ?? 0)}
              defaultValue={w.subsidy ?? 0}
              className={input}
            />
          </label>
          <button className={btn}>Zuschuss speichern</button>
          <p className="text-sm">Noch {w.price - w.paid} Pkt. offen. Mit 0 entfernst du den Zuschuss.</p>
        </form>
      )}
      <div className="flex flex-wrap gap-2">
        {w.stage === 'open' &&
          w.price === w.paid &&
          !(w.id === 'kino-01' && v.selection?.mode === 'children') && (
            <button className={primary} onClick={() => send('approve', { key: w.key })}>
              Freigeben
            </button>
          )}
        {w.stage === 'approved' && (
          <button className={primary} onClick={() => send('pay', { key: w.key })}>
            Einlösen und abbuchen
          </button>
        )}
        {['proposed', 'open', 'approved'].includes(w.stage) && (
          <button className={btn} onClick={() => { if(w.group !== 'individual' || window.confirm('Persönliches Sparziel aufheben? Reservierte Punkte werden wieder frei.')) send('cancel', { key: w.key }); }}>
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
      {points && authFetch && v.report && <PointReport report={v.report} />}
      {v.me ? (
        <>
          <div className={box}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <strong className="text-2xl">{v.me.free} Punkte frei</strong>
              <button
                type="button"
                className="text-sm underline text-family-text2 py-2"
                onClick={() => setManualCoins(!coins)}
              >
                {coins ? 'Zahlenansicht' : 'Münzansicht'}
              </button>
            </div>
            {coins && <Coins amount={v.me.free} />}
            <p>
              {v.me.reserved} reserviert · {v.me.balance} insgesamt
            </p>
            <p className="text-sm">
              Du entscheidest, wie viel du gibst. Bei gemeinsamen Wünschen dürfen alle mitmachen.
            </p>
          </div>
          {goal ? <PersonalGoal goal={goal} free={v.me.free} send={send}/> : (
            <GoalProposal busy={busy} submit={data=>send('personalGoalPropose',data)}/>
          )}
          {v.cinema && <Selection v={v} send={send} />}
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
                    <Contribution
                      coins={coins}
                      key={o.id + '-' + v.rev}
                      offer={o}
                      wish={w}
                      free={v.me!.free}
                      send={send}
                    />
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
                    <RewardIcon id={o.id} size={28} /> {o.title} · {o.price}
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
          <section className={box} aria-label="Persönliche Sparziele">
            <h2 className="text-lg font-bold">Persönliche Sparziele</h2>
            <div className="grid gap-3">
              {v.accounts.map(a=>{
                const w=live.find(w=>w.group==='individual'&&w.owner===a.id);
                const progress=w?Math.min(w.price,Math.max(0,w.paid>0?w.paid:a.free)):0;
                return <div key={a.id} className="min-w-0 rounded-xl bg-family-surface2 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2"><strong>{a.name}</strong><span className="text-sm text-family-text2">{a.free} Punkte frei</span></div>
                  {w ? <>
                    <p className="flex items-center gap-2 [overflow-wrap:anywhere]"><RewardIcon id={w.icon??w.id} size={32}/><span>{w.title}</span></p>
                    {w.stage==='proposed'?<p>Wartet auf Bestätigung</p>:<>
                      <p className="text-sm">{progress} / {w.price} Punkte {w.paid>0?' · reserviert':''}</p>
                      <GoalProgress label={'Sparfortschritt '+a.name} value={progress} max={w.price}/>
                    </>}
                    <details open={focusWish===w.key || undefined}>
                      <summary className="cursor-pointer font-semibold min-h-10 py-2">{w.stage==='proposed'?'Wunsch bestätigen':'Sparziel verwalten'}</summary>
                      {decision(w)}
                    </details>
                  </>:<details>
                    <summary className="cursor-pointer font-semibold min-h-10 py-2">+ Sparziel anlegen</summary>
                    <form className="grid min-w-0 gap-2" onSubmit={e=>{
                      e.preventDefault();const f=new FormData(e.currentTarget);
                      send('personalGoalCreate',{user:a.id,detail:f.get('title'),price:Number(f.get('price')),icon:f.get('icon')});
                    }}>
                      <label className="grid min-w-0 gap-1">Wunsch<input name="title" required maxLength={90} className={input+' w-full'}/></label>
                      <label className="grid min-w-0 gap-1">Punkte<input name="price" required type="number" min={1} max={10000} className={input+' w-full'}/></label>
                      <GoalIconPicker catalog={v.catalog}/>
                      <button className={primary}>Sparziel anlegen</button>
                    </form>
                  </details>}
                </div>;
              })}
            </div>
          </section>
          <section className={box}>
            <strong>Familienkino · kostenlos</strong>
            {v.cinema ? (
              <>
                <Selection v={v} send={send} />
                {v.selection?.mode === 'children' && live.some((w) => w.id === 'kino-01') && (
                  <p className="text-sm">
                    Für eine kostenlose Familienentscheidung die Filmauswahl unten absagen. Alle Snackbeiträge
                    bleiben erhalten.
                  </p>
                )}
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
                    mode,
                    date: f.get('date'),
                    items: f.getAll('item'),
                    detail: f.get('film'),
                  });
                }}
              >
                <input aria-label="Kinodatum" type="date" name="date" className={input} required />
                <strong>Wer wählt den Film?</strong>
                {['family', 'parents', 'children', 'rotation'].map((key) => (
                  <label
                    key={key}
                    className={
                      'rounded-xl border p-3 cursor-pointer ' +
                      (mode === key ? 'bg-family-warm border-amber-400' : '')
                    }
                  >
                    <input type="radio" name="mode" checked={mode === key} onChange={() => setMode(key)} />{' '}
                    <strong>{modes[key]}</strong>
                    <span className="block text-sm">
                      {key === 'family'
                        ? 'Alle entscheiden gemeinsam · kostenlos'
                        : key === 'parents'
                          ? 'Ihr gebt den Film vor · kostenlos'
                          : key === 'children'
                            ? 'Ein oder zwei Kinder · zusammen 15 Punkte'
                            : 'Reihum · ' + v.nextTurn + ' ist dran · kostenlos'}
                    </span>
                  </label>
                ))}
                {(mode === 'parents' || mode === 'family') && (
                  <input
                    key={mode}
                    aria-label="Filmtitel"
                    name="film"
                    required={mode === 'parents'}
                    maxLength={90}
                    className={input}
                    placeholder={mode === 'parents' ? 'Euer Film' : 'Gemeinsamer Film (optional)'}
                  />
                )}
                <strong>Extras für alle</strong>
                {v.catalog
                  .filter((o) => o.group === 'kino' && o.id !== 'kino-01')
                  .map((o) => (
                    <label key={o.id}>
                      <input type="checkbox" name="item" value={o.id} /> <RewardIcon id={o.id} size={28} />{' '}
                      {o.title} · {o.price} Pkt.
                    </label>
                  ))}

                <button className={primary}>Kinoabend öffnen</button>
              </form>
            )}
          </section>

          <details className={box}>
            <summary>Gemeinsames Sparziel freigeben</summary>
            {v.catalog
              .filter((o) => o.group === 'sparziel')
              .map((o) => (
                <button
                  key={o.id}
                  className={btn}
                  disabled={live.some((w) => w.id === o.id)}
                  onClick={() => send('goal', { offer: o.id })}
                >
                  <RewardIcon id={o.id} size={28} /> {o.title} · {o.price}
                </button>
              ))}
          </details>
          <h3 className="font-bold">Offene gemeinsame Wünsche · {live.filter(w=>w.group!=='individual').length}</h3>
          {live.filter(w=>w.group!=='individual').map(decision)}
          <details>
            <summary>Abgeschlossene Wünsche und Erstattungen</summary>
            {v.wishes.filter((w) => !live.includes(w)).map(decision)}
          </details>
        </>
      )}
    </fieldset>
  );
}
