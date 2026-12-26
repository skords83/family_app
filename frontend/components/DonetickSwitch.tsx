'use client';
import { useState } from 'react';
import { boardBase, useDonetickBoard } from '@/hooks/useDonetickBoard';
export function DonetickSwitch({
  board,
  authFetch,
}: {
  board: ReturnType<typeof useDonetickBoard>;
  authFetch: (url: string, init?: RequestInit) => Promise<Response>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function change() {
    setBusy(true);
    setError('');
    try {
      const r = await authFetch(boardBase + 'mode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Family-Action': '1' },
        body: JSON.stringify({ enabled: !board.enabled }),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Wechsel fehlgeschlagen.');
      window.dispatchEvent(new Event('family:donetick'));
      await board.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Verbindung prüfen.');
    } finally {
      setBusy(false);
    }
  }
  if (board.shop) return <p className="rounded-2xl bg-family-surface p-4">Donetick und das neue Guthaben sind aktiv. Freigaben findest du unter „Aufgaben“, den Abgleich unter „Punkte“.</p>;
  if (!board.configured) return board.error ? <p role="alert">{board.error}</p> : null;
  return (
    <section className="rounded-2xl border bg-family-surface p-5 space-y-3">
      <h3 className="font-bold">
        Kinderansicht und Dashboard · {board.enabled ? 'Donetick' : 'Familien-App'}
      </h3>
      <p>
        Der Wechsel gilt für alle Kinder. Erledigungen bleiben in der jeweiligen App. Donetick-Aufgaben
        verändern das Guthaben der Familien-App noch nicht.
      </p>
      {board.enabled && (
        <p>Freigaben findest du unter „Aufgaben“. Die bisherige Liste läuft im Hintergrund weiter.</p>
      )}
      <button
        type="button"
        className="rounded-xl font-semibold px-4 py-3 text-white disabled:opacity-50"
        style={{ background: 'var(--family-accent)' }}
        disabled={busy}
        onClick={change}
      >
        {busy
          ? 'Wechsle …'
          : board.enabled
            ? 'Zur bisherigen Aufgabenliste wechseln'
            : 'Donetick für alle Kinder aktivieren'}
      </button>
      {(error || board.error) && <p role="alert">{error || board.error}</p>}
    </section>
  );
}
