'use client';

import Absences from './Absences';
import SchoolDays from './SchoolDays';
import { useEffect, useState } from 'react';

const endpoint = (process.env.NEXT_PUBLIC_API_URL ?? '') + '/api/widgets/calendar/visibility';
type Calendar = { id: string; name: string; color: string; visible: boolean };
type Props = { authFetch: (url: string, init?: RequestInit) => Promise<Response> };

export default function CalendarSettings({ authFetch }: Props) {
  const [items, setItems] = useState<Calendar[]>([]);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setBusy(true);
    setError('');
    setStatus('Kalender werden geladen …');
    authFetch(endpoint, { signal, cache: 'no-store' })
      .then(async response => {
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (signal.aborted) return;
        setItems(data.calendars);
        setStatus(data.calendars.length ? '' : 'Keine Kalender gefunden.');
      })
      .catch(() => {
        if (!signal.aborted) {
          setStatus('');
          setError('Kalender konnten nicht geladen werden.');
        }
      })
      .finally(() => { if (!signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [authFetch, reload]);

  async function toggle(item: Calendar) {
    setBusy(true);
    setError('');
    setStatus('Wird gespeichert …');
    const visible = !item.visible;
    try {
      const response = await authFetch(endpoint, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: item.id, visible }),
      });
      if (!response.ok) throw new Error();
      setItems(previous => previous.map(c => c.id === item.id ? { ...c, visible } : c));
      setStatus(item.name + (visible ? ' wird angezeigt.' : ' ist ausgeblendet.'));
    } catch {
      setStatus('');
      setError('Speichern fehlgeschlagen. Lade die Liste erneut, um die Auswahl zu prüfen.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-2xl p-4 bg-[var(--family-surface)] text-[var(--family-text)]">
      <h2 className="text-lg font-semibold">Kalender anzeigen</h2>
      <p className="text-sm my-2">Die Auswahl gilt für alle Geräte der Familien-App. Änderungen werden sofort gespeichert. Deine anderen Kalender-Apps bleiben unverändert.</p>
      <div className="divide-y">
        {items.map(item => (
          <label key={item.id} className="flex items-center gap-3 py-3 cursor-pointer">
            <span className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: item.color }} />
            <span className="flex-1 break-words">{item.name}</span>
            <input type="checkbox" className="w-6 h-6 accent-[var(--family-accent)]"
              checked={item.visible} disabled={busy} onChange={() => toggle(item)} />
          </label>
        ))}
      </div>
      <p role="status" className="text-sm my-2">{status}</p>
      {error && <p role="alert" className="text-family-danger text-sm">{error}</p>}
      <button type="button" className="text-sm font-semibold py-2 underline" disabled={busy}
        onClick={() => setReload(value => value + 1)}>Liste aktualisieren</button>
      <Absences authFetch={authFetch} />
      <SchoolDays authFetch={authFetch} />
    </section>
  );
}
