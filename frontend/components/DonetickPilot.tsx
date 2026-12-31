'use client';
import { TaskFeedback } from './TaskFeedback';
import { ChildTaskBoard } from './ChildTaskBoard';
import { chronological, TaskIcon } from '@/components/TaskPresentation';
import type { BoardTask } from '@/hooks/useDonetickBoard';
import { useDonetickRefresh } from '@/hooks/useDonetickRefresh';
import { useBerlinClock } from '@/hooks/useBerlinClock';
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
  start?: string | null;
  approval?: boolean;
};
export type Report = { today?: string; tasks: Row[]; paired: boolean; grant?: string; ttl?: number };
type Props = {
  daily?: boolean;
  birthdate?: string | null;
  rows?: BoardTask[];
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

export function DonetickPilot({
  daily = false,
  birthdate,
  rows = [],
  profile,
  authFetch,
  scanRevision = 0,
}: Props) {
  const [receipt, setReceipt] = useState<Pick<Row, 'title' | 'approval'>>();
  const [report, setReport] = useState<Report>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const current = useRef<string | undefined>(undefined);
  const active = useRef(false);
  const requestSequence = useRef(0);
  const writing = useRef(false);
  const foregroundRead = useRef<AbortController | null>(null);
  const foregroundBusy = useRef(false);
  const [retryRead, setRetryRead] = useState(false);
  const background = useRef<AbortController | undefined>(undefined);
  const execute = useCallback(
    async (action?: string, row?: Row, signal?: AbortSignal, silent = false) => {
      if (writing.current || (silent && foregroundBusy.current)) return;
      if (action) writing.current = true;
      const sequence = ++requestSequence.current;
      const isCurrent = () => active.current && !signal?.aborted && requestSequence.current === sequence;
      const request = authFetch ?? fetch;
      const url = base + (daily ? 'daily-' : '') + (authFetch ? 'parent' : 'child');
      const options = { ...headers, ...(profile ? { 'X-Profile': profile } : {}) };
      if (!silent) {
        background.current?.abort();
        foregroundRead.current?.abort();
        foregroundBusy.current = true;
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
          if (daily && !stale) window.dispatchEvent(new Event('family:donetick'));
          if (isCurrent() && !stale && daily && action === 'do' && row) {
            setReceipt({ title: row.title, approval: row.approval });
          } else if (isCurrent() && !stale)
            setMessage(
              daily && row
                ? action === 'reject'
                  ? 'Zurückgegeben.'
                  : 'Bestätigt.'
                : 'In Donetick gespeichert.',
            );
        }
        // A previous worker may still control this tab until it is reloaded.
        // On a stale grant read fresh state only. Never replay a write.
        const readUrl = url + '?read=' + Date.now() + '-' + sequence;
        // Bound read time and ignore superseded reads, even if a transport ignores abort.
        const controller = new AbortController();
        if (!silent) foregroundRead.current = controller;
        const abort = () => controller.abort();
        if (signal?.aborted) abort();
        else signal?.addEventListener('abort', abort, { once: true });
        const timeout = setTimeout(abort, 12_000);
        let response: Response;
        try {
          response = await request(readUrl, { cache: 'no-store', headers: options, signal: controller.signal });
        } finally {
          clearTimeout(timeout);
          signal?.removeEventListener('abort', abort);
          if (foregroundRead.current === controller) foregroundRead.current = null;
        }
        if (!isCurrent()) return;
        setRetryRead(false);
        if (response.status === 204 || response.status === 404) {
          setReport(undefined);
          current.current = undefined;
          setMessage(daily ? 'Aufgabenfreigabe nicht verfügbar. Bitte die Eltern fragen.' : '');
          return;
        }
        if (!authFetch && response.status === 403) {
          const info = await response.json().catch(() => ({}));
          if (!isCurrent()) return;
          current.current = undefined;
          setReport(undefined);
          setMessage(info.error || 'Bitte die Figur erneut auflegen.');
          return;
        }
        if (response.status === 401) {
          current.current = undefined;
          setReport(undefined);
          setMessage('Anmeldung abgelaufen. Bitte erneut anmelden.');
          return;
        }
        if (!response.ok) {
          const info = await response.json().catch(() => ({}));
          if (!isCurrent()) return;
          if (response.status === 409) {
            current.current = undefined;
            setReport(undefined);
            setMessage(info.error || 'Aufgabenfreigabe nicht verfügbar. Bitte die Eltern fragen.');
            return;
          }
          throw new Error(info.error || 'Donetick nicht erreichbar oder Zugriff fehlt.');
        }
        const next: Report = await response.json();
        if (!isCurrent()) return;
        if (profile && !authFetch && (!next.grant || typeof next.ttl !== 'number' || next.ttl <= 0)) {
          current.current = undefined;
          setReport(undefined);
          setMessage('NFC-Freigabe fehlt oder ist abgelaufen. Bitte die Figur erneut auflegen.');
          return;
        }
        current.current = next.grant;
        if (stale) setMessage('NFC-Freigabe aktualisiert. Bitte erneut auf Erledigt tippen.');
        if (silent)
          setMessage((previous) => (previous.startsWith('Aktualisierung fehlgeschlagen') ||
            previous.startsWith('Ich kann deine Aufgaben') ? '' : previous));
        setReport(next);
      } catch (e) {
        if (isCurrent()) {
          current.current = undefined;
          setReport(undefined);
          // Only retry GETs. A lost POST response can mean the task was already accepted.
          if (!action && (daily || (silent && authFetch))) {
            setRetryRead(true);
            setMessage(authFetch ? 'Aktualisierung fehlgeschlagen. Neuer Versuch folgt.' : 'Ich kann deine Aufgaben gerade nicht laden. Ich versuche es gleich noch einmal.');
            return;
          }
          setRetryRead(false);
          setMessage(
            action && profile && e instanceof TypeError
              ? 'Bitte frag deine Eltern, ob die Aufgabe schon erledigt ist.'
              : e instanceof Error && !(e instanceof TypeError)
              ? e.message
              : 'Status unklar. Bitte Verlauf prüfen.',
          );
        }
      } finally {
        if (action) writing.current = false;
        if (isCurrent() && !silent) {
          foregroundBusy.current = false;
          setBusy(false);
        }
      }
    },
    [profile, authFetch, daily],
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
      foregroundRead.current?.abort();
      foregroundBusy.current = false;
      active.current = false;
      requestSequence.current++;
      controller.abort();
      window.removeEventListener('pagehide', lock);
      lock();
    };
  }, [execute]);
  const lastScan = useRef(scanRevision);
  useEffect(() => {
    if (!profile || lastScan.current === scanRevision || writing.current) return;
    lastScan.current = scanRevision;
    current.current = undefined;
    setReport(undefined);
    void execute();
  }, [scanRevision, profile, busy, execute]);
  useEffect(() => {
    if (!report?.grant) return;
    const timer = setTimeout(
      () => {
        if (current.current !== report.grant) return;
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
  const clock = useBerlinClock();
  if (daily) {
    const list =
      report?.tasks ??
      rows
        .filter((t) => !t.completed_at)
        .map((t): Row => ({
          id: Number(t.id.slice(3)),
          title: t.title,
          start: t.available_from,
          due: t.due_time ?? '',
          date: t.date,
          approval: t.approval,
          pending: t.pending,
          owner: '',
          available: false,
          blocked: false,
          version: 0,
        }));
    // A task still open in the fresher NFC report is never listed as done.
    const open = new Set(list.map((t) => 'dt-' + t.id));
    const done = rows
      .filter((t) => t.completed_at && !open.has(t.id))
      .sort((a, b) => Date.parse(a.completed_at!) - Date.parse(b.completed_at!));
    const sorted = [...list].sort(chronological);
    const now = clock.time;
    // The device clock moves on at midnight even before the next report arrives.
    const today = report?.today && report.today > clock.today ? report.today : clock.today;
    return (
      <section className="rounded-2xl bg-family-surface border p-4 space-y-3">
        {!authFetch && <TaskFeedback rows={rows} receipt={receipt} birthdate={birthdate} />}
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-bold">
            {authFetch ? 'Offene Bestätigungen · ' + list.length : 'Deine Aufgaben'}
          </h3>
          <button type="button" className={button} disabled={busy} onClick={() => execute()}>
            Aktualisieren
          </button>
        </div>
        {!authFetch && !report && !busy && !message && <p>Lege deine Figur auf, um Aufgaben abzuhaken.</p>}
        <p role="status" className="text-sm empty:hidden">
          {busy ? 'Lade …' : message}
        </p>
        {authFetch && report && !list.length && <p>Keine offenen Bestätigungen.</p>}
        {!authFetch && (
          <ChildTaskBoard
            list={list}
            done={done}
            today={today}
            now={now}
            unlocked={!!report?.grant}
            busy={busy}
            loaded={!!report || rows.length > 0}
            onDone={(row) => execute('do', list.find((t) => t.id === row.id)!)}
          />
        )}
        {authFetch && sorted.map((row) => {
          const old = row.date < today;
          const expired = !row.available && !row.pending && !old && row.due && now > row.due;
          const label = row.blocked
            ? 'Verlauf in Donetick prüfen'
            : row.pending
              ? 'Wartet auf Bestätigung'
              : old
                ? 'Offen vom ' + row.date.split('-').reverse().join('.')
                : expired
                  ? 'Zeitfenster vorbei'
                  : [row.start ? 'ab ' + row.start : '', row.due ? 'bis ' + row.due : '']
                      .filter(Boolean)
                      .join(' · ');
          return (
            <div
              key={row.id}
              className={
                'rounded-xl p-3 flex flex-wrap items-center justify-between gap-2 ' +
                (row.pending ? 'bg-family-warm' : row.available ? 'bg-family-good' : 'bg-family-surface2')
              }
            >
              <div>
                <strong>
                  <TaskIcon title={row.title} /> {row.owner + ' · '}
                  {row.title}
                </strong>
                <p className="text-sm text-family-text2">
                  {label}
                  {row.approval && !row.pending ? ' · Eltern bestätigen' : ''}
                </p>
              </div>
              {row.available && (
                <div className="flex flex-wrap gap-2">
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
                    className={button + ' bg-emerald-700 text-white'}
                    disabled={busy}
                    onClick={() => execute('approve', row)}
                  >
                    Bestätigen
                  </button>
                </div>
              )}
            </div>
          );
        })}
        {authFetch && done.length > 0 && (
          <div className="border-t pt-3 space-y-2">
            <strong>Heute erledigt · {done.length}</strong>
            {done.map((t) => (
              <p key={t.id} className="text-family-success">
                ✓ <TaskIcon title={t.title} /> {t.title}
                {t.points > 0 && <strong> · +{t.points} Pkt.</strong>}
              </p>
            ))}
          </div>
        )}
      </section>
    );
  }
  if ((!report && !message) || (authFetch && report && !report.tasks.length && !message)) return null;
  return (
    <section className="rounded-2xl bg-family-surface border p-4 space-y-3">
      <div className="flex flex-wrap gap-2 items-center justify-between">
        <strong>Donetick · Testaufgaben</strong>
        <button type="button" className={button} disabled={busy} onClick={() => execute()}>
          Neu laden
        </button>
      </div>
      <p className="text-sm">
        Änderungen werden in Donetick gespeichert. Das Guthaben der Familien-App bleibt gleich.
      </p>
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
