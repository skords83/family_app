'use client';
import { TaskList, type DailyRow } from '@/components/DashboardTaskList';
import { coinsByAge, Coins } from '@/components/ShopPoints';

import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { CinemaStrip } from '@/components/CinemaStrip';
import { useLegacyList } from '@/hooks/useLegacyList';
import { useDonetickBoard } from '@/hooks/useDonetickBoard';
import { useSSE } from '@/hooks/useSSE';
import { calendarFromResponse } from '@/components/widgets/calendarFeed';
import type { SSEEvent } from '@/hooks/useSSE';
import CalendarWidget from '@/components/widgets/CalendarWidget';
import MealsWidget from '@/components/widgets/MealsWidget';
import WasteWidget from '@/components/widgets/WasteWidget';
import BirthdayWidget from '@/components/widgets/BirthdayWidget';
import PageHeader from '@/components/ui/PageHeader';
import { ApplianceToastContainer, type ApplianceNotification } from '@/components/ui/ApplianceToast';
import Link from 'next/link';

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? '';

interface User {
  id: string;
  name: string;
  avatar: string;
  photo?: string;
  color: string;
  points: number;
  role: string;
  birthdate?: string | null;
  tasks_total?: number;
  tasks_done?: number;
}
interface TaskInstance {
  id: string;
  title: string;
  points: number;
  assigned_to: string;
  completed_at: string | null;
  due_time?: string | null;
  available_from?: string | null;
}
interface CalendarEvent {
  id: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  color?: string;
  calendarName?: string;
}
type WasteType = 'bioabfall' | 'restmuell' | 'papier' | 'wertstoff';
interface WasteTodayData {
  active: boolean;
  events: { id: string; source: string; type: WasteType; date: string; title: string; fetched_at: string }[];
  next: {
    id: string;
    source: string;
    type: WasteType;
    date: string;
    title: string;
    fetched_at: string;
  } | null;
  fetched_at: string;
}
interface BirthdaysData {
  today: { name: string; age: number | null } | null;
  upcoming: { name: string; age: number | null; daysUntil: number }[];
  fetched_at: string;
}


// Avatar mit Fortschritts-Ring — das einzige Fortschritts-Signal pro Person
function AvatarRing({ user, pct, size = 56 }: { user: User; pct: number; size?: number }) {
  const stroke = 4;
  const r = (size - stroke) / 2;
  const circ = 2 * Math.PI * r;
  const dash = (Math.max(0, Math.min(100, pct)) / 100) * circ;
  const inner = size - stroke * 2 - 4;

  return (
    <div style={{ position: 'relative', width: size, height: size, flexShrink: 0 }}>
      <svg width={size} height={size} style={{ transform: 'rotate(-90deg)', display: 'block' }}>
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="var(--family-border-ui)"
          strokeWidth={stroke}
        />
        {pct > 0 && (
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke={user.color}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={`${dash} ${circ}`}
          />
        )}
      </svg>
      <div
        style={{
          position: 'absolute',
          top: '50%',
          left: '50%',
          transform: 'translate(-50%, -50%)',
          width: inner,
          height: inner,
          borderRadius: '50%',
          overflow: 'hidden',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: `${user.color}22`,
          fontSize: Math.round(inner * 0.42),
        }}
      >
        {user.photo ? (
          <img
            src={user.photo}
            alt={user.name}
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
          />
        ) : (
          <span>{user.avatar}</span>
        )}
      </div>
    </div>
  );
}

/** Current Berlin time as "HH:MM" string. */
function nowHHMM(): string {
  return new Date().toLocaleTimeString('de-DE', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Berlin',
    hour12: false,
  });
}

