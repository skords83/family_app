'use client';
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
type Props = { profile?: string; authFetch?: (url: string, init?: RequestInit) => Promise<Response> };
const base = (process.env.NEXT_PUBLIC_API_URL ?? '') + '/api/donetick/pilot/';
const headers = { 'Content-Type': 'application/json', 'X-Family-Action': '1' };
const button = 'border rounded-xl px-3 py-2 font-semibold disabled:opacity-50';
export function DonetickPilot({ profile, authFetch }: Props) {
  const [report, setReport] = useState<Report>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const current = useRef<string | undefined>(undefined);
  const active = useRef(false);
  const execute = useCallback(
    async (action?: string, row?: Row, signal?: AbortSignal) => {
      const request = authFetch ?? fetch;
      const url = base + (authFetch ? 'parent' : 'child');
      const options = { ...headers, ...(profile ? { 'X-Profile': profile } : {}) };
      setBusy(true);
      setMessage('');
      try {
        if (action) {
          const response = await request(row ? url : base + action, {
            method: 'POST',
            headers: options,
            body: JSON.stringify({ action, id: row?.id, version: row?.version, grant: current.current }),
          });
          if (!response.ok) {
            const info = await response.json().catch(() => ({}));
            throw new Error(info.error || 'Nicht möglich. Bitte Anmeldung und Freigabe prüfen.');
          }
          if (active.current) setMessage(row ? 'In Donetick gespeichert.' : 'Gerätestatus aktualisiert.');
        }
        const response = await request(url, { cache: 'no-store', headers: options, signal });
        if (!active.current || signal?.aborted) return;
        if (response.status === 204 || response.status === 404 || (!authFetch && response.status === 403)) {
          setReport(undefined);
          setMessage('');
          return;
        }
        if (!response.ok) throw new Error('Donetick nicht erreichbar oder Zugriff fehlt.');
        const next: Report = await response.json();
        if (!active.current || signal?.aborted) return;
        current.current = next.grant;
        setReport(next);
      } catch (e) {
        if (active.current && !signal?.aborted) {
          setReport(undefined);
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
      active.current = false;
      controller.abort();
      window.removeEventListener('pagehide', lock);
      lock();
    };
  }, [execute]);
  useEffect(() => {
    if (!report?.grant) return;
    const timer = setTimeout(
      () => {
        setReport(undefined);
        setMessage('');
      },
      Math.max(0, report.ttl ?? 0),
    );
    return () => clearTimeout(timer);
  }, [report]);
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
