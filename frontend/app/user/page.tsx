'use client';
import ParentOverview from '@/components/ParentOverview';
import { Practice } from '@/components/Practice';
import { BonusTasks } from '@/components/BonusTasks';
import { FamilyShop } from '@/components/FamilyShop';
import { useLegacyList } from '@/hooks/useLegacyList';
import { useDonetickBoard } from '@/hooks/useDonetickBoard';
import { DonetickPilot } from '@/components/DonetickPilot';

import { Suspense, useState, useEffect, useCallback, useRef } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useSSE } from '@/hooks/useSSE';
import { useIdleTimer } from '@/hooks/useIdleTimer';
import { childScanTarget } from '@/hooks/nfcProfileSwitch';

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? '';

interface User {
  birthdate?: string | null;
  id: string; name: string; avatar: string; photo?: string;
  color: string; points: number; role: string;
  tasks_total?: number; tasks_done?: number;
}

interface TaskInstance {
  id: string; title: string; points: number;
  assigned_to: string; completed_at: string | null; due_time?: string | null;
  available_from?: string | null;
  requires_approval: boolean; approved_at: string | null;
}

interface CalendarEvent {
  id: string; title: string; start: string; end: string;
  allDay: boolean; color?: string; calendarName?: string;
}

interface Reward {
  id: string; title: string; points_cost: number;
  /** Vom Backend pro Nutzer berechnet: points_cost × Altersfaktor. */
  effective_cost?: number;
  /** Verwendeter Multiplikator (0.6 / 1.0 / 1.6 / 2.0 …). */
  age_factor?: number;
  available_to: string | null; active: boolean;
}

interface UserClaim {
  id: string;
  reward_id: string;
  reward_title: string;
  points_cost: number;
  claimed_at: string;
  approved_at: string | null;
  rejected_at: string | null;
  reject_reason: string | null;
}

