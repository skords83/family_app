'use client';
import { useEffect, useState } from 'react';
import PageHeader from '@/components/ui/PageHeader';
import HomeAssistant from './HomeAssistant';
import LokiHeating, { type Snapshot } from './LokiHeating';

const path = (process.env.NEXT_PUBLIC_API_URL ?? '') + '/api/smarthome/v1/heating';
export default function HeatingPage() {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [legacy, setLegacy] = useState(false);
  const [message, setMessage] = useState('');
  const [now, setNow] = useState(0);
  const [reload, setReload] = useState<() => void>();
  useEffect(() => {
    let request: AbortController | undefined;
    let offset = 0;
    const tick = () => setNow(Date.now() + offset);
    async function load() {
      if (document.hidden) return;
      request?.abort();
      const current = (request = new AbortController());
      const timer = setTimeout(() => current.abort('timeout'), 12000);
      try {
        const response = await fetch(path, { signal: current.signal, cache: 'no-store', redirect: 'error' });
        if (request !== current) return;
        if (response.status === 401 || response.status === 403) {
          setLegacy(false);
          setSnapshot(undefined);
          setMessage('Bitte erneut anmelden.');
          return;
        }
        if (!response.ok) throw Error();
        const data = await response.json();
        if (request !== current) return;
        if (data.source === 'homeassistant') {
          setLegacy(true);
          setSnapshot(undefined);
          setMessage('');
          return;
        }
        if (
          data.source !== 'loki' ||
          !Array.isArray(data.states) ||
          !Number.isFinite(Date.parse(data.serverAt))
        )
          throw Error();
        offset = Date.parse(data.serverAt) - Date.now();
        tick();
        setLegacy(false);
        setSnapshot(data);
        setMessage('');
      } catch {
        if (request === current) {
          setLegacy(false);
          setMessage('Abruf fehlgeschlagen. Neuer Versuch folgt.');
        }
      } finally {
        clearTimeout(timer);
      }
    }
    void load();
    // Fetch fresh telemetry right after a confirmed order instead of waiting for the next tick.
    setReload(() => () => void load());
    const interval = setInterval(load, 30000);
    const clock = setInterval(tick, 1000);
    const wake = () => {
      tick();
      void load();
    };
    window.addEventListener('online', wake);
    document.addEventListener('visibilitychange', wake);
    return () => {
      request?.abort();
      request = undefined;
      clearInterval(interval);
      clearInterval(clock);
      window.removeEventListener('online', wake);
      document.removeEventListener('visibilitychange', wake);
    };
  }, []);
  if (legacy) return <HomeAssistant />;
  return (
    <div className="flex flex-col h-screen overflow-hidden">
      <div className="shrink-0 [&>div]:flex-wrap [&>div>div:last-child]:max-w-full [&>div>div:last-child>div]:flex-wrap max-sm:[&>div>div:last-child>div]:max-w-[200px]">
        <PageHeader title="Heizung & Klima" variant="page" />
      </div>
      <main className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-6 pb-6">
        {message && (
          <p role="alert" className="mb-3 rounded-xl px-4 py-3 bg-family-warm text-family-warning">
            {message}
          </p>
        )}
        {snapshot ? (
          <LokiHeating data={snapshot} now={now} unavailable={!!message} reload={reload} />
        ) : (
          !message && <p>Heizungsdaten werden geladen …</p>
        )}
      </main>
    </div>
  );
}
