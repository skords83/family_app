'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { boardBase } from '@/hooks/useDonetickBoard';
import { useDonetickRefresh } from '@/hooks/useDonetickRefresh';
import { BuildInfo } from '@/components/BuildInfo';

type Data = {
  at: string;
  free: boolean;
  tomorrowFree: boolean;
  services: { name: string; status: string; info: string; at?: string }[];
};
const time = (at: string) =>
  new Date(at).toLocaleString('de-DE', { timeZone: 'Europe/Berlin', dateStyle: 'short', timeStyle: 'short' });
export default function SystemStatus({
  authFetch,
}: {
  authFetch: (url: string, init?: RequestInit) => Promise<Response>;
}) {
  const [data, set] = useState<Data>();
  const [error, warn] = useState(false);
  const [busy, wait] = useState(false);
  const request = useRef<AbortController | undefined>(undefined);
  const load = useCallback(async () => {
    if (request.current) return;
    const controller = (request.current = new AbortController());
    wait(true);
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const r = await authFetch(boardBase + 'system', { cache: 'no-store', signal: controller.signal });
      if (!r.ok) {
        if (r.status === 401 || r.status === 403) set(undefined);
        throw Error();
      }
      const next = await r.json();
      if (!Array.isArray(next.services) || !next.at) throw Error();
      if (request.current === controller) {
        set(next);
        warn(false);
      }
    } catch {
      if (request.current === controller) warn(true);
    } finally {
      clearTimeout(timeout);
      if (request.current === controller) {
        request.current = undefined;
        wait(false);
      }
    }
  }, [authFetch]);
  useEffect(() => {
    void load();
    return () => {
      request.current?.abort();
      request.current = undefined;
    };
  }, [load]);
  useDonetickRefresh(true, load, 60000);
  return (
    <section className="space-y-3">
      <div className="bg-family-surface rounded-2xl p-4 border border-family-border">
        <div className="flex flex-wrap gap-3 justify-between items-center">
          <h2 className="text-xl font-bold">Systemübersicht</h2>
          <button
            onClick={load}
            disabled={busy}
            className="rounded-xl px-4 py-3 bg-teal-800 text-white font-semibold"
          >
            {busy ? 'Lädt …' : 'Aktualisieren'}
          </button>
        </div>
        <BuildInfo />
        {error && (
          <p role="alert" className="text-family-danger font-semibold">
            Status nicht erreichbar. Angezeigte Daten können veraltet sein. Neuer Versuch folgt.
          </p>
        )}
        {data && <p className="mt-2">Stand {time(data.at)} Uhr · Berlin</p>}
        <p className="text-sm text-family-text2">
          Die Ansicht zeigt die letzten Abrufe. Aktualisieren löst keine Buchungen oder externen Abfragen aus.
        </p>
        {data && (
          <p className="mt-2">
            Schulfrei laut Kalender · heute {data.free ? 'ja' : 'nein'} · morgen{' '}
            {data.tomorrowFree ? 'ja' : 'nein'}
          </p>
        )}
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        {data?.services.map((s) => {
          const good = ['Aktuell', 'Hier gekoppelt'].includes(s.status);
          const neutral = ['Inaktiv', 'Kein Stand', 'Kopplung hinterlegt'].includes(s.status);
          return (
            <article key={s.name} className="bg-family-surface rounded-2xl p-4 border border-family-border">
              <div className="flex flex-wrap gap-2 justify-between items-center">
                <h3 className="font-bold">{s.name}</h3>
                <span
                  className={
                    'text-sm rounded-full font-semibold px-3 py-1 ' +
                    (error || neutral
                      ? 'bg-family-surface2 text-family-text2'
                      : good
                        ? 'bg-family-good text-family-success'
                        : 'bg-family-warm text-family-warning')
                  }
                >
                  {error ? 'Letzter Stand' : s.status}
                </span>
              </div>
              <p className="mt-2 text-sm text-family-text2">{s.info}</p>
              {s.at && <p className="text-sm mt-1">{time(s.at)} Uhr</p>}
            </article>
          );
        })}
      </div>
    </section>
  );
}