// Lokales Datum als YYYY-MM-DD ohne UTC-Verschiebung
function toLocalDateStr(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function formatEventTime(event: CalendarEvent): string {
  if (event.allDay) return 'Ganztags';
  return new Date(event.start).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
}

function formatDateLabel(dateStr: string): string {
  const now = new Date();
  const todayStr = toLocalDateStr(now);
  const tom = new Date(now); tom.setDate(now.getDate() + 1);
  const tomorrowStr = toLocalDateStr(tom);
  if (dateStr === todayStr) return 'Heute';
  if (dateStr === tomorrowStr) return 'Morgen';
  const date = new Date(dateStr + 'T12:00:00');
  return date.toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' });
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

/** WeekStreak — 7 Kreise Mo–So, gefüllt wenn Aufgaben erledigt */
function WeekStreak({
  color,
  tasksDone,
  tasksTotal,
  weekData,
}: {
  color: string;
  tasksDone: number;
  tasksTotal: number;
  weekData: Record<string, { done: number; total: number }>;
}) {
  const days = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
  const today = new Date();
  const todayDay = today.getDay(); // 0=So, 1=Mo ...
  const todayIdx = todayDay === 0 ? 6 : todayDay - 1;
  const allDone = tasksTotal > 0 && tasksDone >= tasksTotal;

  const monday = new Date(today);
  monday.setDate(today.getDate() - todayIdx);
  monday.setHours(0, 0, 0, 0);

  return (
    <div className="flex gap-1.5 justify-between">
      {days.map((d, i) => {
        const dayDate = new Date(monday);
        dayDate.setDate(monday.getDate() + i);
        const dateKey = `${dayDate.getFullYear()}-${String(dayDate.getMonth() + 1).padStart(2, '0')}-${String(dayDate.getDate()).padStart(2, '0')}`;

        const isPast = i < todayIdx;
        const isToday = i === todayIdx;
        const data = weekData[dateKey];
        const pastAllDone = isPast && !!data && data.total > 0 && data.done >= data.total;
        const pastPartial = isPast && !!data && data.total > 0 && data.done > 0 && data.done < data.total;

        return (
          <div key={d} className="flex flex-col items-center gap-1 flex-1">
            <div
              className="w-full rounded-lg flex items-center justify-center text-[10px] font-bold"
              style={{
                height: 28,
                background:
                  (isToday && allDone) || pastAllDone ? color
                  : isToday ? `${color}30`
                  : pastPartial ? `${color}60`
                  : isPast ? 'var(--family-surface3)'
                  : 'var(--family-surface2)',
                color:
                  (isToday && allDone) || pastAllDone || pastPartial ? '#fff'
                  : isToday ? color
                  : 'var(--family-text3)',
                border: isToday ? `1.5px solid ${color}` : 'none',
              }}
            >
              {(isToday && allDone) || pastAllDone
                ? <i className="ti ti-check" aria-hidden="true" style={{ fontSize: 13 }} />
                : d}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export default function UserPage() {
  return <Suspense fallback={null}><Profile /></Suspense>;
}
function Profile() {
  const id = useSearchParams().get('id') ?? '';
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) return <a href="/">Zum Dashboard</a>;
  return <User key={id} userId={id}/>;
}
function User({userId}: {userId:string}) {
  const router = useRouter();

  const board = useDonetickBoard();
  const [practiceScan, setPracticeScan] = useState(0);
  const [scanRevision, setScanRevision] = useState(0);
  const [isNfcUnlocked, setIsNfcUnlocked] = useState(false);
  const [isParentNfcUnlocked, setIsParentNfcUnlocked] = useState(false);

  useEffect(() => {
    if (!userId) return;
    const key = sessionStorage.getItem('nfc_unlocked_for');
    if (key === userId || key === 'parent') {
      setIsNfcUnlocked(true);
      if (key === 'parent') {
        setIsParentNfcUnlocked(true);
      } else {
        sessionStorage.removeItem('nfc_unlocked_for');
      }
    }
  }, [userId]);

  const [user, setUser] = useState<User | null>(null);
  const [tasks, setTasks] = useState<TaskInstance[]>([]);
  const [weekData, setWeekData] = useState<Record<string, { done: number; total: number }>>({});
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [calendarAvailable, setCalendarAvailable] = useState(false);
  const [rewards, setRewards] = useState<Reward[]>([]);
  const [claims, setClaims] = useState<UserClaim[]>([]);
  const [loading, setLoading] = useState(true);
  const [notification, setNotification] = useState<{ text: string; ok: boolean } | null>(null);
  const [idleCountdown, setIdleCountdown] = useState<number | null>(null);
  const countdownRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const homeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelCountdown = useCallback(() => {
    if (countdownRef.current) clearInterval(countdownRef.current);
    if (homeTimer.current) clearTimeout(homeTimer.current);
  }, []);
  useEffect(() => cancelCountdown, [cancelCountdown]);

  // Re-check available_from locks every 30s
  const [currentTime, setCurrentTime] = useState(nowHHMM);
  useEffect(() => {
    const iv = setInterval(() => setCurrentTime(nowHHMM()), 30_000);
    return () => clearInterval(iv);
  }, []);

  const startCountdown = useCallback(() => {
    setIdleCountdown(5);
    countdownRef.current = setInterval(() => {
      setIdleCountdown(prev => {
        if (prev === null || prev <= 1) {
          if (countdownRef.current) clearInterval(countdownRef.current);
          return null;
        }
        return prev - 1;
      });
    }, 1000);
  }, []);

  // Navigate home when idle timer fires (25s quiet → 5s countdown → home)
  const resetIdle = useIdleTimer(() => {
    cancelCountdown();
    startCountdown();
    homeTimer.current = setTimeout(() => {
      sessionStorage.removeItem('nfc_unlocked_for');
      setIsNfcUnlocked(false);
      setIsParentNfcUnlocked(false);
      router.push('/');
    }, 5000);
  }, 25_000);

  const showNotification = (text: string, ok = true) => {
    setNotification({ text, ok });
    setTimeout(() => setNotification(null), 2500);
  };

  const fetchUser = useCallback(async () => {
    if (!userId) return;
    const res = await fetch(`${API_BASE}/api/users/${userId}?progress=0`).then(r => r.json());
    if (res.id) setUser(res);
  }, [userId]);

  useEffect(() => {
    if (!userId) return;
    const update = async () => {
      await Promise.allSettled([
        fetchUser(),
        fetch(`${API_BASE}/api/widgets/calendar`).then(r => { if (!r.ok) throw Error(); return r.json(); }).then(data => {
          if (Array.isArray(data.events)) { setEvents(data.events); setCalendarAvailable(!data.stale && !data.degraded); }
          else setCalendarAvailable(false);
        }).catch(() => setCalendarAvailable(false)),
      ]);
      setLoading(false);
    };
    void update();
    const iv = setInterval(update, 30_000);
    return () => clearInterval(iv);
  }, [userId, fetchUser]);

  const applyTasks = useCallback((rows: TaskInstance[], fromEvent: boolean) => {
    const mine = rows.filter(t => t.assigned_to === userId);
    if (!fromEvent) return setTasks(mine);
    // Keep an optimistic completion if the SSE read still lags behind the write.
    setTasks(prev => mine.map(task => {
      const local = prev.find(t => t.id === task.id);
      return local?.completed_at && !task.completed_at ? local : task;
    }));
  }, [userId]);
  const weekPath = useCallback(() => {
    const mon = new Date();
    mon.setDate(mon.getDate() - ((mon.getDay() + 6) % 7));
    const sun = new Date(mon);
    sun.setDate(mon.getDate() + 6);
    return `tasks/instances?user_id=${userId}&from=${toLocalDateStr(mon)}&to=${toLocalDateStr(sun)}`;
  }, [userId]);
  const applyWeek = useCallback((rows: Array<{ date: string; done: number; total: number }>) => {
    setWeekData(Object.fromEntries(rows.map(({ date, done, total }) => [date, { done, total }])));
  }, []);
  const oldTasks = !!userId && board.legacyTasks;
  const oldShop = !!userId && board.legacyRewards;
  const fetchTasks = useLegacyList(oldTasks, 'tasks/today', applyTasks, 30_000);
  useLegacyList(oldTasks, weekPath, applyWeek, 30_000);
  const fetchRewards = useLegacyList<Reward>(oldShop, `rewards?user_id=${userId}`, setRewards, 30_000);
  const fetchClaims = useLegacyList<UserClaim>(oldShop, `rewards/claims?user_id=${userId}`, setClaims, 30_000);

  useSSE({
    // A scan only triggers a fresh server check. Never trust the SSE user as authorization.
    nfc_scan: (event) => {
      setPracticeScan(n => n + 1);
      const scanned = event.data?.user as { id?: string } | undefined;
      const next = childScanTarget(event.data, userId);
      if (next) {
        cancelCountdown();
        resetIdle();
        setIdleCountdown(null);
        setIsNfcUnlocked(false);
        setIsParentNfcUnlocked(false);
        sessionStorage.removeItem('nfc_unlocked_for');
        sessionStorage.setItem('nfc_unlocked_for', next);
        router.replace('/user?id=' + encodeURIComponent(next));
      } else if (scanned?.id === userId) {
        // Legacy tasks use their existing UI unlock; the Donetick path still
        // requires a fresh paired-kiosk grant verified by the server.
        if (oldTasks && user?.role === 'child') setIsNfcUnlocked(true);
        cancelCountdown();
        setIdleCountdown(null);
        resetIdle();
        setScanRevision(n => n + 1);
      }
    },
    task_updated: fetchTasks,
    points_updated: fetchUser,
    reward_claimed: () => { fetchRewards(); fetchClaims(); fetchUser(); },
    task_uncompleted: (event) => {
      // Nur Notification zeigen wenn dieses Kind betroffen ist
      if (oldTasks && event.data.user_id === userId) {
        const title = event.data.task_title as string;
        showNotification(`„${title}" wurde zurückgesetzt`, false);
      }
      fetchTasks();
      fetchUser();
    },
  });

  const handleComplete = async (taskId: string) => {
    // Sofortiger optimistischer Update – vor dem Netzwerk-Request
    setTasks(prev => prev.map(t =>
      t.id === taskId ? { ...t, completed_at: new Date().toISOString() } : t
    ));
    const res = await fetch(`${API_BASE}/api/tasks/${taskId}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: userId }),
    });
    if (res.ok) {
      const data = await res.json();
      if (data.pending_approval) {
        showNotification('Erledigt! Wartet auf Bestätigung.');
      } else {
        showNotification(`+${data.points_earned} Punkte verdient!`);
      }
    } else {
      // Fehler: optimistischen Update rückgängig machen
      setTasks(prev => prev.map(t =>
        t.id === taskId ? { ...t, completed_at: null } : t
      ));
    }
  };

  const handleClaim = async (rewardId: string) => {
    const res = await fetch(`${API_BASE}/api/rewards/${rewardId}/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: userId }),
    });
    const data = await res.json();
    if (res.ok) {
      showNotification(`Beantragt! −${data.points_spent} Punkte`);
      // SSE triggert reward_claimed → fetchRewards + fetchClaims + fetchUser
    } else {
      showNotification(data.error ?? 'Fehler', false);
    }
  };

  if (loading) return (
    <div className="p-8 flex items-center justify-center" style={{ minHeight: '60vh' }}>
      <div className="text-sm font-sans" style={{ color: 'var(--family-text3)' }}>Lade...</div>
    </div>
  );

  if (!user) return (
    <div className="p-8 flex flex-col items-center justify-center gap-4" style={{ minHeight: '60vh' }}>
      <p className="font-sans" style={{ color: 'var(--family-text3)' }}>Nutzer nicht gefunden</p>
      <button onClick={() => router.back()} className="text-sm font-sans px-4 py-2 rounded-xl" style={{ background: 'var(--family-surface2)', color: 'var(--family-text2)' }}>Zurück</button>
    </div>
  );

  // ── Task buckets ──
  // open:           no completed_at
  // pendingApproval: completed_at set, requires_approval=true, no approved_at
  // done:           completed_at set, and (no requires_approval OR approved_at set)
  const openTasks       = tasks.filter(t => !t.completed_at)
    .sort((a, b) => {
      // Expired tasks last, then locked, then active
      const aExpired = !!a.due_time && currentTime > a.due_time;
      const bExpired = !!b.due_time && currentTime > b.due_time;
      if (aExpired !== bExpired) return aExpired ? 1 : -1;
      const aLocked = !!a.available_from && currentTime < a.available_from;
      const bLocked = !!b.available_from && currentTime < b.available_from;
      if (aLocked !== bLocked) return aLocked ? 1 : -1;
      return 0;
    });
  const pendingApproval = tasks.filter(t => t.completed_at && t.requires_approval && !t.approved_at);
  const doneTasks       = tasks.filter(t => t.completed_at && (!t.requires_approval || t.approved_at));

  const dailyTasks = board.tasks.filter(t => t.assigned_to === userId);
  const completed = board.legacyTasks ? doneTasks.length : dailyTasks.filter(t => t.completed_at).length;
  const total = board.legacyTasks ? tasks.length : dailyTasks.length;
  const pct = board.enabled !== false ? (total ? Math.round(completed / total * 100) : 0) : tasks.length ? Math.round((doneTasks.length + pendingApproval.length) / tasks.length * 100) : 0;

  // ── Claim buckets ──
  const todayStr = toLocalDateStr(new Date());
  const pendingClaims  = claims.filter(c => !c.approved_at && !c.rejected_at);
  const rejectedToday  = claims.filter(c => c.rejected_at && c.rejected_at.startsWith(todayStr));

  // ── Rewards split ──
  // Only show rewards that have no active pending claim (prevent double-claiming)
  const pendingClaimRewardIds = new Set(pendingClaims.map(c => c.reward_id));
  const affordable   = rewards.filter(r => (r.effective_cost ?? r.points_cost) <= user.points && !pendingClaimRewardIds.has(r.id));
  const unaffordable = rewards.filter(r => (r.effective_cost ?? r.points_cost) > user.points && !pendingClaimRewardIds.has(r.id));

  // ── Calendar events ──
  const SHARED_CALENDARS = ['familie', 'family'];
  const now = new Date();
  const tom = new Date(now); tom.setDate(now.getDate() + 1);
  const tomorrowStr = toLocalDateStr(tom);

  const userEvents = events
    .filter(e => {
      const cal = e.calendarName?.toLowerCase() ?? '';
      const name = user.name.toLowerCase();
      const isOwn = (user.role !== 'parent' || !!cal) && (cal.includes(name) || name.includes(cal));
      const isShared = SHARED_CALENDARS.some(s => cal.includes(s));
      return isOwn || isShared;
    })
    .filter(e => {
      const d = e.start.split('T')[0];
      if (d < todayStr || d > tomorrowStr) return false;
      if (d === todayStr && !e.allDay && new Date(e.start) < now) return false;
      return true;
    })
    .sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());

  const eventsByDate = userEvents.reduce<Record<string, CalendarEvent[]>>((acc, ev) => {
    const d = ev.start.split('T')[0];
    if (!acc[d]) acc[d] = [];
    acc[d].push(ev);
    return acc;
  }, {});

  // ── Helper: is a task locked (before available_from) or expired (after due_time)? ──
  const isTaskLocked = (t: Pick<TaskInstance, 'completed_at' | 'available_from'>) =>
    !t.completed_at && !!t.available_from && currentTime < t.available_from;
  const isTaskExpired = (t: Pick<TaskInstance, 'completed_at' | 'due_time'>) =>
    !t.completed_at && !!t.due_time && currentTime > t.due_time;

  const dueForBonus = dailyTasks.filter(t => !t.completed_at && !t.pending && board.today &&
    (t.date < board.today || (t.date === board.today && !isTaskLocked(t) && !isTaskExpired(t))));

  return (
    <div className="p-4" style={{ minHeight: '100vh', background: 'var(--family-bg)' }}>

      {/* Notification */}
      {notification && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 rounded-2xl px-6 py-3 text-sm font-sans font-semibold text-white shadow-xl"
          style={{ background: notification.ok ? '#326344' : '#a44032' }}>
          {notification.text}
        </div>
      )}

      {/* Idle countdown banner */}
      {idleCountdown !== null && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 rounded-2xl px-6 py-3 text-sm font-sans font-semibold text-white shadow-xl flex items-center gap-3"
          style={{ background: 'rgba(26,24,20,0.85)', backdropFilter: 'blur(8px)' }}>
          <span>Zurück zur Startseite in {idleCountdown}s</span>
          <button
            onClick={() => { cancelCountdown(); setIdleCountdown(null); resetIdle(); }}
            className="rounded-lg px-3 py-1 text-xs font-sans"
            style={{ background: 'rgba(255,255,255,0.2)' }}>
            Bleiben
          </button>
        </div>
      )}

      {/* Back */}
      <button onClick={() => { sessionStorage.removeItem('nfc_unlocked_for'); router.back(); }} className="flex items-center gap-2 text-sm font-sans mb-3 transition-opacity hover:opacity-70" style={{ color: 'var(--family-text3)' }}>
        <i className="ti ti-arrow-left" style={{ fontSize: 16 }} /> Zurück
      </button>

      {/* Profile hero */}
      <div className="rounded-2xl p-5 mb-4 flex items-center gap-5" style={{ background: 'var(--family-surface)', border: '0.5px solid var(--family-line)' }}>
        <div className="relative flex-shrink-0">
          {user.photo ? (
            <img src={user.photo} alt={user.name} className="rounded-full object-cover block" style={{ width: 72, height: 72, border: `3px solid ${user.color}` }} />
          ) : (
            <div className="rounded-full flex items-center justify-center text-4xl" style={{ width: 72, height: 72, background: `${user.color}18`, border: `3px solid ${user.color}` }}>
              {user.avatar}
            </div>
          )}
          {/* SVG progress ring */}
          {user.role !== 'parent' && <svg width="84" height="84" viewBox="0 0 84 84" className="absolute" style={{ top: -6, left: -6, pointerEvents: 'none', transform: 'rotate(-90deg)' }}>
            <circle cx="42" cy="42" r="39" fill="none" stroke="rgba(0,0,0,0.06)" strokeWidth="3" />
            <circle cx="42" cy="42" r="39" fill="none" stroke={user.color} strokeWidth="3"
              strokeDasharray={`${(pct / 100) * 2 * Math.PI * 39} ${2 * Math.PI * 39}`}
              strokeLinecap="round" />
          </svg>}
        </div>
        <div className="flex-1">
          <h1 className="text-2xl font-[Georgia] tracking-tight" style={{ color: 'var(--family-text)' }}>{user.name}</h1>
          <span className="inline-block text-xs font-sans font-medium rounded-full px-2.5 py-0.5 mt-1" style={{ background: 'rgba(0,0,0,0.05)', color: 'var(--family-text2)' }}>
            {user.role === 'parent' ? 'Elternteil' : 'Kind'}
          </span>
          <div className="flex items-center gap-3 mt-3">
            {board.legacyRewards && <div className="rounded-xl px-3 py-1.5 text-sm font-sans font-semibold flex items-center gap-1.5" style={{ background: `${user.color}18`, color: user.color }}>
              <i className="ti ti-star" style={{ fontSize: 12, color: '#c9a020' }} aria-hidden="true" /> {user.points} Punkte
            </div>}
            <div className="text-sm font-sans" style={{ color: 'var(--family-text3)' }}>
              {!board.error && total > 0 && <>{completed}/{total} erledigt · {pct}%</>}
            </div>
          </div>
          {total > 0 && (
            <div className="mt-3 h-1.5 rounded-full overflow-hidden" style={{ background: 'var(--family-surface2)' }}>
              <div className="h-full rounded-full transition-all duration-700" style={{ width: `${pct}%`, background: user.color }} />
            </div>
          )}
        </div>
      </div>

      {user.role === 'parent' && <ParentOverview events={userEvents} calendarAvailable={calendarAvailable} board={board} />}

      {/* Two columns only where the task list keeps ~800px (1280 kitchen display and up).
          Below, tasks use the full width and points/rewards follow underneath. */}
      <div className="grid grid-cols-1 min-[1200px]:grid-cols-[minmax(0,1fr)_400px]" style={{ gap: 14, alignItems: 'start' }}>

        {/* LEFT — Aufgaben + Kalender */}
        <div className="min-w-0" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>

          {board.error && <p role="alert">{board.error}</p>}
          {board.enabled === undefined && !board.error && <p>Aufgaben werden geladen …</p>}
          {board.enabled && user.role === 'child' && (
            <DonetickPilot daily birthdate={user.birthdate} key={userId} profile={userId} scanRevision={scanRevision} rows={dailyTasks} />
          )}
          {board.shop && user.role === 'child' && <Practice key={userId + '-' + practiceScan} profile={userId} birthdate={user.birthdate} />}
          {board.shop && user.role === 'child' && <BonusTasks
            key={userId} profile={userId} birthdate={user.birthdate} scan={scanRevision}
            due={dueForBonus.map(t => t.title)} unavailable={!!board.error || !board.today}
          />}
          {board.legacyTasks && <>
          {isNfcUnlocked && !isParentNfcUnlocked && <DonetickPilot key={userId} profile={userId} scanRevision={scanRevision} />}
          {/* Aufgaben */}
          <div className="rounded-2xl p-5" style={{ background: 'var(--family-surface)', border: '0.5px solid var(--family-line)' }}>
            <p className="text-[10px] font-sans font-semibold uppercase tracking-wider mb-3" style={{ color: 'var(--family-text3)' }}>
              <i className="ti ti-checks" style={{ fontSize: 13, verticalAlign: -1, marginRight: 4 }} />
              Aufgaben heute ({tasks.length})
            </p>

            {tasks.length === 0 && (
              <div className="text-center py-8 rounded-xl" style={{ background: 'var(--family-surface2)' }}>
                <p className="text-sm font-sans" style={{ color: 'var(--family-text3)' }}>Keine Aufgaben heute 🎉</p>
              </div>
            )}

            <div className="space-y-2">
              {/* Open tasks — interactable (or locked if before available_from) */}
              {openTasks.map(t => {
                const locked = isTaskLocked(t);
                const expired = isTaskExpired(t);
                const timeLabel = t.available_from ? `${t.available_from} Uhr` : null;
                const deadlineLabel = t.due_time ? `bis ${t.due_time}` : null;

                if (expired) {
                  if (isParentNfcUnlocked) {
                    return (
                      <button key={t.id} onClick={() => handleComplete(t.id)}
                        className="w-full flex items-center gap-3 rounded-xl px-4 py-3 text-left transition-all active:scale-[0.98]"
                        style={{ background: 'var(--family-warm)', border: '0.5px solid #fb923c40' }}>
                        <div className="w-6 h-6 rounded-full border-2 flex-shrink-0 flex items-center justify-center" style={{ borderColor: '#f97316' }}>
                          <i className="ti ti-clock-off" style={{ fontSize: 11, color: 'var(--family-warning-text)' }} />
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-sans font-medium line-clamp-2" style={{ color: 'var(--family-text)' }}>{t.title}</p>
                          <p className="text-[10px] font-sans" style={{ color: 'var(--family-warning-text)' }}>Abgelaufen · bis {t.due_time} Uhr · als Elternteil bestätigen</p>
                        </div>
                        <span className="text-xs font-sans font-semibold flex items-center gap-1 flex-shrink-0" style={{ color: 'var(--family-warning-text)' }}>
                          <i className="ti ti-star" style={{ fontSize: 9, color: '#c9a020' }} /> +{t.points}
                        </span>
                      </button>
                    );
                  }
                  return (
                    <div key={t.id}
                      className="flex items-center gap-3 rounded-xl px-4 py-3"
                      style={{ background: 'var(--family-surface2)', border: '0.5px solid var(--family-line)', opacity: 0.4 }}>
                      <div className="w-6 h-6 rounded-full border-2 flex-shrink-0 flex items-center justify-center" style={{ borderColor: 'rgba(0,0,0,0.2)' }}>
                        <i className="ti ti-clock-off" style={{ fontSize: 11, color: 'var(--family-text2)' }} />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-sans font-medium line-clamp-2" style={{ color: 'var(--family-text2)' }}>{t.title}</p>
                        <p className="text-[10px] font-sans" style={{ color: 'var(--family-text3)' }}>Abgelaufen · bis {t.due_time} Uhr</p>
                      </div>
                      <span className="text-xs font-sans font-semibold flex items-center gap-1 flex-shrink-0" style={{ color: 'var(--family-text3)' }}>
                        <i className="ti ti-star" style={{ fontSize: 9, color: '#c9a020' }} /> +{t.points}
                      </span>
                    </div>
                  );
                }

                if (locked) {
                  return (
                    <div key={t.id}
                      className="flex items-center gap-3 rounded-xl px-4 py-3"
                      style={{ background: 'var(--family-surface2)', border: '0.5px solid var(--family-line)', opacity: 0.5 }}>
                      <div className="w-6 h-6 rounded-full border-2 flex-shrink-0 flex items-center justify-center" style={{ borderColor: `${user.color}60` }}>
                        <i className="ti ti-lock" style={{ fontSize: 11, color: `${user.color}80` }} />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-sans font-medium line-clamp-2" style={{ color: 'var(--family-text2)' }}>{t.title}</p>
                        <p className="text-[10px] font-sans flex items-center gap-1.5" style={{ color: 'var(--family-text3)' }}>
                          ab {t.available_from} Uhr
                          {deadlineLabel && (
                            <span className="inline-flex items-center gap-0.5" style={{ color: 'var(--family-warning-text)' }}>
                              <i className="ti ti-clock-exclamation" style={{ fontSize: 10 }} />{deadlineLabel}
                            </span>
                          )}
                        </p>
                      </div>
                      <span className="text-xs font-sans font-semibold flex items-center gap-1 flex-shrink-0" style={{ color: `${user.color}80` }}>
                        <i className="ti ti-star" style={{ fontSize: 9, color: '#c9a020' }} /> +{t.points}
                      </span>
                    </div>
                  );
                }

                return (
                  <button key={t.id} onClick={() => handleComplete(t.id)}
                    disabled={!isNfcUnlocked}
                    className="w-full flex items-center gap-3 rounded-xl px-4 py-3 text-left transition-all active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed"
                    style={{ background: 'var(--family-surface2)', border: '0.5px solid var(--family-line)' }}>
                    <div className="w-6 h-6 rounded-full border-2 flex-shrink-0" style={{ borderColor: user.color }} />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5">
                        <p className="text-sm font-sans font-medium line-clamp-2" style={{ color: 'var(--family-text)' }}>{t.title}</p>
                        {t.requires_approval && (
                          <i className="ti ti-eye" style={{ fontSize: 13, color: 'var(--family-text3)', flexShrink: 0 }} title="Wird geprüft" />
                        )}
                      </div>
                      {(timeLabel || deadlineLabel) && (
                        <p className="text-[10px] font-sans flex items-center gap-1.5 mt-0.5" style={{ color: 'var(--family-text3)' }}>
                          {timeLabel}
                          {deadlineLabel && (
                            <span className="inline-flex items-center gap-0.5" style={{ color: 'var(--family-warning-text)' }}>
                              <i className="ti ti-clock-exclamation" style={{ fontSize: 10 }} />{deadlineLabel}
                            </span>
                          )}
                        </p>
                      )}
                    </div>
                    <span className="text-xs font-sans font-semibold flex items-center gap-1 flex-shrink-0" style={{ color: user.color }}>
                      <i className="ti ti-star" style={{ fontSize: 9, color: '#c9a020' }} /> +{t.points}
                    </span>
                  </button>
                );
              })}

              {/* Pending approval tasks — yellow state, not clickable */}
              {pendingApproval.map(t => (
                <div key={t.id}
                  className="flex items-center gap-3 rounded-xl px-4 py-3"
                  style={{ background: 'var(--family-warm)', border: '0.5px solid #fbbf2440' }}>
                  <div className="w-6 h-6 rounded-full flex items-center justify-center flex-shrink-0"
                    style={{ background: 'var(--family-warm-strong)', border: '2px solid #f59e0b' }}>
                    <i className="ti ti-clock" style={{ fontSize: 12, color: 'var(--family-warning-text)' }} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-sans font-medium line-clamp-2" style={{ color: 'var(--family-text)' }}>{t.title}</p>
                    <p className="text-xs font-sans mt-0.5" style={{ color: 'var(--family-warning-text)' }}>Wartet auf Bestätigung</p>
                  </div>
                  <span className="text-xs font-sans font-semibold flex items-center gap-1 flex-shrink-0" style={{ color: 'var(--family-warning-text)' }}>
                    <i className="ti ti-star" style={{ fontSize: 9, color: '#c9a020' }} /> +{t.points}
                  </span>
                </div>
              ))}

              {/* Done tasks */}
              {doneTasks.map(t => (
                <div key={t.id}
                  className="flex items-center gap-3 rounded-xl px-4 py-3 opacity-60"
                  style={{ background: 'var(--family-good)', border: '0.5px solid #86efac40' }}>
                  <div className="w-6 h-6 rounded-full flex items-center justify-center flex-shrink-0" style={{ background: 'var(--family-good-strong)' }}>
                    <i className="ti ti-check" style={{ fontSize: 14, color: 'var(--family-success-text)' }} />
                  </div>
                  <p className="flex-1 text-sm font-sans line-clamp-1 line-through" style={{ color: 'var(--family-text2)' }}>{t.title}</p>
                  <span className="text-xs font-sans font-semibold flex items-center gap-1 flex-shrink-0" style={{ color: 'var(--family-success-text)' }}>
                    <i className="ti ti-star" style={{ fontSize: 9, color: '#c9a020' }} /> +{t.points}
                  </span>
                </div>
              ))}
            </div>
          </div>

          </>}
          {/* Kalender */}
          {user.role !== 'parent' && Object.keys(eventsByDate).length > 0 && (
            <div className="rounded-2xl p-5" style={{ background: 'var(--family-surface)', border: '0.5px solid var(--family-line)' }}>
              <p className="text-[10px] font-sans font-semibold uppercase tracking-wider mb-3" style={{ color: 'var(--family-text3)' }}>
                <i className="ti ti-calendar" style={{ fontSize: 13, verticalAlign: -1, marginRight: 4 }} />
                Termine
              </p>
              <div className="space-y-4">
                {Object.entries(eventsByDate).sort(([a], [b]) => a.localeCompare(b)).map(([date, evs]) => (
                  <div key={date}>
                    <p className="text-[10px] font-sans font-semibold uppercase tracking-wider mb-2" style={{ color: 'var(--family-text3)' }}>
                      {formatDateLabel(date)}
                    </p>
                    <div className="space-y-1.5">
                      {evs.map(ev => (
                        <div key={ev.id} className="flex items-center gap-3 rounded-xl px-3 py-2.5"
                          style={{ background: `${ev.color ?? '#6366f1'}12`, borderLeft: `3px solid ${ev.color ?? '#6366f1'}` }}>
                          <span className="text-xs font-sans font-medium flex-shrink-0" style={{ color: ev.color ?? '#6366f1', minWidth: 48 }}>
                            {formatEventTime(ev)}
                          </span>
                          <p className="text-sm font-sans font-medium line-clamp-1" style={{ color: 'var(--family-text)' }}>{ev.title}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* RIGHT — Punkte, Streak, Belohnungen */}
        <div className="min-w-0" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>

          {board.shop && user.role === 'child' && <FamilyShop key={userId} profile={userId} birthdate={user.birthdate} scan={scanRevision} />}
          {board.legacyRewards && <>
          {/* Points summary. In the single-column layout the profile header already
              shows the points; the card only stays when it adds the "still possible" note. */}
          <div
            className={'rounded-2xl p-5' + (board.enabled !== false || !tasks.length ? ' hidden min-[1200px]:block' : '')}
            style={{ background: 'var(--family-surface)', border: '0.5px solid var(--family-line)' }}
          >
            <p className="text-[10px] font-sans font-semibold uppercase tracking-wider mb-2" style={{ color: 'var(--family-text3)' }}>
              <i className="ti ti-star" style={{ fontSize: 13, color: '#c9a020', verticalAlign: -1, marginRight: 4 }} />
              Punkte
            </p>
            <p className="text-4xl font-[Georgia]" style={{ color: user.color }}>{user.points}</p>
            <p className="text-xs font-sans mt-1" style={{ color: 'var(--family-text3)' }}>
              {board.enabled !== false ? null : openTasks.length > 0 ? (
                <>Noch {openTasks.reduce((s, t) => s + t.points, 0)} Punkte heute möglich</>
              ) : tasks.length > 0 ? (
                <>Alle Aufgaben erledigt!</>
              ) : null}
            </p>
          </div>

          {board.legacyTasks && <>
          {/* Streak */}
          <div className="rounded-2xl p-5" style={{ background: 'var(--family-surface)', border: '0.5px solid var(--family-line)' }}>
            <p className="text-[10px] font-sans font-semibold uppercase tracking-wider mb-3" style={{ color: 'var(--family-text3)' }}>
              <i className="ti ti-flame" style={{ fontSize: 13, verticalAlign: -1, marginRight: 4 }} />
              Diese Woche
            </p>
            <WeekStreak color={user.color} tasksDone={doneTasks.length} tasksTotal={tasks.length} weekData={weekData} />
          </div>

          </>}
          {/* Belohnungen */}
          <div className="rounded-2xl p-5" style={{ background: 'var(--family-surface)', border: '0.5px solid var(--family-line)' }}>
            <p className="text-[10px] font-sans font-semibold uppercase tracking-wider mb-3" style={{ color: 'var(--family-text3)' }}>
              <i className="ti ti-gift" style={{ fontSize: 13, verticalAlign: -1, marginRight: 4 }} />
              Belohnungen
            </p>

            {rewards.length === 0 && pendingClaims.length === 0 && (
              <div className="text-center py-8 rounded-xl" style={{ background: 'var(--family-surface2)' }}>
                <p className="text-sm font-sans" style={{ color: 'var(--family-text3)' }}>Keine Belohnungen verfügbar</p>
              </div>
            )}

            {/* Two columns while the rewards sit full-width below the tasks. */}
            <div className="grid gap-2 md:grid-cols-2 min-[1200px]:grid-cols-1">
              {/* Rejected today — show briefly so child knows */}
              {rejectedToday.map(c => (
                <div key={c.id} className="flex items-center gap-3 rounded-xl px-4 py-3"
                  style={{ background: 'var(--family-bad)', border: '0.5px solid #fca5a540' }}>
                  <div className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0" style={{ background: 'var(--family-bad-strong)' }}>
                    <i className="ti ti-x" style={{ fontSize: 18, color: 'var(--family-danger)' }} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-sans font-medium line-clamp-1" style={{ color: 'var(--family-danger)' }}>{c.reward_title}</p>
                    <p className="text-xs font-sans mt-0.5" style={{ color: 'var(--family-danger)' }}>
                      Abgelehnt · {c.points_cost} Pkt. zurückgebucht
                    </p>
                  </div>
                </div>
              ))}

              {/* Pending claims — waiting for parent */}
              {pendingClaims.map(c => (
                <div key={c.id} className="flex items-center gap-3 rounded-xl px-4 py-3"
                  style={{ background: 'var(--family-warm)', border: '0.5px solid #fbbf2440' }}>
                  <div className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0" style={{ background: 'var(--family-warm-strong)' }}>
                    <i className="ti ti-clock" style={{ fontSize: 18, color: 'var(--family-warning-text)' }} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-sans font-medium line-clamp-1" style={{ color: 'var(--family-text)' }}>{c.reward_title}</p>
                    <p className="text-xs font-sans mt-0.5" style={{ color: 'var(--family-warning-text)' }}>Wartet auf Eltern · {c.points_cost} Pkt.</p>
                  </div>
                </div>
              ))}

              {/* Affordable rewards */}
              {affordable.map(r => (
                <button key={r.id} onClick={() => handleClaim(r.id)}
                  disabled={!isNfcUnlocked}
                  className="w-full flex items-center gap-3 rounded-xl px-4 py-3 text-left transition-all active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed"
                  style={{ background: 'var(--family-good)', border: '0.5px solid #5cb85c30' }}>
                  <div className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0" style={{ background: 'var(--family-good-strong)' }}>
                    <i className="ti ti-gift" style={{ fontSize: 20, color: 'var(--family-success-text)' }} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-sans font-medium truncate" style={{ color: 'var(--family-text)' }}>{r.title}</p>
                    <p className="text-xs font-sans mt-0.5 flex items-center gap-1" style={{ color: '#5cb85c' }}>
                      <i className="ti ti-star" style={{ fontSize: 9, color: '#c9a020' }} aria-hidden="true" /> {r.effective_cost ?? r.points_cost} Punkte · du hast genug!
                    </p>
                  </div>
                  <span className="text-xs font-sans rounded-full px-3 py-1 font-medium flex-shrink-0" style={{ background: 'var(--family-good-strong)', color: 'var(--family-success-text)' }}>Einlösen</span>
                </button>
              ))}

              {/* Unaffordable rewards */}
              {unaffordable.map(r => (
                <div key={r.id} className="flex items-center gap-3 rounded-xl px-4 py-3"
                  style={{ background: 'var(--family-surface2)', border: '0.5px solid var(--family-line)', opacity: 0.6 }}>
                  <div className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0" style={{ background: 'var(--family-surface2)' }}>
                    <i className="ti ti-lock" style={{ fontSize: 18, color: 'var(--family-text3)' }} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-sans font-medium truncate" style={{ color: 'var(--family-text)' }}>{r.title}</p>
                    <p className="text-xs font-sans mt-0.5" style={{ color: 'var(--family-text3)' }}>
                      Noch {(r.effective_cost ?? r.points_cost) - user.points} Punkte fehlen
                    </p>
                  </div>
                  <span className="text-xs font-sans font-semibold flex-shrink-0 flex items-center gap-1" style={{ color: 'var(--family-text3)' }}>
                    <i className="ti ti-star" style={{ fontSize: 9, color: '#c9a020' }} /> {r.effective_cost ?? r.points_cost}
                  </span>
                </div>
              ))}
            </div>
          </div>
          </>}
        </div>
      </div>
    </div>
  );
}
