import { TaskIcon } from './TaskPresentation';
import type { Kind } from './taskGroups';

const weekday = new Intl.DateTimeFormat('de-DE', { weekday: 'long', timeZone: 'UTC' });
// "von Montag" reads easier than a date; fall back to the date beyond a week.
function dayLabel(date: string, today: string) {
  const d = Date.parse(date + 'T12:00:00Z');
  const days = Math.round((Date.parse(today + 'T12:00:00Z') - d) / 86_400_000);
  if (days === 1) return 'gestern';
  if (days > 1 && days < 7) return weekday.format(d);
  return date.split('-').reverse().slice(0, 2).join('.') + '.';
}

type Task = {
  title: string;
  date?: string;
  available: boolean;
  pending: boolean;
  blocked: boolean;
  approval?: boolean;
  start?: string | null;
  due: string;
};

const signs = {
  wait: <path d="M5 3h14M5 21h14M7 3v4l10 10v4M17 3v4L7 17v4M8 7h8M9 19h6" />,
  later: (
    <>
      <rect x="4" y="10" width="16" height="11" rx="3" />
      <path d="M7 10V7a5 5 0 0 1 10 0v3M12 14v3" />
    </>
  ),
  check: <path d="m4 12 5 5L20 6" strokeWidth="3.5" />,
  help: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v6m0 4h.01" />
    </>
  ),
  time: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 6v6l4 2" />
    </>
  ),
  scan: (
    <>
      <circle cx="5" cy="12" r="1.5" fill="currentColor" />
      <path d="M9 8a6 6 0 0 1 0 8M13 5a10 10 0 0 1 0 14M17 2a14 14 0 0 1 0 20" />
    </>
  ),
};

function Sign({ name }: { name: keyof typeof signs }) {
  return (
    <svg
      aria-hidden="true"
      width="26"
      height="26"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {signs[name]}
    </svg>
  );
}

export function ChildTaskCard({
  task,
  kind,
  now,
  today,
  unlocked,
  busy,
  onDone,
}: {
  task: Task;
  kind: Kind;
  now: string;
  today: string;
  unlocked: boolean;
  busy: boolean;
  onDone: () => void;
}) {
  // Catch-up tasks also respect today's start time on the server.
  const later = kind === 'later' || (kind === 'catchup' && !!task.start && now < task.start);
  // Only the server can enable the action. Local times explain unavailable tasks.
  const state = task.blocked
    ? 'help'
    : task.pending
      ? 'wait'
      : unlocked && task.available
        ? 'check'
        : kind === 'expired'
          ? 'time'
          : later
            ? 'later'
            : !unlocked
              ? 'scan'
              : 'help';
  const labels = {
    help: 'Eltern fragen',
    wait: 'Wartet auf Eltern',
    check: 'Erledigt',
    time: 'Zeit vorbei',
    later: task.start ? 'Ab ' + task.start : 'Später',
    scan: 'Figur auflegen',
  };
  const past = !!task.date && task.date < today;
  const details =
    state === 'wait'
      ? 'Du bist fertig'
      : state === 'help'
        ? 'Bitte gemeinsam prüfen'
        : kind === 'catchup'
          ? 'Nachholen' + (task.date ? ' · von ' + dayLabel(task.date, today) : '')
          : state === 'time'
            ? past
              ? 'Nicht mehr möglich · von ' + dayLabel(task.date!, today)
              : 'Bis ' + task.due
            : [task.start && state !== 'later' && 'ab ' + task.start, task.due && 'bis ' + task.due]
                .filter(Boolean)
                .join(' · ');
  const tone =
    state === 'check'
      ? 'bg-family-good border-emerald-200 text-family-success'
      : state === 'wait' || state === 'help'
        ? 'bg-family-warm border-amber-200 text-family-warning'
        : state === 'scan'
          ? 'bg-sky-50 border-sky-200 text-sky-900'
          : 'bg-family-surface2 border-family-border text-family-text2';
  return (
    <div className={'flex items-center gap-2 sm:gap-3 rounded-2xl border p-2 sm:p-3 ' + tone}>
      <span className="grid place-items-center shrink-0 rounded-xl bg-family-surface w-12 h-12 sm:w-14 sm:h-14">
        <TaskIcon title={task.title} size={40} />
      </span>
      <div className="flex-1 min-w-0 [overflow-wrap:anywhere]">
        <strong className="block leading-tight text-base sm:text-lg text-stone-900">{task.title}</strong>
        <div className="text-sm leading-snug">
          {details}
          {task.approval && ['check', 'scan', 'later'].includes(state) && (
            <span>{details && ' · '}Eltern bestätigen</span>
          )}
        </div>
      </div>
      {state === 'check' ? (
        <button
          type="button"
          aria-label={task.title + ' als erledigt markieren'}
          disabled={busy}
          onClick={onDone}
          className="flex flex-col items-center justify-center shrink-0 rounded-xl min-h-[60px] w-20 sm:w-28 bg-emerald-700 active:bg-emerald-900 text-white font-bold text-sm disabled:opacity-50"
        >
          <Sign name="check" />
          Erledigt
        </button>
      ) : (
        <span className="flex flex-col items-center shrink-0 text-center gap-1 w-20 sm:w-28 text-xs sm:text-sm font-semibold leading-tight">
          <Sign name={state} />
          {labels[state]}
        </span>
      )}
    </div>
  );
}
