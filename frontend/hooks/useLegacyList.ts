'use client';
import { useCallback, useEffect, useRef } from 'react';

const base = (process.env.NEXT_PUBLIC_API_URL ?? '') + '/api/';

// One gate for initial reads, polling and live events. Disconnecting or switching
// profiles cancels in-flight requests so they cannot populate the next view.
export function useLegacyList<T>(
  enabled: boolean,
  path: string | (() => string),
  apply: (rows: T[], fromEvent: boolean) => void,
  interval?: number,
) {
  const request = useRef<AbortController | null>(null);
  const load = useCallback(
    async (fromEvent = false) => {
      if (!enabled) return;
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      try {
        const response = await fetch(base + (typeof path === 'string' ? path : path()), {
          signal: controller.signal,
        });
        if (!response.ok) return;
        const rows = await response.json();
        if (!controller.signal.aborted && Array.isArray(rows)) apply(rows, fromEvent);
      } catch {
        // Keep the last successful list while offline.
      }
    },
    [enabled, path, apply],
  );
  useEffect(() => {
    if (!enabled) return;
    void load();
    const timer = interval ? setInterval(() => void load(), interval) : undefined;
    return () => {
      clearInterval(timer);
      request.current?.abort();
    };
  }, [enabled, load, interval]);
  return useCallback(() => void load(true), [load]);
}