export default function HomePage() {
  const router = useRouter();
  const [users, setUsers] = useState<User[]>([]);
  const board = useDonetickBoard(true);
  const [tasks, setTasks] = useState<TaskInstance[]>([]);
  const [calendar, setCalendar] = useState<{ events?: CalendarEvent[]; degraded?: boolean; fetched_at?: string }>({});
  const [meals, setMeals] = useState<{ byDate?: Record<string, any>; degraded?: boolean; fetched_at?: string }>({});
  const [waste, setWaste] = useState<WasteTodayData | undefined>();
  const [birthdays, setBirthdays] = useState<BirthdaysData | undefined>();
  const [loading, setLoading] = useState(true);
  const [currentTime, setCurrentTime] = useState(nowHHMM);
  const [applianceToasts, setApplianceToasts] = useState<ApplianceNotification[]>([]);
  const toastIdRef = useRef(0);

  const fetchCalendar = useCallback(async () => {
    try {
      const body = await fetch(`${API_BASE}/api/widgets/calendar`).then((r) => r.json());
      setCalendar(old => calendarFromResponse(old, body));
    } catch {
      setCalendar(old => calendarFromResponse(old, null));
    }
  }, []);

  const fetchAll = useCallback(async () => {
    try {
      const [ur, , mr, wasteR, birthdaysR] = await Promise.allSettled([
        fetch(`${API_BASE}/api/users?progress=0`).then((r) => r.json()),
        fetchCalendar(),
        fetch(`${API_BASE}/api/widgets/meals?range=month`).then((r) => r.json()),
        fetch(`${API_BASE}/api/widgets/waste/today`).then((r) => r.json()),
        fetch(`${API_BASE}/api/widgets/birthdays`).then((r) => r.json()),
      ]);
      if (ur.status === 'fulfilled' && Array.isArray(ur.value)) setUsers(ur.value);
      if (mr.status === 'fulfilled' && mr.value?.byDate)
        setMeals({ byDate: mr.value.byDate, fetched_at: mr.value.fetched_at, degraded: mr.value.from_cache });
      else setMeals(old => ({ ...old, degraded: true }));
      if (wasteR.status === 'fulfilled' && wasteR.value?.fetched_at) setWaste(wasteR.value);
      if (birthdaysR.status === 'fulfilled' && birthdaysR.value?.fetched_at) setBirthdays(birthdaysR.value);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  }, [fetchCalendar]);

  // Calendar separately and more often: the backend answers from its cache
  // (synced every 2 min); SSE calendar_updated triggers an immediate reload.
  useEffect(() => {
    const iv = setInterval(() => void fetchCalendar(), 60_000);
    return () => clearInterval(iv);
  }, [fetchCalendar]);

  useEffect(() => {
    fetchAll();
    const iv = setInterval(fetchAll, 5 * 60_000);
    window.addEventListener('online', fetchAll);
    return () => { clearInterval(iv); window.removeEventListener('online', fetchAll); };
  }, [fetchAll]);

  // Re-check available_from locks every 30s so cards unlock without a full reload
  useEffect(() => {
    const iv = setInterval(() => setCurrentTime(nowHHMM()), 30_000);
    return () => clearInterval(iv);
  }, []);

  const fetchTasks = useLegacyList<TaskInstance>(board.legacyTasks, 'tasks/today', setTasks, 5 * 60_000);

  const fetchUsers = useCallback(async () => {
    const res = await fetch(`${API_BASE}/api/users?progress=0`).then((r) => r.json());
    if (Array.isArray(res)) setUsers(res);
  }, []);

  const handleConfigUpdated = useCallback(() => window.location.reload(), []);

  const handleApplianceDone = useCallback((event: SSEEvent) => {
    const appliance = event.data?.appliance as 'washer' | 'dryer' | undefined;
    if (appliance !== 'washer' && appliance !== 'dryer') return;
    const id = ++toastIdRef.current;
    setApplianceToasts((prev) => [...prev, { id, appliance }]);
  }, []);

  const dismissApplianceToast = useCallback((id: number) => {
    setApplianceToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const handleNfcScan = useCallback(
    (event: SSEEvent) => {
      const scannedUser = event.data?.user as { id?: string; role?: string } | undefined;
      const userId = scannedUser?.id;
      if (userId) {
        const key = scannedUser?.role === 'parent' ? 'parent' : String(userId);
        sessionStorage.setItem('nfc_unlocked_for', key);
        router.push(`/user?id=${userId}`);
      }
    },
    [router],
  );

  useSSE({
    task_updated: fetchTasks,
    points_updated: fetchUsers,
    reward_claimed: fetchUsers,
    config_updated: handleConfigUpdated,
    nfc_scan: handleNfcScan,
    appliance_done: handleApplianceDone,
    calendar_updated: fetchCalendar,
  });

  const source: DailyRow[] = board.legacyTasks ? tasks : board.tasks;
  const cards = users.filter((u) => u.role !== 'parent');
  return (
    <div className="family-dashboard">
      <ApplianceToastContainer notifications={applianceToasts} onDismiss={dismissApplianceToast} />
      <PageHeader variant="home" schoolHint={board.schoolHint} />
      {board.error && <div role="alert" className="rounded-xl bg-family-warm text-family-warning px-4 py-2 font-semibold">{board.error}</div>}
      {board.needsParents && (
        <div role="status" className="mx-6 mb-2 rounded-lg bg-family-warm px-4 py-2 font-semibold text-family-warning">
          Geschirrspüler ausräumen · Heute bitte die Eltern übernehmen
        </div>
      )}

      <div className="dashboard-layout">
        <div className="dashboard-family">
          {/* Renders nothing without birthdays – no empty gap. Flex items keep their content height. */}
          <BirthdayWidget data={birthdays} loading={loading} />
          <CalendarWidget
            events={calendar.events} degraded={calendar.degraded}
            fetched_at={calendar.fetched_at}
            loading={loading}
            clock={currentTime}
          />
          <MealsWidget degraded={meals.degraded} byDate={meals.byDate} fetched_at={meals.fetched_at} loading={loading} clock={currentTime} />
          <div style={{ flexShrink: 0 }}>
            <WasteWidget data={waste} fetched_at={waste?.fetched_at} loading={loading} />
          </div>
        </div>

        <div className="dashboard-children">
          {!loading && cards.length > 0 && (
            <div className="dashboard-child-grid" style={{ gridTemplateColumns: cards.length === 1 ? '1fr' : undefined }}>
              {cards.map((user) => {
                const own = source.filter((t) => t.assigned_to === user.id);
                const done = own.filter((t) => t.completed_at).length;
                const open = own.filter(
                  (t) => !t.completed_at && (board.enabled || !t.due_time || currentTime <= t.due_time),
                );
                const count = done + open.length;
                const pct = count ? Math.round((done / count) * 100) : 0;
                const pictograms = coinsByAge(user.birthdate);
                return (
                  <Link
                    key={user.id}
                    href={'/user?id=' + user.id}
                    className="dashboard-child-card"
                    style={{ '--member-color': user.color } as React.CSSProperties}
                  >
                    <span aria-hidden data-testid="member-strip" className="dashboard-member-strip" />
                    <div className="flex items-center gap-3 mb-2">
                      <AvatarRing user={user} pct={pct} size={48} />
                      <div className="flex-1 min-w-0">
                        <div
                          className="truncate font-semibold"
                          style={{ fontSize: 'clamp(18px,1.3vw,26px)' }}
                        >
                          {user.name}
                        </div>
                        <div className="dashboard-progress">
                          {count > 0 && (pictograms ? (
                            <span className="dashboard-dots" aria-label={done + ' von ' + count + ' erledigt'}>
                              {Array.from({ length: Math.min(count, 20) }, (_, i) => <span key={i} data-done={i < Math.round(pct * Math.min(count, 20) / 100)} />)}
                            </span>
                          ) : done + ' von ' + count + ' erledigt')}
                          {board.enabled !== undefined && !board.shop && (pictograms ? <Coins amount={user.points} /> : <span>{user.points} Pkt.</span>)}
                        </div>
                      </div>
                      <span aria-hidden className="dashboard-chevron">›</span>
                    </div>
                    {open.length ? (
                      <TaskList
                        rows={open}
                        clock={currentTime}
                        today={board.today}
                        remote={!!board.enabled}
                      />
                    ) : (
                      <p className="dashboard-empty m-auto">
                        {board.error ||
                          (board.enabled === undefined
                            ? 'Aufgaben werden geladen …'
                            : done
                              ? '✓ Alles geschafft!'
                              : 'Keine Aufgaben heute')}
                      </p>
                    )}
                  </Link>
                );
              })}
            </div>
          )}
          {board.cinema && <CinemaStrip cinema={board.cinema} compact />}
          {loading && (
            <div
              className="grid gap-3.5 flex-1"
              style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gridAutoRows: '1fr' }}
            >
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="rounded-2xl animate-pulse" style={{ background: 'var(--family-surface3)' }} />
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
