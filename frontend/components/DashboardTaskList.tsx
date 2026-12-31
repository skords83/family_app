'use client';
import { useEffect, useRef, useState } from 'react';
import { TaskIcon } from './TaskPresentation';
import { berlinNow, catchupGroups, groupTasks, nextStart } from './taskGroups';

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

export function TaskList({ rows, clock, today, remote }: {
  rows: DailyRow[]; clock: string; today?: string; remote: boolean;
}) {
  const clockToday = berlinNow().today;
  const day = today && today > clockToday ? today : clockToday;
  const groups = groupTasks(rows.map(t => ({ ...t, start: t.available_from, due: t.due_time })), day, clock);
  const catchup = catchupGroups(groups.catchup);
  const catchupAppointments = catchup.reduce((count, group) => count + group.length, 0);
  const first = nextStart(groups.later, day);
  const current = groups.now;
  const tiles = current.length <= 3;
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(100);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => setHeight(Math.floor(entry.contentRect.height)));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const limit = tiles ? current.length : Math.max(1, Math.floor((height - 39) / 31));
  const visible = current.slice(0, limit);
  return (
    <div className="dashboard-task-board">
      <div ref={ref} className="dashboard-current">
        {current.length ? (
          <>
            <div className="dashboard-task-label">Jetzt erledigen</div>
            <div className={tiles ? 'dashboard-task-tiles' : 'dashboard-task-list'} style={tiles ? { gridTemplateColumns: 'repeat(' + visible.length + ', minmax(0,1fr))' } : undefined}>
              {visible.map(t => (
                <div key={t.id} className="dashboard-task" title={t.title}>
                  <TaskIcon title={t.title} size={tiles ? 32 : 23} />
                  <span className="dashboard-task-name">{t.title}</span>
                  {remote ? t.due_time && <small>bis {t.due_time}</small> : <small>{t.points} Pkt.</small>}
                </div>
              ))}
            </div>
            {current.length > visible.length && <div className="dashboard-task-more">+ {current.length - visible.length} weitere aktuelle Aufgaben</div>}
          </>
        ) : (
          <div className="dashboard-empty">
            <span aria-hidden="true">{catchup.length ? '↶' : groups.waiting.length ? '⌛' : '☀'}</span>
            <strong>{catchup.length ? 'Zeit zum Nachholen' : groups.waiting.length ? 'Wartet auf Eltern' : 'Du hast gerade frei!'}</strong>
            {!catchup.length && !groups.waiting.length && first && <small>Nächste Aufgabe ab {first}</small>}
          </div>
        )}
      </div>
      {(catchup.length > 0 || groups.waiting.length > 0 || groups.later.length > 0) && (
        <div className="dashboard-task-summary">
          {catchup.length > 0 && <span>↶ {catchup.length} nachholen{catchupAppointments > catchup.length && ` · ${catchupAppointments} Termine`}</span>}
          {groups.waiting.length > 0 && <span>⌛ {groups.waiting.length} Eltern bestätigen</span>}
          {groups.later.length > 0 && <span>◷ <span>Später · {groups.later.length} {groups.later.length === 1 ? 'Aufgabe' : 'Aufgaben'}</span>{first && ' · ab ' + first}</span>}
        </div>
      )}
    </div>
  );
}
