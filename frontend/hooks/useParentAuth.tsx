'use client';

import { useCallback, useRef, useState } from 'react';
import PinModal from '@/components/ui/PinModal';

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? '';

type Resolver = (token: string | null) => void;

/**
 * Eltern-Authentifizierung für schreibende API-Aufrufe.
 *
 * Der JWT aus /api/tasks/verify-parent-pin liegt nur im Speicher der Seite
 * (kein sessionStorage), damit am Kiosk nach dem Verlassen der Seite niemand
 * weiter mit Elternrechten arbeiten kann.
 *
 * `authFetch` hängt den Bearer-Token an. Fehlt er, wird der PIN abgefragt;
 * bei 401 (Token abgelaufen) einmal neu abgefragt. Bricht der Nutzer ab,
 * kommt eine 401-Response zurück, damit bestehende `res.ok`-Prüfungen greifen.
 *
 * `pinModal` muss von der Seite gerendert werden.
 */
export function useParentAuth() {
  const tokenRef = useRef<string | null>(null);
  const waitersRef = useRef<Resolver[]>([]);
  const [prompting, setPrompting] = useState(false);

  const verifyPin = useCallback(async (pin: string): Promise<boolean> => {
    try {
      const res = await fetch(`${API_BASE}/api/tasks/verify-parent-pin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.valid === true && typeof data.token === 'string') {
        tokenRef.current = data.token;
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }, []);

  const settle = useCallback((token: string | null) => {
    const waiters = waitersRef.current;
    waitersRef.current = [];
    setPrompting(false);
    waiters.forEach((resolve) => resolve(token));
  }, []);

  const ensureToken = useCallback((): Promise<string | null> => {
    if (tokenRef.current) return Promise.resolve(tokenRef.current);
    return new Promise<string | null>((resolve) => {
      waitersRef.current.push(resolve);
      setPrompting(true);
    });
  }, []);

  const authFetch = useCallback(
    async (url: string, init: RequestInit = {}): Promise<Response> => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const token = await ensureToken();
        if (!token) {
          return new Response(JSON.stringify({ error: 'Abgebrochen' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        const headers = new Headers(init.headers);
        headers.set('Authorization', `Bearer ${token}`);
        const res = await fetch(url, { ...init, headers });
        if (res.status !== 401 || attempt === 1) return res;
        // Token abgelaufen oder ungültig → verwerfen und PIN neu abfragen
        if (tokenRef.current === token) tokenRef.current = null;
      }
      // unerreichbar, beruhigt TypeScript
      return new Response(null, { status: 401 });
    },
    [ensureToken],
  );

  const pinModal = prompting ? (
    <PinModal
      title="Eltern-PIN"
      verify={verifyPin}
      onSuccess={() => settle(tokenRef.current)}
      onCancel={() => settle(null)}
    />
  ) : null;

  const clearToken = useCallback(() => { tokenRef.current = null; }, []);
  return { verifyPin, ensureToken, authFetch, clearToken, pinModal };
}
