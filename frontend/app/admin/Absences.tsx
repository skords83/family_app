'use client';
import { useState, useCallback, useEffect } from 'react';
const url = (process.env.NEXT_PUBLIC_API_URL ?? '') + '/api/donetick/pilot/absences';
export const labels = {
  sick: 'Krank',
  grandparents: 'Bei Oma und Opa',
  away: 'Verreist',
  school: 'Individuell schulfrei',
};
type Mode = keyof typeof labels;
const note = {
  sick: 'Zähneputzen, Zahnspange und Windel bleiben. Die übrigen Pflichtaufgaben pausieren.',
  grandparents: 'Alle Pflichtaufgaben pausieren.',
  away: 'Alle Pflichtaufgaben pausieren.',
  school: 'Nur die Schulaufgaben und die Brotdose pausieren. Für den Schulranzen zählt der nächste Tag.',
};
export type Data = {
  today: string;
  children: { id: string; name: string }[];
  periods: { period: string; child: string; mode: Mode; start: string; end: string }[];
};
const date = (v: string) => v.split('-').reverse().join('.');
const field = 'mt-1 block w-full min-w-0 rounded-xl border bg-[var(--family-surface)] p-2 text-base';
export default function Absences({
  authFetch,
}: {
  authFetch: (url: string, init?: RequestInit) => Promise<Response>;
}) {
  const [data, set] = useState<Data>();
  const [busy, wait] = useState(true);
  const [message, tell] = useState('');
  const [mode, choose] = useState<Mode>('sick');
  const [child, select] = useState('');
  const [from, start] = useState('');
  const [to, end] = useState('');
  const load = useCallback(
    async (
      body?: { period: string } | { child: string; mode: Mode; start: string; end: string },
      signal?: AbortSignal,
    ) => {
      wait(true);
      tell('');
      try {
        const r = await authFetch(url, {
          signal,
          cache: 'no-store',
          ...(body
            ? {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Family-Action': '1' },
                body: JSON.stringify(body),
              }
            : {}),
        });
        if (r.status === 409) {
          tell('Zeitraum überschneidet sich oder wurde schon geändert. Bitte Auswahl prüfen.');
          return;
        }
        if (!r.ok) throw Error();
        const next: Data = await r.json();
        if (signal?.aborted) return;
        set(next);
        start(next.today);
        end(next.today);
        if (body) tell('period' in body ? 'Ausnahme aufgehoben.' : 'Ausnahme gespeichert.');
      } catch {
        if (!signal?.aborted) tell('Änderung nicht bestätigt. Bitte neu laden.');
      } finally {
        if (!signal?.aborted) wait(false);
      }
    },
    [authFetch],
  );
  useEffect(() => {
    const c = new AbortController();
    void load(undefined, c.signal);
    return () => c.abort();
  }, [load]);
  return (
    <section id="absence-panel" className="mt-4 border-t pt-4 text-sm">
      <h2 className="text-lg font-semibold">Krankheit &amp; Abwesenheit</h2>
      <p className="my-2">
        Ohne Ausnahme gilt der normale Aufgabenplan. Nach dem letzten Tag endet die Ausnahme automatisch.
      </p>
      {data && (
        <>
          <ul className="divide-y">
            {data.periods.map((p) => (
              <li key={p.period} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <div>
                  <strong>
                    {data.children.find((c) => c.id === p.child)?.name} · {labels[p.mode]}
                  </strong>
                  <p>
                    {p.start > data.today ? 'Geplant' : 'Aktiv'} · {date(p.start)}
                    {p.end !== p.start && ' – ' + date(p.end)}
                  </p>
                </div>
                <button
                  type="button"
                  className="rounded-xl border p-2 font-semibold"
                  disabled={busy}
                  onClick={() => load({ period: p.period })}
                >
                  {p.start > data.today ? 'Planung löschen' : 'Jetzt beenden'}
                </button>
              </li>
            ))}
          </ul>
          <fieldset disabled={busy} className="min-w-0">
            <div className="grid gap-3 sm:grid-cols-2 my-3">
              <label className="min-w-0">
                Kind
                <select className={field} value={child} onChange={(e) => select(e.target.value)}>
                  <option value="">Kind wählen</option>
                  {data.children.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="min-w-0">
                Ausnahme
                <select className={field} value={mode} onChange={(e) => choose(e.target.value as Mode)}>
                  {Object.entries(labels).map(([v, name]) => (
                    <option key={v} value={v}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="min-w-0">
                Von
                <input
                  className={field}
                  type="date"
                  min={data.today}
                  value={from}
                  onChange={(e) => {
                    const v = e.target.value;
                    start(v);
                    if (v > to || to === from) end(v);
                  }}
                />
              </label>
              <label className="min-w-0">
                Bis einschließlich
                <input
                  className={field}
                  type="date"
                  min={from}
                  value={to}
                  onChange={(e) => end(e.target.value)}
                />
              </label>
            </div>
            <p className="mb-3 rounded-xl bg-teal-50 p-3 text-teal-950">
              {note[mode]}{' '}
              {mode !== 'school' &&
                'Den Geschirrspüler übernimmt das nächste verfügbare Kind. Bei aktivem Tageswechsel werden pausierte Termine nach Tagesende ohne Punkte übersprungen.'}
            </p>
            <button
              type="button"
              disabled={!child || !from || from < data.today || !to || to < from}
              className="rounded-xl bg-teal-800 text-white px-4 py-3 font-semibold disabled:opacity-50"
              onClick={() => load({ child, mode, start: from, end: to })}
            >
              Ausnahme speichern
            </button>
          </fieldset>
        </>
      )}
      <div className="flex flex-wrap gap-3 items-center mt-2">
        <p role="status">{busy ? 'Lade …' : message}</p>
        <button disabled={busy} className="underline py-2" type="button" onClick={() => load()}>
          Neu laden
        </button>
      </div>
    </section>
  );
}
