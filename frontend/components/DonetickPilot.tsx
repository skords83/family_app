'use client';
import { useDonetickRefresh } from '@/hooks/useDonetickRefresh';
import { useState, useEffect, useRef, useCallback } from 'react';
type Row = {
  id: number;
  title: string;
  owner: string;
  pending: boolean;
  available: boolean;
  blocked: boolean;
  version: number;
  date: string;
  due: string;
};
type Report = { tasks: Row[]; paired: boolean; grant?: string; ttl?: number };
type Props = {
  scanRevision?: number;
  profile?: string;
  authFetch?: (url: string, init?: RequestInit) => Promise<Response>;
};
const base = (process.env.NEXT_PUBLIC_API_URL ?? '') + '/api/donetick/pilot/';
const headers = { 'Content-Type': 'application/json', 'X-Family-Action': '1' };
const button = 'border rounded-xl px-3 py-2 font-semibold disabled:opacity-50';
// Remove only old Donetick entries written by the previous PWA worker.
async function clearLegacyEntries() {
  if (!('caches' in window) || !(await caches.has('api-cache'))) return;
  const cache = await caches.open('api-cache');
  await Promise.all(
    (await cache.keys())
      .filter((key) => {
        const url = new URL(key.url);
        return url.origin === location.origin && url.pathname.startsWith('/api/donetick/');
      })
      .map((key) => cache.delete(key)),
  );
}

