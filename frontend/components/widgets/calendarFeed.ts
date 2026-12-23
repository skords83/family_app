import type { DayEvent } from './dayPlan';

export type CalendarState = { events?: DayEvent[]; degraded?: boolean; fetched_at?: string };

/**
 * Maps a /api/widgets/calendar response onto the widget state.
 * - Success: events replace the previous list completely (deleted events disappear).
 * - `stale`: the backend serves its last successful source read; shown as possibly outdated,
 *   with the time of that read (`synced_at`), not the time the cached copy was assembled.
 * - Failure or unusable body: keep the last events, mark them as possibly outdated.
 */
export function calendarFromResponse(previous: CalendarState, body: unknown): CalendarState {
  const b = body as { events?: unknown; error?: unknown; stale?: boolean; degraded?: boolean; synced_at?: string | null; fetched_at?: string } | null;
  if (!b || b.error || !Array.isArray(b.events)) return { ...previous, degraded: true };
  return {
    events: b.events as DayEvent[],
    degraded: !!(b.stale ?? b.degraded),
    fetched_at: b.synced_at ?? b.fetched_at,
  };
}
