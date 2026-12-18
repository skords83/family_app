'use client';
import { chronological, TaskIcon } from '@/components/TaskPresentation';

import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { CinemaStrip } from '@/components/CinemaStrip';
import { useLegacyList } from '@/hooks/useLegacyList';
import { useDonetickBoard } from '@/hooks/useDonetickBoard';
import { useSSE } from '@/hooks/useSSE';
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

const PASTELS: Record<string, string> = {
  '#e85d3a': '#fff5f3',
  '#4a9eed': '#f0f7ff',
  '#5cb85c': '#f2fbf2',
  '#9b59b6': '#f8f2fd',
  '#f0a500': '#fffbf0',
  '#00bcd4': '#f0fbfd',
  '#f59e0b': '#fffbeb',
  '#3b82f6': '#eff6ff',
  '#10b981': '#f0fdf4',
  '#ec4899': '#fdf2f8',
  '#6366f1': '#eef2ff',
};

type DailyRow = TaskInstance & { pending?: boolean; date?: string };
function TaskList({
  rows,
  clock,
  today,
  remote,
}: {
  rows: DailyRow[];
  clock: string;
  today?: string;
  remote: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(180);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => setHeight(Math.floor(entry.contentRect.height)));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const rowHeight = Math.min(36, Math.max(25, Math.floor(height / Math.max(1, rows.length))));
  const limit =
    rows.length * rowHeight <= height ? rows.length : Math.max(0, Math.floor((height - 21) / rowHeight));
  const status = (t: DailyRow) =>
    t.pending
      ? 'Wartet auf Eltern'
      : today && t.date && t.date < today
        ? 'Nachholen'
        : t.due_time && clock > t.due_time
          ? 'Abgelaufen'
          : t.available_from && clock < t.available_from
            ? 'ab ' + t.available_from
            : '';
  const ordered = [...rows].sort(chronological);
  // Keep actionable tasks visible on short displays, preserving time order.
  const visible =
    ordered.length > limit
      ? [...ordered]
          .sort(
            (a, b) =>
              Number(a.pending || status(a) === 'Abgelaufen') -
              Number(b.pending || status(b) === 'Abgelaufen'),
          )
          .slice(0, limit)
          .sort(chronological)
      : ordered;
  return (
    <div ref={ref} className="min-h-0 flex-1 overflow-hidden">
      {visible.map((t) => {
        const label = status(t),
          locked = label.startsWith('ab ');
        return (
          <div
            key={t.id}
            className="flex items-center gap-2"
            style={{
              height: rowHeight,
              fontSize: 'clamp(14px,1.08vw,20px)',
              color: locked ? '#545052' : '#242127',
            }}
          >
            <TaskIcon title={t.title} />
            <span className="flex-1 truncate" title={t.title}>
              {t.title}
            </span>
            <span
              className="shrink-0 flex items-center gap-1"
              style={{ fontSize: '0.88em', color: t.pending ? '#834b14' : '#545052' }}
            >
              {locked && (
                <svg
                  aria-label="Gesperrt"
                  width="15"
                  height="16"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                >
                  <rect x="2.5" y="7" width="11" height="8" rx="2" />
                  <path d="M5 7V4a3 3 0 016 0v3" />
                </svg>
              )}
              {label || (remote ? t.due_time && 'bis ' + t.due_time : t.points + ' Pkt.')}
            </span>
          </div>
        );
      })}
      {limit < rows.length && <div className="text-sm font-semibold">+ {rows.length - limit} weitere</div>}
    </div>
  );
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

  const fetchAll = useCallback(async () => {
    try {
      const [ur, cr, mr, wasteR, birthdaysR] = await Promise.allSettled([
        fetch(`${API_BASE}/api/users?progress=0`).then((r) => r.json()),
        fetch(`${API_BASE}/api/widgets/calendar`).then((r) => r.json()),
        fetch(`${API_BASE}/api/widgets/meals?range=month`).then((r) => r.json()),
        fetch(`${API_BASE}/api/widgets/waste/today`).then((r) => r.json()),
        fetch(`${API_BASE}/api/widgets/birthdays`).then((r) => r.json()),
      ]);
      if (ur.status === 'fulfilled' && Array.isArray(ur.value)) setUsers(ur.value);
      if (cr.status === 'fulfilled' && cr.value?.events && !cr.value.error)
        setCalendar({ events: cr.value.events, fetched_at: cr.value.fetched_at, degraded: cr.value.degraded });
      else setCalendar(old => ({ ...old, degraded: true }));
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
  }, []);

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
        router.push(`/user/${userId}`);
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
        {/* ── LINKS: HEUTE (Kalender + Essensplan + Müll) ── */}
        <div style={{ minHeight: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column', gap: 12 }}>
          <BirthdayWidget data={birthdays} loading={loading} />
          <CalendarWidget
            events={calendar.events} degraded={calendar.degraded}
            fetched_at={calendar.fetched_at}
            loading={loading}
            daysAhead={1}
          />
          <div style={{ flexShrink: 0 }}>
            <MealsWidget degraded={meals.degraded} byDate={meals.byDate} fetched_at={meals.fetched_at} loading={loading} />
          </div>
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
                    href={'/user/' + user.id}
                    className="rounded-2xl flex flex-col min-h-0 overflow-hidden border border-black/5 active:opacity-75"
                    style={{
                      padding: 'clamp(10px,1vw,20px)',
                      background: PASTELS[user.color] ?? user.color + '18',
                    }}
                  >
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
                      <span className="text-sm font-semibold text-stone-700">
                        {open.length ? 'Aufgaben öffnen' : 'Profil'} ›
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
                  href={'/user/' + user.id}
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
