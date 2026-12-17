'use client';
import { useEffect, useRef } from 'react';

// Reuse the page's SSE connection. Poll only while visible to cover missed
// notifications and changes made directly in Donetick.
export function useDonetickRefresh(enabled: boolean, read: () => void, interval = 30000) {
  const latest = useRef(read);
  latest.current = read;
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout>;
    function schedule(delay: number) {
      clearTimeout(timer);
      if (document.hidden) return;
      timer = setTimeout(() => {
        if (document.hidden) return;
        latest.current();
        schedule(interval);
      }, delay);
    }
    const wake = () => schedule(200);
    schedule(interval);
    window.addEventListener('family:donetick', wake);
    window.addEventListener('online', wake);
    window.addEventListener('focus', wake);
    document.addEventListener('visibilitychange', wake);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('family:donetick', wake);
      window.removeEventListener('online', wake);
      window.removeEventListener('focus', wake);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [enabled, interval]);
}
