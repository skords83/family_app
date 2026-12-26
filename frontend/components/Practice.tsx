'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { TaskIcon } from './TaskPresentation';
import { Coins, coinsByAge } from './ShopPoints';
import { useDonetickRefresh } from '@/hooks/useDonetickRefresh';

type Choice = { title: string; description: string; points: number; slots: string[] };
type Goal = Omit<Choice, 'slots'> & {
  id: string;
  kind: string;
  count: number;
  until: string;
  slots: { label: string; slot: number; state: string }[];
};
type Person = {
  id: string;
  name: string;
  goal?: Goal;
  pending?: { id: string; label: string; day: string; points: number }[];
};
export type View = {
  today: string;
  choices?: Record<string, Choice>;
  people: Person[];
  grant?: string;
  ttl?: number;
};
type Props = {
  profile?: string;
  birthdate?: string | null;
  authFetch?: (url: string, options?: RequestInit) => Promise<Response>;
};
const base = (process.env.NEXT_PUBLIC_API_URL ?? '') + '/api/donetick/shop/practice/';
const plain = 'rounded-xl text-sm min-h-[44px] px-3 py-2 font-semibold bg-family-surface border border-family-border-ui';
const primary =
  'rounded-xl min-h-[46px] px-4 py-2 font-semibold bg-emerald-800 text-white disabled:opacity-50';
const date = (v: string) => v.split('-').reverse().join('.');
function Sign({ kind }: { kind: string }) {
  if (kind === 'music') return <TaskIcon title="Geige üben" size={40} />;
  return (
    <svg
      aria-hidden="true"
      className="shrink-0"
      width="40"
      height="40"
      viewBox="0 0 32 32"
      stroke="#313649"
      strokeWidth="2"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      {kind === 'pause' ? (
        <>
          <circle cx="16" cy="16" r="14" fill="#ffce69" />
          <path d="M12 10V22M20 10V22" strokeWidth="4" />
        </>
      ) : kind === 'plan' ? (
        <>
          <rect x="3" y="6" width="26" height="23" rx="4" fill="#a2cdfb" />
          <path d="M3 13H29M10 3V9M22 3V9M10 20L14 24L22 17" fill="none" />
        </>
      ) : (
        <>
          <circle cx="16" cy="16" r="14" fill="#95e5c4" />
          <path d="M8 16L14 22L24 10" fill="none" strokeWidth="3" />
        </>
      )}
    </svg>
  );
}

type Send = (action: string, data: Record<string, unknown>) => void;
function Editor({
  person,
  choices,
  send,
  today,
}: {
  person: Person;
  choices: Record<string, Choice>;
  send: Send;
  today: string;
}) {
  const [kind, pick] = useState('');
  const [agreed, agree] = useState(false);
  const g = person.goal;
  const choice = choices[kind];
  const extend = g && Date.parse(g.until) - Date.parse(today) <= 2 * 86400000;
  return (
    <article className="rounded-2xl border bg-family-surface p-4 space-y-3">
      <h3 className="font-bold text-lg">{person.name}</h3>
      {!g && (
        <label className="block">
          Gemeinsam auswählen
          <select
            className="w-full border rounded-xl bg-family-surface p-2 mt-1"
            value={kind}
            onChange={(e) => {
              pick(e.target.value);
              agree(false);
            }}
          >
            <option value="">Kein Ziel</option>
            {Object.entries(choices).map(([id, c]) => (
              <option key={id} value={id}>
                {c.title}
              </option>
            ))}
          </select>
        </label>
      )}
      {(g || choice) && (
        <div className="flex items-start gap-3 bg-family-warm rounded-xl p-3">
          <Sign kind={g?.kind ?? kind} />
          <div>
            <strong>{(g ?? choice).title}</strong>
            <p>{(g ?? choice).description}</p>
            {!g && <p className="text-sm mt-1">{choice.slots.join(' · ')}</p>}
            <p className="text-sm mt-1">
              {(g ?? choice).points ? '1 Punkt pro Versuch nach Bestätigung' : 'Persönliches Lob ohne Punkte'}
            </p>
            {g && (
              <p className="font-semibold text-sm">
                Bis {date(g.until)} · {g.count} Mal geschafft
              </p>
            )}
          </div>
        </div>
      )}
      {((!g && choice) || extend) && (
        <>
          <label className="flex gap-2 items-center">
            <input type="checkbox" checked={agreed} onChange={(e) => agree(e.target.checked)} />
            {person.name} möchte das freiwillig {g ? 'fortsetzen' : 'ausprobieren'}.
          </label>
          <button
            className={primary}
            disabled={!agreed}
            onClick={() => send(g ? 'extend' : 'start', { owner: person.id, id: g?.id, kind, agreed })}
          >
            {g ? 'Um 14 Tage verlängern' : '14 Tage starten'}
          </button>
        </>
      )}
      {g && (
        <button
          className={plain + ' ml-1'}
          onClick={() => {
            if (window.confirm('Ziel beenden? Gutgeschriebene Punkte bleiben erhalten.'))
              send('stop', { owner: person.id, id: g.id });
          }}
        >
          Ziel beenden
        </button>
      )}
    </article>
  );
}

