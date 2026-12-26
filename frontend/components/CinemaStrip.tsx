'use client';
import { RewardIcon } from './RewardIcon';
import { useEffect, useRef, useState } from 'react';
import type { Cinema, CinemaItem } from '@/hooks/useDonetickBoard';
const modes: Record<string, string> = {
  family: 'Familienentscheidung',
  children: 'Kinderwahl',
  rotation: 'Wunschkino',
  parents: 'Elternkino',
  legacy: 'Filmauswahl',
};
function Item({ item, full = false }: { item: CinemaItem; full?: boolean }) {
  const ready = item.saved >= item.goal;
  const title = item.id === 'kino-08' && !full ? 'Kinokarten' : item.title;
  return (
    <div className="flex items-center gap-2 text-left">
      <RewardIcon id={item.id} size={full ? 40 : 28} />
      <div className="flex-1 min-w-0">
        <div className="flex items-center justify-between gap-2">
          <strong className={full ? '' : 'truncate'}>{title}</strong>
          <span style={{ color: ready ? '#146145' : '#594938', fontWeight: 600, whiteSpace: 'nowrap' }}>
            {ready && '✓ '}
            {item.saved}/{item.goal}
          </span>
        </div>
        <div style={{ height: 6, background: '#e7ded2', borderRadius: 8, marginTop: 5, overflow: 'hidden' }}>
          <div
            style={{
              width: (100 * item.saved) / item.goal + '%',
              height: '100%',
              background: ready ? '#21825b' : '#df772a',
              borderRadius: 8,
            }}
          />
        </div>
        {full && (
          <div className="mt-1 text-sm">
            {item.stage === 'paid'
              ? 'Eingelöst'
              : item.stage === 'approved'
                ? 'Freigegeben'
                : ready
                  ? 'Vollständig finanziert'
                  : 'Noch ' + (item.goal - item.saved) + ' Punkte'}
          </div>
        )}
      </div>
    </div>
  );
}
export function CinemaStrip({ cinema: c, compact = false }: { cinema: Cinema; compact?: boolean }) {
  const modal = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const close = () => modal.current?.close();
    window.addEventListener('family:screensaver', close);
    return () => window.removeEventListener('family:screensaver', close);
  }, []);
  const [selected, select] = useState('');
  const items = c.items ?? [];
  const date = new Date(c.date + 'T12:00:00').toLocaleDateString('de-DE', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
  const mode = modes[c.mode ?? 'family'] ?? 'Familienkino';
  function open(id: string) {
    select(id);
    modal.current?.showModal();
  }
  return (
    <section aria-label="Familienkino" className={compact ? 'dashboard-cinema' : 'cinema-strip'}>
      {compact ? (
        <button type="button" className="dashboard-cinema-button" onClick={() => open('')} aria-label="Kinodetails öffnen">
          <span className="dashboard-cinema-icon" aria-hidden="true">🍿</span>
          <div className="flex-1 min-w-0">
            <div className="dashboard-cinema-title"><strong>Unser Familienkino</strong><span>{c.goal > 0 ? c.saved + ' / ' + c.goal : 'Filmabend'} ›</span></div>
            <div className="dashboard-cinema-subtitle">{c.title || mode} · {date}</div>
            {c.goal > 0 && <div className="dashboard-cinema-track"><span style={{ width: Math.min(100, Math.max(0, 100 * c.saved / c.goal)) + '%' }} /></div>}
          </div>
        </button>
      ) : <><div className="contents">
      <button
        type="button"
        className="cinema-heading"
        aria-label="Kinodetails öffnen"
        onClick={() => open('')}
      >
        <span style={{ color: '#ffd28d', fontSize: 12, fontWeight: 700, letterSpacing: 1 }}>
          ★ FAMILIENKINO
        </span>
        <strong className="block truncate">{c.title || mode}</strong>
        <span style={{ fontSize: 13 }}>{date} ›</span>
      </button>
      {!!items.length && (
        <div className="cinema-items">
          {items.map((item) => (
            <button
              type="button"
              key={item.id}
              title={item.title}
              aria-label={item.title + ' · ' + item.saved + ' von ' + item.goal + ' Punkten'}
              onClick={() => open(item.id)}
              style={{ background: item.saved >= item.goal ? '#e4f6e8' : '#fffaf2' }}
            >
              <Item item={item} />
            </button>
          ))}
        </div>
      )}
      {!items.length && (
        <div className="self-center px-4 font-medium">
          {c.goal > 0 ? c.saved + ' von ' + c.goal + ' Punkten' : 'Gemeinsamer Filmabend · kostenlos'}
        </div>
      )}
      </div></>}
      <dialog
        ref={modal}
        aria-label="Kinodetails"
        className="m-auto rounded-2xl p-5 backdrop:bg-black/50"
        style={{ width: 'min(490px,94vw)', maxHeight: '90dvh' }}
        onClick={(e) => {
          if (e.target === e.currentTarget) modal.current?.close();
        }}
      >
        <div className="flex justify-between items-center gap-2">
          <h2 className="text-xl font-bold">Familienkino</h2>
          <button className="rounded-xl border px-3 py-2" onClick={() => modal.current?.close()}>
            Schließen
          </button>
        </div>
        <p className="my-2">
          {date} · {mode}
        </p>
        {c.title && <p className="font-bold break-words">{c.title}</p>}
        {c.goal > 0 && (
          <p className="mb-3">
            {c.saved} von {c.goal} Punkten · noch {c.goal - c.saved} offen
          </p>
        )}
        {items.map((item) => (
          <div
            key={item.id}
            className="p-3 rounded-xl mb-2"
            style={{ background: selected === item.id ? '#ffebc8' : '#f8f6f2' }}
          >
            <Item item={item} full />
          </div>
        ))}
        {!!items.length && (
          <p className="text-sm">
            Alle dürfen mitmachen. Wenn du Punkte geben möchtest, lege deine Figur auf und öffne das
            Familienkino in deinem Profil.
          </p>
        )}
      </dialog>
    </section>
  );
}
