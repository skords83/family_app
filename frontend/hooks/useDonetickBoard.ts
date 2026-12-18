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
  tasks?: BoardTask[];
};
export const boardBase = (process.env.NEXT_PUBLIC_API_URL ?? '') + '/api/donetick/pilot/';
export function useDonetickBoard() {
  const [state, set] = useState<State>({});
  const last = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    last.current?.abort();
    const request = new AbortController();
    last.current = request;
    try {
      const r = await fetch(boardBase + 'board', { cache: 'no-store', signal: request.signal });
      if (!r.ok) throw Error();
      const data = await r.json();
      if (!request.signal.aborted) set(data);
    } catch {
      if (!request.signal.aborted) set({ error: 'Aufgaben nicht erreichbar. Erneuter Versuch folgt.' });
    }
  }, []);
  useEffect(() => {
    void refresh();
    return () => last.current?.abort();
  }, [refresh]);
  useDonetickRefresh(true, refresh, state.enabled ? 20000 : 45000);
  // The legacy shop can still be active during the task-only pilot.
  // Never fall back to old data while the server mode is unknown.
  const legacyTasks = state.enabled === false && !state.shop;
  const legacyRewards = state.enabled !== undefined && !state.shop;
  return { ...state, tasks: state.tasks ?? [], refresh, legacyTasks, legacyRewards };
}
