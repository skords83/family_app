'use client';
import { useEffect, useState, useCallback } from 'react';
import { useDonetickRefresh } from '@/hooks/useDonetickRefresh';
type Props = { authFetch: (url: string, init?: RequestInit) => Promise<Response> };
type Info = {
  enabled: boolean;
  ready: boolean;
  paired: boolean;
  checked?: string;
  problem?: string;
  eligible: number;
  fingerprint: string;
  overdue: Array<{
    title: string;
    owner?: string;
    date: string;
    next?: string;
    nextOwner?: string;
    reason?: string;
    count?: number;
  }>;
};
const base = (process.env.NEXT_PUBLIC_API_URL ?? '') + '/api/donetick/';
const button = 'border rounded-xl px-3 py-2 font-semibold disabled:opacity-50';
const day = (d: string) => d.split('-').reverse().join('.');
export function DonetickRollover({ authFetch }: Props) {
  const [info, setInfo] = useState<Info>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(
    async (signal?: AbortSignal) => {
      const response = await authFetch(base + 'rollover', { signal, cache: 'no-store' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Tageswechsel nicht erreichbar.');
      if (!signal?.aborted) {
        setInfo(data);
        setError('');
      }
    },
    [authFetch],
  );
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal).catch(() => {
      if (!controller.signal.aborted) setError('Tageswechsel konnte nicht geladen werden.');
    });
    return () => controller.abort();
  }, [load]);
  useDonetickRefresh(!busy, () => void load().catch(() => setError('Vorschau nicht aktuell.')), 60000);
  async function submit(path: string, body: object) {
    setBusy(true);
    setError('');
    try {
      const r = await authFetch(base + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Family-Action': '1' },
        body: JSON.stringify(body),
      });
      if (!r.ok)
        throw new Error(
          (await r.json().catch(() => ({}))).error || 'Einstellung konnte nicht gespeichert werden.',
        );
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Einstellung prüfen.');
    } finally {
      setBusy(false);
    }
  }
  const moves = info?.overdue.filter((r) => r.next).length ?? 0;
  return (
    <section className="space-y-3 pb-4 border-b">
      {error && (
        <div role="alert">
          {error}{' '}
          <button
            type="button"
            className={button}
            disabled={busy}
            onClick={() => void load().catch(() => setError('Vorschau nicht aktuell.'))}
          >
            Erneut laden
          </button>
        </div>
      )}
      {info && (
        <>
          <div className="flex flex-wrap gap-2 justify-between items-center">
            <strong>Wandbildschirm</strong>
            <button
              type="button"
              disabled={busy}
              className={button}
              onClick={() => submit('pilot/' + (info.paired ? 'unpair' : 'pair'), {})}
            >
              {info.paired ? 'Kopplung lösen' : 'Dieses Gerät als Wandbildschirm koppeln'}
            </button>
          </div>
          <div className="flex flex-wrap gap-2 justify-between">
            <strong>Tageswechsel · {info.enabled ? 'Aktiv' : 'Vorschau'}</strong>
            {info.checked && (
              <span>
                Geprüft {new Date(info.checked).toLocaleString('de-DE', { timeZone: 'Europe/Berlin' })}
              </span>
            )}
          </div>
          <p>
            Um 00:01 Uhr werden verpasste Routinen und Hausaufgaben ohne Punkte übersprungen. Beim
            Geschirrspüler wechselt die Zuständigkeit. Offene Elternprüfungen bleiben erhalten.
          </p>
          {info.problem && <p role="alert">{info.problem}</p>}
          <details>
            <summary className="cursor-pointer font-semibold">
              {info.eligible} Aufgaben mit Regel · {moves} nachzuholen · {info.overdue.length - moves} bleiben
              offen
            </summary>
            {info.overdue.map((r, i) => (
              <div className="border-t py-2" key={i}>
                <strong>{r.title}</strong> · {r.owner} · {day(r.date)} → {r.next ? day(r.next) : r.reason}
                {r.nextOwner && r.nextOwner !== r.owner && ' · ' + r.nextOwner}
                {r.count && r.count > 1 ? ' · ' + r.count + ' Termine' : ''}
              </div>
            ))}
          </details>
          {!info.enabled && (
            <p>
              Beim Einschalten werden die verpassten Termine sofort in Donetick übersprungen. Die bisherigen
              Punkte der Familien-App bleiben erhalten.
            </p>
          )}
          <button
            type="button"
            className={button}
            disabled={busy || (!info.enabled && (!info.ready || !info.eligible || !!error))}
            onClick={() => submit('rollover', { enabled: !info.enabled, fingerprint: info.fingerprint })}
          >
            {busy
              ? 'Wird gespeichert …'
              : info.enabled
                ? 'Tageswechsel ausschalten'
                : 'Tageswechsel aktivieren und nachholen'}
          </button>
        </>
      )}
    </section>
  );
}
