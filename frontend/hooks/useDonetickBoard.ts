'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useDonetickRefresh } from './useDonetickRefresh';

export type BoardTask = {
  id: string;
  title: string;
  assigned_to: string;
  date: string;
  due_time: string | null;
  available_from: string | null;
  approval: boolean;
  pending: boolean;
  completed_at: string | null;
  points: number;
};
export type CinemaItem = { id: string; title: string; goal: number; saved: number; stage: string };
export type Cinema = {
  items?: CinemaItem[];
  mode?: string;
  title?: string;
  date: string;
  goal: number;
  saved: number;
};
type State = {
  schoolHint?: string;
  needsParents?: boolean;
  shop?: boolean;
  cinema?: Cinema;
  enabled?: boolean;
  configured?: boolean;
  today?: string;
  error?: string;
  received?: number;
  tasks?: BoardTask[];
};
export const boardBase = (process.env.NEXT_PUBLIC_API_URL ?? '') + '/api/donetick/pilot/';
export function useDonetickBoard(dashboard = false) {
  const [state, set] = useState<State>({});
  const last = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    last.current?.abort();
    const request = new AbortController();
    last.current = request;
    const timeout = setTimeout(() => request.abort('timeout'), 16000);
    function unavailable(
      message = 'Aufgaben gerade nicht erreichbar. Wir versuchen es erneut.',
      mode?: State,
    ) {
      set((previous) => {
        const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date());
        // Retain a same-day, read-only snapshot exclusively on the mounted dashboard.
        if (
          dashboard &&
          previous.enabled &&
          previous.received &&
          previous.today === today &&
          (!mode || (mode.enabled && mode.configured && mode.shop === previous.shop))
        ) {
          const stamp = new Date(previous.received).toLocaleTimeString('de-DE', {
            timeZone: 'Europe/Berlin',
            hour: '2-digit',
            minute: '2-digit',
          });
          return {
            ...previous,
            cinema: undefined,
            needsParents: false,
            schoolHint: undefined,
            error:
              'Aufgaben vom letzten Abruf um ' +
              stamp +
              ' Uhr · möglicherweise veraltet. Neuer Versuch folgt.',
          };
        }
        return { ...mode, error: message };
      });
    }
    try {
      const r = await fetch(boardBase + 'board', { cache: 'no-store', signal: request.signal });
      if (last.current !== request || request.signal.aborted) return;
      if (r.status === 401 || r.status === 403) {
        set({ error: 'Bitte erneut anmelden.' });
        return;
      }
      if (!r.ok) throw Error();
      const data: State = await r.json();
      if (last.current !== request || request.signal.aborted) return;
      if (data.error) unavailable(data.error, data);
      else if (data.enabled && (!data.today || !Array.isArray(data.tasks)))
        unavailable('Aufgaben nicht verfügbar. Bitte die Eltern fragen.', data);
      else if (typeof data.enabled === 'boolean') set({ ...data, received: Date.now() });
      else throw Error();
    } catch {
      if (last.current === request && !request.signal.aborted) unavailable();
    } finally {
      clearTimeout(timeout);
      if (last.current === request && request.signal.reason === 'timeout') unavailable();
    }
  }, [dashboard]);
  useEffect(() => {
    void refresh();
    return () => {
      last.current?.abort();
      last.current = null;
    };
  }, [refresh]);
  useDonetickRefresh(true, refresh, state.enabled ? 20000 : 45000);
  // The legacy shop can still be active during the task-only pilot.
  // Never fall back to old data while the server mode is unknown.
  const legacyTasks = state.enabled === false && !state.shop;
  const legacyRewards = state.enabled !== undefined && !state.shop;
  return { ...state, tasks: state.tasks ?? [], refresh, legacyTasks, legacyRewards };
}