export function DonetickPilot({ profile, authFetch, scanRevision = 0 }: Props) {
  const [report, setReport] = useState<Report>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const current = useRef<string | undefined>(undefined);
  const active = useRef(false);
  const [retryRead, setRetryRead] = useState(false);
  const background = useRef<AbortController | undefined>(undefined);
  const execute = useCallback(
    async (action?: string, row?: Row, signal?: AbortSignal, silent = false) => {
      const request = authFetch ?? fetch;
      const url = base + (authFetch ? 'parent' : 'child');
      const options = { ...headers, ...(profile ? { 'X-Profile': profile } : {}) };
      if (!silent) {
        background.current?.abort();
        setBusy(true);
        setMessage('');
      }
      try {
        let stale = false;
        if (action) {
          const response = await request(row ? url : base + action, {
            method: 'POST',
            headers: options,
            body: JSON.stringify({ action, id: row?.id, version: row?.version, grant: current.current }),
          });
          if (!response.ok) {
            const info = await response.json().catch(() => ({}));
            stale = !!profile && response.status === 400 && info.code === 'STALE_GRANT';
            if (!stale)
              throw new Error(
                info.error ||
                  (response.status === 401
                    ? 'Anmeldung abgelaufen. Bitte erneut anmelden.'
                    : 'Aktion fehlgeschlagen (HTTP ' + response.status + '). Bitte den Verlauf prüfen.'),
              );
          }
          if (active.current && !stale)
            setMessage(row ? 'In Donetick gespeichert.' : 'Gerätestatus aktualisiert.');
        }
        // A previous worker may still control this tab until it is reloaded.
        // On a stale grant read fresh state only. Never replay a write.
        const readUrl = url + '?read=' + crypto.randomUUID();
        const response = await request(readUrl, { cache: 'no-store', headers: options, signal });
        if (!active.current || signal?.aborted) return;
        setRetryRead(false);
        if (response.status === 204 || response.status === 404) {
          setReport(undefined);
          setMessage('');
          return;
        }
        if (!authFetch && response.status === 403) {
          const info = await response.json().catch(() => ({}));
          if (!active.current || signal?.aborted) return;
          current.current = undefined;
          setReport(undefined);
          setMessage(info.error || 'Bitte die Figur erneut auflegen.');
          return;
        }
        if (!response.ok) throw new Error('Donetick nicht erreichbar oder Zugriff fehlt.');
        const next: Report = await response.json();
        if (!active.current || signal?.aborted) return;
        current.current = next.grant;
        if (stale) setMessage('NFC-Freigabe aktualisiert. Bitte erneut auf Erledigt tippen.');
        if (silent)
          setMessage((previous) => (previous.startsWith('Aktualisierung fehlgeschlagen') ? '' : previous));
        setReport(next);
      } catch (e) {
        if (active.current && !signal?.aborted) {
          setReport(undefined);
          if (silent && authFetch) {
            setRetryRead(true);
            setMessage('Aktualisierung fehlgeschlagen. Neuer Versuch folgt.');
            return;
          }
          setMessage(
            e instanceof Error && !(e instanceof TypeError)
              ? e.message
              : 'Status unklar. Bitte Verlauf prüfen.',
          );
        }
      } finally {
        if (active.current && !signal?.aborted) setBusy(false);
      }
    },
    [profile, authFetch],
  );
  useEffect(() => {
    active.current = true;
    void clearLegacyEntries().catch(() => {});
    const controller = new AbortController();
    void execute(undefined, undefined, controller.signal);
    const lock = () => {
      if (!current.current) return;
      void fetch(base + 'lock', {
        method: 'POST',
        headers,
        body: JSON.stringify({ grant: current.current }),
        keepalive: true,
      }).catch(() => {});
      current.current = undefined;
    };
    window.addEventListener('pagehide', lock);
    return () => {
      background.current?.abort();
      active.current = false;
      controller.abort();
      window.removeEventListener('pagehide', lock);
      lock();
    };
  }, [execute]);
  const lastScan = useRef(scanRevision);
  useEffect(() => {
    if (!profile || lastScan.current === scanRevision || busy) return;
    lastScan.current = scanRevision;
    setReport(undefined);
    void execute();
  }, [scanRevision, profile, busy, execute]);
  useEffect(() => {
    if (!report?.grant) return;
    const timer = setTimeout(
      () => {
        background.current?.abort();
        current.current = undefined;
        setReport(undefined);
        setMessage('NFC-Freigabe abgelaufen. Bitte die Figur erneut auflegen.');
      },
      Math.max(0, report.ttl ?? 0),
    );
    return () => clearTimeout(timer);
  }, [report]);
  useDonetickRefresh(
    !!report || retryRead,
    () => {
      if (busy || background.current) return;
      const controller = new AbortController();
      background.current = controller;
      void execute(undefined, undefined, controller.signal, true).finally(() => {
        if (background.current === controller) background.current = undefined;
      });
    },
    profile ? 8000 : 30000,
  );
  if (!report && !message) return null;
  return (
    <section className="rounded-2xl bg-white border p-4 space-y-3">
      <div className="flex flex-wrap gap-2 items-center justify-between">
        <strong>Donetick · Testaufgaben</strong>
        <button type="button" className={button} disabled={busy} onClick={() => execute()}>
          Neu laden
        </button>
      </div>
      <p className="text-sm">
        Änderungen werden in Donetick gespeichert. Das Guthaben der Familien-App bleibt gleich.
      </p>
      {authFetch && report && (
        <button
          type="button"
          className={button}
          disabled={busy}
          onClick={() => execute(report.paired ? 'unpair' : 'pair')}
        >
          {report.paired ? 'Kopplung lösen' : 'Dieses Gerät als Wandbildschirm koppeln'}
        </button>
      )}
      {report?.tasks.map((row) => (
        <div key={row.id} className="border-t pt-2 flex flex-wrap items-center justify-between gap-2">
          <div>
            <strong>{row.title}</strong>
            {authFetch && <> · {row.owner}</>}
            <p className="text-sm">
              {row.blocked
                ? 'Übermittlung prüfen'
                : row.pending
                  ? 'Wartet auf Bestätigung'
                  : row.date && row.date.split('-').reverse().join('.') + ' · ' + row.due + ' Uhr'}
            </p>
          </div>
          {row.available &&
            (authFetch ? (
              <div className="flex gap-2">
                <button
                  type="button"
                  className={button}
                  disabled={busy}
                  onClick={() => execute('reject', row)}
                >
                  Zurückgeben
                </button>
                <button
                  type="button"
                  className={button}
                  disabled={busy}
                  onClick={() => execute('approve', row)}
                >
                  Bestätigen
                </button>
              </div>
            ) : (
              <button type="button" className={button} disabled={busy} onClick={() => execute('do', row)}>
                Erledigt
              </button>
            ))}
        </div>
      ))}
      {report && !report.tasks.length && <p>Keine passenden Testaufgaben.</p>}
      <p role="status">{busy ? 'Lade …' : message}</p>
    </section>
  );
}
