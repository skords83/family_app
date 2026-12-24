'use client';
import { TaskList, type DailyRow } from '@/components/DashboardTaskList';
import { memberCardBackground, MEMBER_STRIP_WIDTH } from '@/components/memberCard';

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
          stroke="rgba(0,0,0,0.08)"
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
  const compact = users.filter((u) => u.role === 'parent' && !source.some((t) => t.assigned_to === u.id));
  const cards = users.filter((u) => !compact.includes(u));
  const columns = cards.length > 4 ? 3 : cards.length === 1 ? 1 : 2;
  return (
    <div style={{ height: '100dvh', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
      <ApplianceToastContainer notifications={applianceToasts} onDismiss={dismissApplianceToast} />
      <PageHeader variant="home" schoolHint={board.schoolHint} />
      {board.error && <div role="alert" className="rounded-xl bg-amber-100 text-amber-950 px-4 py-2 font-semibold">{board.error}</div>}
      {board.needsParents && (
        <div role="status" className="mx-6 mb-2 rounded-lg bg-amber-100 px-4 py-2 font-semibold text-amber-950">
          Geschirrspüler ausräumen · Heute bitte die Eltern übernehmen
        </div>
      )}
      {board.cinema && <CinemaStrip cinema={board.cinema} />}

      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: 'grid',
          gridTemplateColumns: 'clamp(290px, 28vw, 440px) minmax(0, 1fr)',
          gap: 16,
          padding: '0 24px 24px',
          overflow: 'hidden',
        }}
      >
        {/* ── LINKS: HEUTE (Hinweise, Termine, Essen, Müll) ──
            Every block takes the height of its content. Only the calendar may
            shrink and scroll inside, so a long day never pushes meals or the
            waste hint out of view, and an empty day takes a single line. */}
        <div style={{ minHeight: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column', gap: 10 }}>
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

        <div className="min-h-0 flex flex-col gap-3">
          {!loading && cards.length > 0 && (
            <div
              className="grid flex-1 min-h-0 gap-3"
              style={{
                gridTemplateColumns: 'repeat(' + columns + ',minmax(0,1fr))',
                gridAutoRows: 'minmax(0,1fr)',
              }}
            >
              {cards.map((user) => {
                const own = source.filter((t) => t.assigned_to === user.id);
                const done = own.filter((t) => t.completed_at).length;
                const open = own.filter(
                  (t) => !t.completed_at && (board.enabled || !t.due_time || currentTime <= t.due_time),
                );
                const count = done + open.length;
                const pct = count ? Math.round((done / count) * 100) : 0;
                return (
                  <Link
                    key={user.id}
                    href={'/user?id=' + user.id}
                    className="relative rounded-2xl flex flex-col min-h-0 overflow-hidden border border-black/5 active:opacity-75"
                    style={{
                      padding: 'clamp(10px,1vw,20px)',
                      background: memberCardBackground(user.color),
                    }}
                  >
                    {/* Solid colour strip; overflow-hidden clips it to the rounded corners. */}
                    <span
                      aria-hidden
                      data-testid="member-strip"
                      className="absolute inset-y-0 left-0 pointer-events-none"
                      style={{ width: MEMBER_STRIP_WIDTH, background: user.color }}
                    />
                    <div className="flex items-center gap-3 mb-2">
                      <AvatarRing user={user} pct={pct} size={48} />
                      <div className="flex-1 min-w-0">
                        <div
                          className="truncate font-semibold"
                          style={{ fontSize: 'clamp(18px,1.3vw,26px)' }}
                        >
                          {user.name}
                        </div>
                        <div className="text-sm text-stone-700">
                          {count > 0 && done + ' von ' + count + ' erledigt'}
                          {board.enabled !== undefined &&
                            !board.shop &&
                            (count ? ' · ' : '') + user.points + ' Pkt.'}
                        </div>
                      </div>
                      {/* The whole card is the link; narrow cards keep only the arrow. */}
                      <span className="text-sm font-semibold text-stone-700 shrink-0">
                        <span className="hidden min-[1200px]:inline">{open.length ? 'Aufgaben öffnen ' : 'Profil '}</span>›
                      </span>
                    </div>
                    {open.length ? (
                      <TaskList
                        rows={open}
                        clock={currentTime}
                        today={board.today}
                        remote={!!board.enabled}
                      />
                    ) : (
                      <p className="m-auto text-stone-700">
                        {board.error ||
                          (board.enabled === undefined
                            ? 'Aufgaben werden geladen …'
                            : done
                              ? '✓ Alles erledigt!'
                              : 'Keine Aufgaben heute')}
                      </p>
                    )}
                  </Link>
                );
              })}
            </div>
          )}
          {!loading && compact.length > 0 && (
            <div className="flex gap-3 shrink-0">
              {compact.map((user) => (
                <Link
                  className="flex flex-1 items-center gap-3 rounded-xl px-3 py-1.5 bg-white border border-black/5"
                  key={user.id}
                  href={'/user?id=' + user.id}
                >
                  <AvatarRing user={user} pct={0} size={36} />
                  <strong className="flex-1 truncate">{user.name}</strong>
                  <span className="text-sm text-stone-700">Profil ›</span>
                </Link>
              ))}
            </div>
          )}

          {loading && (
            <div
              className="grid gap-3.5 flex-1"
              style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gridAutoRows: '1fr' }}
            >
              {[0, 1, 2, 3, 4, 5].map((i) => (
                <div key={i} className="rounded-2xl animate-pulse" style={{ background: '#e8e4de' }} />
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
