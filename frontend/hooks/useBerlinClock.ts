'use client';
import { useEffect, useState } from 'react';
import { berlinNow } from '@/components/taskGroups';

// Berlin date and HH:MM, re-rendered right after every minute boundary so that
// windows opening/closing and the day change regroup tasks without a reload.
export function useBerlinClock() {
  const [now, setNow] = useState(berlinNow);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      clearTimeout(timer);
      setNow((previous) => {
        const next = berlinNow();
        return next.today === previous.today && next.time === previous.time ? previous : next;
      });
      timer = setTimeout(tick, 60_000 - (Date.now() % 60_000) + 50);
    };
    tick();
    const wake = () => tick();
    document.addEventListener('visibilitychange', wake);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
    };
  }, []);
  return now;
}
