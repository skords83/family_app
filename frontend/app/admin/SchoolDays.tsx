'use client';
import { useState, useEffect, useCallback } from 'react';
const url = (process.env.NEXT_PUBLIC_API_URL ?? '') + '/api/donetick/pilot/school-days';
type Data = {
  today: string;
  free: boolean;
  tomorrowFree: boolean;
  family?: string;
  entries: { title: string; start: string; end: string; kind: string }[];
  sources: { key: string; updated?: string; failed: boolean }[];
  children: { id: string; name: string }[];
  exceptions: string[];
};
const date = (v: string) => v.split('-').reverse().join('.');
function label(key: string) {
  if (key === 'Family') return 'Familie';
  return (key.startsWith('School') ? 'Ferien ' : 'Feiertage ') + key.slice(-4);
}
export default function SchoolDays({
  authFetch,
}: {
  authFetch: (url: string, init?: RequestInit) => Promise<Response>;
}) {
  const [data, set] = useState<Data>();
  const [busy, wait] = useState(true);
  const [error, fail] = useState(false);
  const load = useCallback(
    async (body?: object, signal?: AbortSignal) => {
      wait(true);
      fail(false);
      try {
        const r = await authFetch(url, {
          signal,
          cache: 'no-store',
          ...(body
            ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
            : {}),
        });
        if (!r.ok) throw Error();
        const next = await r.json();
        if (!signal?.aborted) set(next);
      } catch {
        if (!signal?.aborted) fail(true);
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
    <section className="mt-4 border-t pt-4 text-sm">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <h2 className="text-lg font-semibold">Ferien &amp; Schulfrei</h2>
        <button
          type="button"
          className="py-2 font-semibold underline"
          disabled={busy}
          onClick={() => load({ refresh: true })}
        >
          {busy ? 'Lade …' : 'Jetzt abgleichen'}
        </button>
      </div>
      {error && <p role="alert">Abgleich fehlgeschlagen. Bitte erneut versuchen.</p>}
      {data && (
        <>
          <div className="my-3 flex flex-wrap gap-2 font-semibold">
            {['Heute', 'Morgen'].map((day, i) => (
              <span key={day} className="rounded-lg px-3 py-2 bg-family-good text-family-success">
                {day} · {(i ? data.tomorrowFree : data.free) ? 'schulfrei' : 'Schultag'}
              </span>
            ))}
          </div>
          <p>
            Hamburger Schulferien, Feiertage, Wochenenden und Termine mit dem Titel „Schulfrei“ im Kalender
            „Familie“ zählen als freie Tage.
          </p>
          {data.sources
            .filter((s) => s.failed || !s.updated)
            .map((s) => (
              <p key={s.key} className="my-2 font-semibold" role="status">
                {label(s.key)} ·{' '}
                {s.updated ? 'Letzter gespeicherter Stand wird verwendet.' : 'Noch keine Daten verfügbar.'}
              </p>
            ))}
          {data.family === '' && <p>„Familie“ ist ausgeblendet. Zusätzliche freie Tage sind deaktiviert.</p>}
          <details className="my-3">
            <summary className="cursor-pointer font-semibold py-2">Freie Tage und Datenquellen</summary>
            <ul className="max-h-64 overflow-auto divide-y">
              {data.entries.map((e) => (
                <li
                  key={e.kind + e.start + e.end + e.title}
                  className="py-2 flex justify-between flex-wrap gap-1"
                >
                  <span>
                    {e.title}
                    {e.kind === 'Family' ? ' · Familie' : ''}
                  </span>
                  <span>
                    {date(e.start)}
                    {e.start !== e.end ? ' – ' + date(e.end) : ''}
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-3">Letzter erfolgreicher Abruf · Berlin</p>
            {data.sources.map((s) => (
              <div key={s.key}>
                {label(s.key)} ·{' '}
                {s.updated ? new Date(s.updated).toLocaleString('de-DE', { timeZone: 'Europe/Berlin' }) : '–'}
              </div>
            ))}
            <a className="underline" href="https://www.openholidaysapi.org/" target="_blank" rel="noreferrer">
              Ferien und Feiertage von OpenHolidays API
            </a>
          </details>
          <p>
            Hausaufgaben und Brotdose pausieren an freien Tagen. Für den Schulranzen zählt der nächste Tag.
            Der Donetick-Tageswechsel schaltet freigegebene Aufgaben nach Tagesende weiter.
          </p>
          <fieldset disabled={busy} className="mt-4">
            <legend className="font-semibold">Brotdose auch an schulfreien Tagen anzeigen</legend>
            <div className="flex flex-wrap gap-x-5">
              {data.children.map((c) => {
                const checked = data.exceptions.includes(c.id);
                return (
                  <label key={c.id} className="flex items-center gap-2 py-2 cursor-pointer">
                    <input
                      type="checkbox"
                      className="w-6 h-6 accent-[var(--family-accent)]"
                      checked={checked}
                      onChange={() =>
                        load({
                          exceptions: checked
                            ? data.exceptions.filter((id) => id !== c.id)
                            : [...data.exceptions, c.id],
                        })
                      }
                    />
                    {c.name}
                  </label>
                );
              })}
            </div>
          </fieldset>
        </>
      )}
    </section>
  );
}
