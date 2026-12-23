'use client';
import { useEffect, useRef, useState } from 'react';
import { TaskIcon } from './TaskPresentation';
import { berlinNow, groupTasks, nextStart, type Kind } from './taskGroups';

type TaskInstance = {
  id: string;
  title: string;
  points: number;
  assigned_to: string;
  completed_at: string | null;
  due_time?: string | null;
  available_from?: string | null;
};
export type DailyRow = TaskInstance & { pending?: boolean; date?: string };
export function TaskList({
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
  // Relevant tasks first; tasks whose window has not started collapse into one row.
  const clockToday = berlinNow().today;
  const day = today && today > clockToday ? today : clockToday;
  const groups = groupTasks(
    rows.map((t) => ({ ...t, start: t.available_from, due: t.due_time })),
    day,
    clock,
  );
  const kindOf = new Map<string, Kind>();
  for (const [kind, list] of Object.entries(groups)) for (const t of list) kindOf.set(t.id, kind as Kind);
  const relevant = [...groups.now, ...groups.catchup, ...groups.waiting, ...groups.expired];
  const summarize = relevant.length > 0 && groups.later.length > 0;
  const shown = summarize ? relevant : [...relevant, ...groups.later];
  const entries = shown.length + (summarize ? 1 : 0);
  const rowHeight = Math.min(36, Math.max(25, Math.floor(height / Math.max(1, entries))));
  const fits = entries * rowHeight <= height;
  // Without enough room keep one line for "+ N weitere".
  const visible = fits ? shown : shown.slice(0, Math.max(0, Math.floor((height - 21) / rowHeight)));
  const hidden = shown.length - visible.length + (summarize && !fits ? groups.later.length : 0);
  const first = nextStart(groups.later, day);
  const status = (t: DailyRow) => {
    const kind = kindOf.get(t.id);
    return kind === 'waiting'
      ? 'Wartet auf Eltern'
      : kind === 'catchup'
        ? 'Nachholen'
        : kind === 'expired'
          ? t.date && t.date < day
            ? 'Verpasst'
            : 'Abgelaufen'
          : kind === 'later'
            ? t.available_from
              ? 'ab ' + t.available_from
              : 'Später'
            : '';
  };
  return (
    <div ref={ref} className="min-h-0 flex-1 overflow-hidden">
      {visible.map((t) => {
        const label = status(t),
          kind = kindOf.get(t.id),
          locked = kind === 'later',
          muted = locked || kind === 'expired';
        return (
          <div
            key={t.id}
            className="flex items-center gap-2"
            style={{
              height: rowHeight,
              fontSize: 'clamp(14px,1.08vw,20px)',
              color: muted ? '#545052' : '#242127',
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
      {summarize && fits && (
        <div
          className="flex items-center gap-2"
          style={{ height: rowHeight, fontSize: 'clamp(14px,1.08vw,20px)', color: '#545052' }}
        >
          <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 6v6l4 2" />
          </svg>
          <span className="flex-1 truncate">
            Später · {groups.later.length} {groups.later.length === 1 ? 'Aufgabe' : 'Aufgaben'}
          </span>
          {first && (
            <span className="shrink-0" style={{ fontSize: '0.88em' }}>
              ab {first}
            </span>
          )}
        </div>
      )}
      {hidden > 0 && <div className="text-sm font-semibold">+ {hidden} weitere</div>}
    </div>
  );
}
