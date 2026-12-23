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

// Fixed pixel heights so the space plan below is predictable.
const HEADING = 20;
const MORE = 21;
const font = 'clamp(14px,1.08vw,20px)';

type Section = { kind: 'now' | 'catchup' | 'waiting'; title: string; rows: DailyRow[] };

// Decide what fits. Order of priority: current tasks, catch-up, waiting for
// parents, then the one-line "later" summary. Tasks that are over and cannot
// be caught up are not listed here at all (the child page shows them) – they
// still count in the card's progress line, which is computed by the caller.
export function planTaskList(
  sections: Section[],
  laterCount: number,
  height: number,
): {
  rowHeight: number;
  shown: { section: Section; rows: DailyRow[]; heading: boolean }[];
  summary: boolean;
  hidden: number;
} {
  const filled = sections.filter((s) => s.rows.length);
  const total = filled.reduce((n, s) => n + s.rows.length, 0);
  // A single group needs no heading; headings only separate groups.
  const headed = filled.length > 1;
  const headings = headed ? filled.length : 0;
  const summaryWanted = laterCount > 0;
  const lines = total + (summaryWanted ? 1 : 0);
  const rowHeight = Math.min(36, Math.max(25, Math.floor((height - headings * HEADING) / Math.max(1, lines))));
  if (total * rowHeight + headings * HEADING + (summaryWanted ? rowHeight : 0) <= height)
    return {
      rowHeight,
      shown: filled.map((section) => ({ section, rows: section.rows, heading: headed })),
      summary: summaryWanted,
      hidden: 0,
    };

  // Not everything fits: keep one line for "+ N weitere" and, if there is
  // room for at least one current task besides it, the "later" summary.
  const fill = (budget: number) => {
    const out: { section: Section; rows: DailyRow[]; heading: boolean }[] = [];
    // Short on room the top group goes without heading; its rows are bold anyway.
    for (const [i, section] of filled.entries()) {
      const heading = headed && i > 0;
      const cost = heading ? HEADING : 0;
      const n = Math.max(0, Math.min(section.rows.length, Math.floor((budget - cost) / rowHeight)));
      if (!n) break;
      out.push({ section, rows: section.rows.slice(0, n), heading });
      budget -= cost + n * rowHeight;
      if (n < section.rows.length) break;
    }
    return out;
  };
  let summary = summaryWanted;
  let shown = fill(height - MORE - (summary ? rowHeight : 0));
  if (summary && !shown.length && total) {
    summary = false;
    shown = fill(height - MORE);
  }
  const visible = shown.reduce((n, s) => n + s.rows.length, 0);
  return { rowHeight, shown, summary, hidden: total - visible + (summaryWanted && !summary ? laterCount : 0) };
}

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
  const clockToday = berlinNow().today;
  const day = today && today > clockToday ? today : clockToday;
  const groups = groupTasks(
    rows.map((t) => ({ ...t, start: t.available_from, due: t.due_time })),
    day,
    clock,
  );
  const sections: Section[] = [
    { kind: 'now', title: 'Jetzt erledigen', rows: groups.now },
    { kind: 'catchup', title: 'Noch nachholen', rows: groups.catchup },
    { kind: 'waiting', title: 'Eltern bestätigen', rows: groups.waiting },
  ];
  const relevant = groups.now.length + groups.catchup.length + groups.waiting.length;
  const first = nextStart(groups.later, day);

  // Only "later" tasks left: list them individually (locked), as before.
  if (!relevant && groups.later.length) {
    const rowHeight = Math.min(36, Math.max(25, Math.floor(height / groups.later.length)));
    const visible =
      groups.later.length * rowHeight <= height
        ? groups.later
        : groups.later.slice(0, Math.max(0, Math.floor((height - MORE) / rowHeight)));
    return (
      <div ref={ref} className="min-h-0 flex-1 overflow-hidden">
        {visible.map((t) => (
          <Row key={t.id} task={t} height={rowHeight} kind="later" remote={remote} />
        ))}
        {groups.later.length > visible.length && (
          <div className="text-sm font-semibold">+ {groups.later.length - visible.length} weitere</div>
        )}
      </div>
    );
  }

  const plan = planTaskList(sections, groups.later.length, height);
  return (
    <div ref={ref} className="min-h-0 flex-1 overflow-hidden">
      {!relevant && (
        <p className="text-stone-600" style={{ fontSize: font }}>
          Gerade nichts offen
        </p>
      )}
      {plan.shown.map(({ section, rows: list, heading }) => (
        <div key={section.kind} aria-label={section.title} role="group">
          {heading && (
            <div
              className="flex items-end text-xs font-semibold uppercase tracking-wide"
              style={{ height: HEADING, color: section.kind === 'catchup' ? '#834b14' : '#545052' }}
            >
              {section.title}
            </div>
          )}
          {list.map((t) => (
            <Row key={t.id} task={t} height={plan.rowHeight} kind={section.kind} remote={remote} />
          ))}
        </div>
      ))}
      {plan.summary && (
        <div className="flex items-center gap-2" style={{ height: plan.rowHeight, fontSize: font, color: '#545052' }}>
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
      {plan.hidden > 0 && <div className="text-sm font-semibold">+ {plan.hidden} weitere</div>}
    </div>
  );
}

function Row({ task: t, height, kind, remote }: { task: DailyRow; height: number; kind: Kind; remote: boolean }) {
  const now = kind === 'now';
  const label =
    kind === 'waiting'
      ? 'Wartet auf Eltern'
      : kind === 'catchup'
        ? 'Nachholen'
        : kind === 'later'
          ? t.available_from
            ? 'ab ' + t.available_from
            : 'Später'
          : remote
            ? t.due_time && 'bis ' + t.due_time
            : t.points + ' Pkt.';
  return (
    <div
      className={'flex items-center gap-2' + (now ? ' font-semibold' : '')}
      style={{ height, fontSize: font, color: now ? '#1a1814' : kind === 'later' ? '#545052' : '#3a3634' }}
    >
      <TaskIcon title={t.title} />
      <span className="flex-1 truncate" title={t.title}>
        {t.title}
      </span>
      <span
        className="shrink-0 flex items-center gap-1 font-normal"
        style={{ fontSize: '0.88em', color: kind === 'catchup' || t.pending ? '#834b14' : '#545052' }}
      >
        {kind === 'later' && (
          <svg aria-label="Gesperrt" width="15" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
            <rect x="2.5" y="7" width="11" height="8" rx="2" />
            <path d="M5 7V4a3 3 0 016 0v3" />
          </svg>
        )}
        {label}
      </span>
    </div>
  );
}
