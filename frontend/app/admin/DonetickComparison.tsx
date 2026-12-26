'use client';
import { DonetickRollover } from '@/components/DonetickRollover';
import { DonetickPilot } from '@/components/DonetickPilot';

import { useDonetickRefresh } from '@/hooks/useDonetickRefresh';
import { useCallback, useEffect, useRef, useState } from 'react';

type Member = { id: number; name: string };
type Child = {
  id: string;
  name: string;
  remote: number | null;
  suggestion: number | null;
  localCount: number;
  remoteCount: number | null;
  differences: string[];
};
type Task = {
  id: number;
  title: string;
  owner: number | null;
  date: string | null;
  due: string | null;
  points: number;
  start: string | null;
  approval: boolean;
  pending: boolean;
  rotation: number[];
};
type Report = {
  enabled: true;
  day: string;
  at: string;
  error: string | null;
  members: Member[];
  children: Child[];
  tasks: Task[];
  unlinked: number;
};
type Props = { daily?: boolean; authFetch: (url: string, init?: RequestInit) => Promise<Response> };
const card = 'rounded-2xl border border-family-border p-4 space-y-3';
const dayLabel = (day: string) => day.split('-').reverse().join('.');

export default function DonetickComparison({ authFetch, daily }: Props) {
  const [data, setData] = useState<Report | { enabled: false }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('');
  const sequence = useRef(0);
  const load = useCallback(
    async (refresh: boolean, signal?: AbortSignal) => {
      const id = ++sequence.current;
      setBusy(true);
      setError('');
      try {
        const url = (process.env.NEXT_PUBLIC_API_URL ?? '') + '/api/donetick/comparison';
        const response = await authFetch(url + (refresh ? '?refresh=1' : ''), { cache: 'no-store', signal });
        const json = await response.json();
        if (signal?.aborted || id !== sequence.current) return;
        if (response.ok) setData(json);
        else {
          if (response.status < 500) setData(undefined);
          setError(json.error || 'Vergleich nicht verfügbar.');
        }
      } catch {
        if (!signal?.aborted && id === sequence.current) {
          setError('Der Server ist nicht erreichbar. Letzter Stand wird angezeigt.');
        }
      } finally {
        if (!signal?.aborted && id === sequence.current) setBusy(false);
      }
    },
    [authFetch],
  );
  useEffect(() => {
    const controller = new AbortController();
    void load(false, controller.signal);
    return () => controller.abort();
  }, [load]);
  const report = data?.enabled ? data : null;
  useDonetickRefresh(!!report, () => void load(true));
  const member = (id: number | null) =>
    id === null ? 'Offen' : (report?.members.find((m) => m.id === id)?.name ?? 'ID ' + id);
  const tasks = report?.tasks.filter((t) => !filter || String(t.owner) === filter) ?? [];
  const mapping = report?.children
    .filter((c) => c.remote !== null || c.suggestion !== null)
    .map((c) => (c.remote ?? c.suggestion) + '=' + c.id)
    .join(',');
  return (
    <section className="space-y-4 text-sm" style={{ color: 'var(--family-text)' }}>
      <div className={card} style={{ background: 'var(--family-surface)' }}>
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h2 className="font-bold text-lg">Donetick · Vergleich</h2>
          <button
            type="button"
            className="px-3 py-2 rounded-xl text-white font-semibold disabled:opacity-60"
            style={{ background: 'var(--family-accent)' }}
            disabled={busy}
            onClick={() => load(true)}
          >
            {busy ? 'Lade …' : 'Aktualisieren'}
          </button>
        </div>
        <p>Nur für Eltern. Der Vergleich verändert keine Aufgaben oder Punkte.</p>
        {error && <p role="alert">{error}</p>}
        {data?.enabled === false && <p>Der Vergleich ist im Backend deaktiviert.</p>}
        {report && (
          <>
            {report.error && (
              <p role="alert" className="rounded-lg p-2 bg-family-warm text-family-warning">
                Letzter Abruf fehlgeschlagen. Die Daten sind veraltet. {report.error}
              </p>
            )}
            <p>Stand {new Date(report.at).toLocaleString('de-DE', { timeZone: 'Europe/Berlin' })} · Berlin</p>
            <p className="font-semibold">
              {report.tasks.length} aktive Aufgaben · {report.tasks.filter((t) => t.approval).length} mit
              Elternbestätigung
            </p>
            <p>
              {report.tasks.filter((t) => t.date && t.date < report.day).length} überfällig ·{' '}
              {report.unlinked} ohne zugeordnetes Kinderprofil
            </p>
          </>
        )}
      </div>
      {report && (
        <>
          <div className={card} style={{ background: 'var(--family-surface)' }}>
            <DonetickRollover authFetch={authFetch} />
            {!daily && <DonetickPilot authFetch={authFetch} />}
            <HistoryPreview authFetch={authFetch} />
            <h3 className="font-bold text-base">Offen am {dayLabel(report.day)}</h3>
            <p>
              Nur heutige Termine, einschließlich ausstehender Bestätigungen. Frühere und bereits erledigte
              Aufgaben fehlen im Vergleich.
            </p>
            {report.children.map((c) => (
              <div key={c.id} className="border-t pt-2">
                <strong>{c.name}</strong> ·{' '}
                {c.remote === null ? 'Zuordnung offen' : member(c.remote) + ' (#' + c.remote + ')'}
                {c.remote === null ? (
                  <p>
                    {c.suggestion === null
                      ? 'Manuell zuordnen'
                      : 'Vorschlag: ' + member(c.suggestion) + ' (#' + c.suggestion + ')'}
                  </p>
                ) : (
                  <details className="mt-1">
                    <summary className="cursor-pointer">
                      Familien-App {c.localCount} · Donetick {c.remoteCount} · Unterschiede{' '}
                      {c.differences.length}
                    </summary>
                    <ul className="pl-4 list-disc">
                      {c.differences.map((s, i) => (
                        <li key={i}>{s}</li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            ))}
            <details>
              <summary className="cursor-pointer font-semibold">Zuordnung für Dockhand</summary>
              <p className="my-2">
                Donetick-ID = Familien-UUID. Vorschläge prüfen und als DONETICK_USER_MAP im Backend setzen.
                Erst ein Neustart aktiviert die Zuordnung.
              </p>
              <textarea
                aria-label="DONETICK_USER_MAP"
                readOnly
                rows={4}
                value={mapping || ''}
                onFocus={(e) => e.target.select()}
                className="w-full font-mono p-2 text-xs bg-family-surface text-stone-900 rounded border"
              />
              {report.children.map((c) => (
                <p className="break-all" key={c.id}>
                  {c.name} · {c.id}
                </p>
              ))}
              <p className="mt-2">{report.members.map((m) => m.name + ' #' + m.id).join(' · ')}</p>
            </details>
          </div>
          <div className={card} style={{ background: 'var(--family-surface)' }}>
            <label className="flex items-center justify-between flex-wrap gap-2">
              <strong>Aktive Aufgaben ({tasks.length})</strong>
              <select
                className="rounded-lg border p-2 max-w-full bg-family-surface text-stone-900"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              >
                <option value="">Alle Personen</option>
                {report.members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
            {tasks.map((t) => (
              <div className="border-t pt-2 break-words" key={t.id}>
                <div className="font-semibold">
                  {t.title} · {member(t.owner)}
                </div>
                <div>
                  {t.date ? dayLabel(t.date) : 'Ohne Termin'} {t.start && 'ab ' + t.start}{' '}
                  {t.due && 'bis ' + t.due} · {t.points} Pkt.
                  {t.pending ? ' · Prüfung offen' : t.approval ? ' · Bestätigung nötig' : ''}
                </div>
                {t.rotation.length > 0 && <div>Reihum · {t.rotation.map(member).join(' → ')}</div>}
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

type Preview = {
  day: string;
  at: string;
  review: number;
  children: Array<{
    remote: number;
    name: string;
    completed: number;
    pending: number;
    rejected: number;
    points: number;
  }>;
};
function HistoryPreview({ authFetch }: Props) {
  const [state, setState] = useState<Preview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const sequence = useRef(0);
  useDonetickRefresh(!!state, () => void check());
  async function check() {
    const id = ++sequence.current;
    setBusy(true);
    setError('');
    try {
      const response = await authFetch(
        (process.env.NEXT_PUBLIC_API_URL ?? '') + '/api/donetick/history-preview',
        { cache: 'no-store' },
      );
      const data = await response.json();
      if (id !== sequence.current) return;
      if (response.ok) setState(data);
      else setError(data.error || 'Verlauf nicht verfügbar.');
    } catch {
      if (id !== sequence.current) return;
      setError('Verlauf nicht erreichbar. Bitte erneut versuchen.');
    } finally {
      if (id === sequence.current) setBusy(false);
    }
  }
  return (
    <div className="border-b pb-4 space-y-2">
      <div className="flex flex-wrap gap-2 items-center justify-between">
        <h3 className="font-bold text-base">Punktevorschau</h3>
        <button
          type="button"
          className="rounded-xl border px-3 py-2 font-semibold disabled:opacity-60"
          disabled={busy}
          onClick={check}
        >
          {busy ? 'Lade …' : state ? 'Erneut prüfen' : 'Heutigen Verlauf prüfen'}
        </button>
      </div>
      <p>Nur in Donetick erledigte Aufgaben der zugeordneten Kinder. Es werden keine Punkte gebucht.</p>
      {error && <p role="alert">{error}</p>}
      <div aria-live="polite">
        {state && !error && (
          <>
            <p className="text-sm">
              Erledigt am {dayLabel(state.day)} · Stand{' '}
              {new Date(state.at).toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin' })} Uhr
            </p>
            {state.children.map((c) => (
              <div key={c.remote} className="border-t py-2">
                <div className="flex flex-wrap justify-between gap-2">
                  <strong>{c.name}</strong>
                  <strong>{c.points} Pkt.</strong>
                </div>
                <p className="text-sm">
                  {c.completed} abgeschlossen · {c.pending} in Prüfung · {c.rejected} abgelehnt
                </p>
              </div>
            ))}
            {state.review > 0 && (
              <p role="alert" className="bg-family-warm text-family-warning p-2 rounded-lg">
                Unklare Einträge im abgerufenen Verlauf ohne Punktewertung: {state.review}
              </p>
            )}
            <p className="text-sm">
              Bei späterer Freigabe zählt der Tag der Erledigung. Verschobene und übersprungene Aufgaben
              zählen nicht.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