export function Practice({ profile, birthdate, authFetch }: Props) {
  const [view, set] = useState<View>();
  const [note, tell] = useState('');
  const [busy, working] = useState(false);
  const writing = useRef(false);
  const sequence = useRef(0);
  const request = authFetch ?? fetch;
  const url = base + (authFetch ? 'parent' : 'child');
  const read = useCallback(async () => {
    const seq = ++sequence.current;
    const start = Date.now();
    try {
      const r = await request(url, { cache: 'no-store', headers: profile ? { 'X-Profile': profile } : {} });
      if (!r.ok) throw Error();
      const data: View = await r.json();
      if (seq !== sequence.current || document.hidden) return;
      if (profile) {
        data.ttl = (data.ttl ?? 0) - (Date.now() - start);
        if (!data.grant || data.ttl <= 0 || data.people.length !== 1 || data.people[0].id !== profile)
          throw Error();
      }
      set(data);
    } catch {
      if (seq === sequence.current) {
        set(undefined);
        tell('Bitte neu laden.');
      }
    }
  }, [profile, url, request]);
  useEffect(() => {
    function clear() {
      sequence.current++;
      set(undefined);
      tell('');
    }
    function visible() {
      if (document.hidden) clear();
      else void read();
    }
    void read();
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('pagehide', clear);
    return () => {
      sequence.current++;
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('pagehide', clear);
    };
  }, [read]);
  useEffect(() => {
    if (!view?.grant) return;
    const timer = setTimeout(() => {
      sequence.current++;
      set(undefined);
    }, view.ttl);
    return () => clearTimeout(timer);
  }, [view]);
  useDonetickRefresh(
    !!view,
    () => {
      if (!writing.current) void read();
    },
    10000,
  );
  async function send(action: string, data: Record<string, unknown>) {
    if (!view || writing.current) return;
    writing.current = true;
    working(true);
    tell('');
    const seq = ++sequence.current;
    try {
      const r = await request(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Family-Action': '1',
          ...(profile ? { 'X-Profile': profile } : {}),
        },
        body: JSON.stringify({ ...data, action, today: view.today, grant: view.grant }),
      });
      if (seq !== sequence.current) return;
      if (!r.ok) throw Error();
      if (action === 'confirm') window.dispatchEvent(new Event('family:donetick'));
      if (authFetch) tell(action === 'confirm' ? 'Ein Punkt gutgeschrieben.' : 'Gespeichert.');
    } catch {
      if (seq === sequence.current) tell('Bitte den Stand prüfen.');
    } finally {
      if (seq === sequence.current) await read();
      writing.current = false;
      working(false);
    }
  }
  if (!view)
    return authFetch ? (
      <button className={plain} onClick={() => void read()}>
        {note || 'Lade Ziele …'}
      </button>
    ) : null;
  if (authFetch && view.choices) {
    const pending = view.people.flatMap((p) => (p.pending ?? []).map((s) => ({ ...s, person: p })));
    return (
      <fieldset disabled={busy} className="min-w-0 space-y-3">
        <h2 className="text-xl font-bold">Persönliche Ziele</h2>
        <p className="text-sm">
          Ein freiwilliges Ziel je Kind für 14 Tage. An den letzten drei Tagen könnt ihr gemeinsam verlängern.
          Auslassen ist jederzeit in Ordnung.
        </p>
        <p role="status" className="font-semibold empty:hidden">
          {note}
        </p>
        {pending.length > 0 && (
          <section className="rounded-2xl bg-family-warm p-4 space-y-3">
            <strong>Bitte bestätigen · {pending.length}</strong>
            {pending.map((s) => (
              <div key={s.id} className="border-t pt-2 space-y-2">
                <p>
                  <b>{s.person.name}</b> · {s.label} · {date(s.day)}
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    className={primary}
                    onClick={() => send('confirm', { owner: s.person.id, id: s.id })}
                  >
                    ✓ 1 Punkt bestätigen
                  </button>
                  <button className={plain} onClick={() => send('dismiss', { owner: s.person.id, id: s.id })}>
                    Eintrag zurücknehmen
                  </button>
                </div>
              </div>
            ))}
          </section>
        )}
        {view.people.map((p) => (
          <Editor
            key={p.id + (p.goal?.id ?? '') + (p.goal?.until ?? '')}
            person={p}
            choices={view.choices!}
            today={view.today}
            send={send}
          />
        ))}
      </fieldset>
    );
  }
  const g = view.people[0]?.goal;
  if (!g || !profile) return null;
  const coins = coinsByAge(birthdate);
  return (
    <details className="rounded-2xl border border-amber-200 bg-family-warm p-4">
      <summary className="font-bold cursor-pointer">Das übe ich gerade</summary>
      <fieldset disabled={busy} className="min-w-0 space-y-3 mt-3">
        <div className="flex gap-3 items-center">
          <Sign kind={g.kind} />
          <div>
            <strong>{g.title}</strong>
            <p>{g.description}</p>
          </div>
        </div>
        {g.slots.length === 0 && <p>Heute hast du frei.</p>}
        {g.slots.map((s) => (
          <div
            key={s.slot}
            className="flex flex-wrap justify-between items-center gap-2 rounded-xl bg-family-surface p-3"
          >
            <strong>
              {g.kind === 'pause' && (s.slot === 0 ? '☀️ ' : '🌙 ')}
              {s.label}
            </strong>
            {s.state === 'open' ? (
              <button className={primary} onClick={() => send('try', { id: g.id, slot: s.slot })}>
                ✓ Ausprobiert
              </button>
            ) : s.state === 'used' ? (
              <span>Heute schon genutzt</span>
            ) : s.state === 'pending' ? (
              <span>⏳ Wartet auf Eltern</span>
            ) : (
              <span className="flex items-center gap-2 font-semibold text-family-success">
                ✓ Gut gemacht! {g.points > 0 && (coins ? <Coins amount={1} /> : '+1 Punkt')}
              </span>
            )}
          </div>
        ))}
        <p className="text-sm">
          {g.count ? g.count + ' Mal ausprobiert · ' : ''}Bis {date(g.until)}
        </p>
        {coins && g.count > 0 && (
          <div aria-hidden="true" className="flex flex-wrap gap-1">
            {Array.from({ length: Math.min(g.count, 28) }, (_, i) => (
              <span key={i} className="rounded-full bg-emerald-700 text-white w-6 h-6 text-center">
                ✓
              </span>
            ))}
          </div>
        )}
        <p role="status">{note}</p>
        <button
          className="text-sm underline"
          onClick={() => {
            if (window.confirm('Möchtest du mit diesem Ziel aufhören? Deine Punkte bleiben.'))
              send('stop', { id: g.id });
          }}
        >
          Ich möchte aufhören
        </button>
      </fieldset>
    </details>
  );
}
