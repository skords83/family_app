'use client';
import { useEffect, useState, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useClientDate } from '@/hooks/useClientDate';
import AvatarButton from './AvatarButton';
import WeatherWidget from '@/components/widgets/WeatherWidget';
import Link from 'next/link';
const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? '';
interface User {
  id: string; name: string; avatar: string; photo?: string;
  color: string; points: number; role: string;
  tasks_total?: number; tasks_done?: number;
}
interface PageHeaderProps {
  schoolHint?: string;
  navigationUsers?: User[];
  title?: string;
  variant?: 'home' | 'page';
}
function Clock() {
  const [time, setTime] = useState<Date | null>(null);
  useEffect(() => {
    setTime(new Date());
    const iv = setInterval(() => setTime(new Date()), 30_000);
    return () => clearInterval(iv);
  }, []);
  const hm = time
    ? time.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })
    : '\u00a0\u00a0:\u00a0\u00a0';
  return (
    <div className="text-right flex-shrink-0">
      <div className="tabular-nums font-light tracking-tight"
        style={{ fontSize: 48, color: 'var(--family-text)', fontFamily: 'Georgia, serif', lineHeight: 1 }}>
        {hm}
      </div>
    </div>
  );
}
export default function PageHeader({ navigationUsers, schoolHint, title, variant = 'page' }: PageHeaderProps) {
  const router = useRouter();
  const now = useClientDate();
  const [users, setUsers] = useState<User[]>([]);
  const [weather, setWeather] = useState<{ data?: any; degraded?: boolean; fetched_at?: string }>({});
  const [weatherLoading, setWeatherLoading] = useState(true);

  // Avatare nur auf Unterseiten zur Navigation — auf der Startseite navigiert man über die Kacheln
  const fetchUsers = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/users`);
      const data = await res.json();
      if (Array.isArray(data)) setUsers(data);
    } catch { /* silent */ }
  }, []);
  const supplied = navigationUsers !== undefined;
  useEffect(() => {
    if (variant !== 'page' || supplied) return;
    fetchUsers();
    const iv = setInterval(fetchUsers, 60_000);
    return () => clearInterval(iv);
  }, [variant, fetchUsers, supplied]);

  // Wetter nur im Home-Header
  const fetchWeather = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/widgets/weather`).then(r => r.json());
      if (res?.data) setWeather({ data: res.data, fetched_at: res.fetched_at, degraded: res.from_cache });
      else setWeather(old => ({ ...old, degraded: true }));
    } catch { setWeather(old => ({ ...old, degraded: true })); }
    finally { setWeatherLoading(false); }
  }, []);
  useEffect(() => {
    if (variant !== 'home') return;
    fetchWeather();
    const iv = setInterval(fetchWeather, 5 * 60_000);
    window.addEventListener('online', fetchWeather);
    return () => { clearInterval(iv); window.removeEventListener('online', fetchWeather); };
  }, [variant, fetchWeather]);

  const greeting = (() => {
    if (!now) return 'Hallo 👋';
    const h = now.getHours();
    if (h < 12) return 'Guten Morgen 👋';
    if (h < 18) return 'Guten Tag 👋';
    return 'Guten Abend 👋';
  })();
  const dateStr = now
    ? now.toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
    : '\u00a0';
  return (
    <div className={"flex items-center justify-between px-6 pt-4 pb-3 flex-shrink-0" + (variant === "home" ? " dashboard-header" : " family-page-header")}>
      <div>
        {variant === 'home' ? (
          <>
            <h1 className="font-normal" style={{ fontSize: 24, color: 'var(--family-text)', fontFamily: 'Georgia, serif' }}>
              {greeting}
            </h1>
            <p className="text-xs font-sans mt-0.5" style={{ color: 'var(--family-text2)' }}>{dateStr}
              {schoolHint && <span className="ml-2 inline-block rounded-full bg-family-good px-2 py-0.5 font-semibold text-family-success">{schoolHint}</span>}
            </p>
          </>
        ) : (
          <h1 className="font-normal" style={{ fontSize: 20, color: 'var(--family-text)', fontFamily: 'Georgia, serif' }}>
            {title}
          </h1>
        )}
      </div>
      <div className="flex items-center dashboard-header-right" style={{ gap: variant === "home" ? 24 : 48 }}>
        {variant === 'home' ? (
          <>
            <Link href="/weather" style={{ textDecoration: 'none' }}>
              <WeatherWidget
                variant="header"
                data={weather.data} degraded={weather.degraded}
                fetched_at={weather.fetched_at}
                loading={weatherLoading}
              />
            </Link>
            <Clock />
          </>
        ) : (
          <div className="family-header-users flex items-center gap-1.5" aria-label="Kinderprofile">
            {(navigationUsers ?? users).filter(user => user.role !== 'parent').map(user => (
              <AvatarButton
                key={user.id}
                user={user}
                size="topbar"
                onClick={() => router.push(`/user?id=${user.id}`)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}