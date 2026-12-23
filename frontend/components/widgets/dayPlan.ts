// Pure helpers for the dashboard's left "today" column. No fetching here:
// they only arrange data the dashboard already loads.
import { nextPlannedMeal } from '@/app/meals/meal-times';

export interface DayEvent {
  id: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  color?: string;
  calendarName?: string;
  recurring?: boolean;
}

/** Local YYYY-MM-DD, never toISOString() (UTC offset). */
export function localDate(d: Date): string {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

export function addDays(day: string, n: number): string {
  const d = new Date(day + 'T00:00:00');
  d.setDate(d.getDate() + n);
  return localDate(d);
}

// An all-day event covers [start, end) in calendar days (iCal semantics).
// The exclusive end is midnight in the server's zone; stepping back 12 hours
// lands on the last day whether the server runs in UTC or Berlin time.
function coversDay(e: DayEvent, day: string): boolean {
  const first = localDate(new Date(e.start));
  if (!e.allDay) return first === day;
  const last = e.end ? localDate(new Date(new Date(e.end).getTime() - 12 * 3_600_000)) : first;
  return first <= day && day <= (last < first ? first : last);
}

export type DayPlan = {
  allDay: DayEvent[];
  /** Timed events today that have not ended yet, chronological. */
  upcoming: DayEvent[];
  /** Id of the running or next timed event today. */
  nextId?: string;
  /** Whether nextId is running right now. */
  running: boolean;
  /** Timed events today that are over (not listed, only counted). */
  past: number;
  tomorrow: DayEvent[];
};

export function planCalendarDay(events: DayEvent[], today: string, now: Date): DayPlan {
  const byStart = (a: DayEvent, b: DayEvent) => new Date(a.start).getTime() - new Date(b.start).getTime();
  const tomorrowStr = addDays(today, 1);
  const todays = events.filter((e) => coversDay(e, today));
  const timed = todays.filter((e) => !e.allDay).sort(byStart);
  const upcoming = timed.filter((e) => new Date(e.end).getTime() > now.getTime());
  const next = upcoming[0];
  const tomorrow = events
    .filter((e) => coversDay(e, tomorrowStr))
    .sort((a, b) => (a.allDay === b.allDay ? byStart(a, b) : a.allDay ? -1 : 1));
  return {
    allDay: todays.filter((e) => e.allDay).sort((a, b) => a.title.localeCompare(b.title, 'de')),
    upcoming,
    nextId: next?.id,
    running: !!next && new Date(next.start).getTime() <= now.getTime(),
    past: timed.length - upcoming.length,
    tomorrow,
  };
}

/** "in 25 Min." / "in 2 Std." for the next event; nothing beyond 12 hours. */
export function startsIn(start: string, now: Date): string | undefined {
  const minutes = Math.round((new Date(start).getTime() - now.getTime()) / 60_000);
  if (minutes <= 0) return undefined;
  if (minutes < 60) return 'in ' + minutes + ' Min.';
  if (minutes < 12 * 60) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return 'in ' + h + (m >= 30 ? ',5' : '') + ' Std.';
  }
  return undefined;
}

export type Slot = 'Breakfast' | 'Lunch' | 'Dinner' | 'Snack';
export const SLOT_ORDER: Slot[] = ['Breakfast', 'Lunch', 'Dinner', 'Snack'];

export function planMeals<T>(slots: Partial<Record<Slot, T[]>>, now: Date) {
  const present = SLOT_ORDER.filter((s) => slots[s]?.length);
  const next = nextPlannedMeal(present, now.getHours() * 60 + now.getMinutes());
  const index = next ? present.indexOf(next) : -1;
  return present.map((slot, i) => ({ slot, items: slots[slot]!, next: slot === next, past: i < index }));
}
