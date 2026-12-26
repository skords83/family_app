'use client';
import { useEffect, useRef, useState } from 'react';
import { DEFAULT_CONFIG } from './config';

const key = 'family.night-dimming.v1';
const event = 'family:night-dimming';
const clock = (minutes: number) =>
  [Math.floor(minutes / 60), minutes % 60].map((n) => String(n).padStart(2, '0')).join(':');
const morning = clock(DEFAULT_CONFIG.nightEnd);
let fallback = 'auto';

function preference() {
  let value = fallback;
  try {
    value = localStorage.getItem(key) ?? 'auto';
  } catch {}
  return value === 'off' ? 'off' : Number(value) > Date.now() ? 'pause' : 'auto';
}
export function useNightMode() {
  const [mode, setMode] = useState('auto');
  useEffect(() => {
    const update = () => setMode(preference());
    update();
    const timer = setInterval(update, 15000);
    window.addEventListener(event, update);
    window.addEventListener('storage', update);
    window.addEventListener('focus', update);
    document.addEventListener('visibilitychange', update);
    return () => {
      clearInterval(timer);
      window.removeEventListener(event, update);
      window.removeEventListener('storage', update);
      window.removeEventListener('focus', update);
      document.removeEventListener('visibilitychange', update);
    };
  }, []);
  return mode;
}
export function NightControl() {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const close = () => dialog.current?.close();
    window.addEventListener('family:screensaver', close);
    return () => window.removeEventListener('family:screensaver', close);
  }, []);
  const mode = useNightMode();
  const options = [
    [
      'auto',
      'Automatisch',
      clock(DEFAULT_CONFIG.nightStart) +
        ' bis ' +
        morning +
        ' Uhr · ' +
        Math.round(DEFAULT_CONFIG.nightBrightness * 100) +
        ' % Helligkeit',
    ],
    ['pause', 'Bis ' + morning + ' hell', 'Danach gilt wieder der Zeitplan.'],
    ['off', 'Immer hell', 'Die Nachtabdunklung bleibt ausgeschaltet.'],
  ];
  function change(choice: string) {
    const until = new Date();
    until.setHours(0, DEFAULT_CONFIG.nightEnd, 0, 0);
    if (until.getTime() <= Date.now()) until.setDate(until.getDate() + 1);
    fallback = choice === 'pause' ? String(until.getTime()) : choice;
    try {
      localStorage.setItem(key, fallback);
    } catch {}
    window.dispatchEvent(new Event(event));
    dialog.current?.close();
  }
  const label = 'Nachtabdunklung · ' + options.find((o) => o[0] === mode)?.[1];
  return (
    <>
      <button
        type="button"
        aria-label={label}
        title={label}
        onClick={() => dialog.current?.showModal()}
        style={{
          position: 'relative',
          zIndex: 9991,
          width: 44,
          height: 44,
          flexShrink: 0,
          borderRadius: 12,
          background: mode === 'auto' ? '#50574a' : '#ffe6ad',
          color: mode === 'auto' ? '#fff' : '#583607',
        }}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          width="23"
          height="23"
          className="mx-auto"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {mode === 'auto' ? (
            <path d="M21 13A9 9 0 1 1 11 3a8 8 0 0 0 10 10Z" />
          ) : (
            <>
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" />
            </>
          )}
        </svg>
      </button>
      <dialog
        ref={dialog}
        aria-label="Nachtabdunklung"
        className="m-auto rounded-2xl p-5 shadow-xl backdrop:bg-black/40"
        style={{ width: 'min(390px,92vw)' }}
        onClick={(e) => {
          if (e.target === e.currentTarget) dialog.current?.close();
        }}
      >
        <h2 className="text-xl font-semibold">Nachtabdunklung</h2>
        <p className="text-sm my-3">Nur für diesen Browser. Der Bildschirmschoner bleibt aktiv.</p>
        {options.map(([id, title, desc]) => (
          <button
            type="button"
            key={id}
            onClick={() => change(id)}
            aria-pressed={mode === id}
            className="block rounded-xl p-3 w-full text-left mb-2 border"
            style={{ background: mode === id ? 'var(--family-warm-strong)' : 'var(--family-surface)' }}
          >
            <strong>
              {title}
              {mode === id ? ' ✓' : ''}
            </strong>
            <span className="block text-sm">{desc}</span>
          </button>
        ))}
        <button type="button" className="p-2 font-semibold" onClick={() => dialog.current?.close()}>
          Schließen
        </button>
      </dialog>
    </>
  );
}
