'use client';
import { useState, type ReactNode } from 'react';
import { ChildTaskCard } from './ChildTaskCard';
import { TaskIcon } from './TaskPresentation';
import { catchupGroups, groupTasks, nextStart } from './taskGroups';
import type { BoardTask } from '@/hooks/useDonetickBoard';

export type BoardRow = {
  id: number;
  title: string;
  date: string;
  due: string;
  start?: string | null;
  approval?: boolean;
  pending: boolean;
  available: boolean;
  blocked: boolean;
};

const icons = {
  now: <path d="M12 3l2.6 5.6 6 .7-4.5 4.1 1.2 6L12 16.4 6.7 19.4l1.2-6L3.4 9.3l6-.7z" />,
  catchup: (
    <>
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5M12 7v5l3 2" />
    </>
  ),
  later: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 6v6l4 2" />
    </>
  ),
  done: <path d="m4 12 5 5L20 6" strokeWidth="3" />,
  over: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M8 12h8" />
    </>
  ),
  wait: <path d="M5 3h14M5 21h14M7 3v4l10 10v4M17 3v4L7 17v4" />,
  chevron: <path d="m6 9 6 6 6-6" />,
};

function Icon({ name, size = 24 }: { name: keyof typeof icons; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0"
    >
      {icons[name]}
    </svg>
  );
}

function Heading({ icon, title, count, tone }: { icon: keyof typeof icons; title: string; count: number; tone: string }) {
  return (
    <h4 className={'flex items-center gap-2 font-bold text-lg ' + tone}>
      <Icon name={icon} size={26} />
      <span>{title}</span>
      <span className="ml-auto rounded-full bg-white/80 border px-2.5 text-base tabular-nums" aria-label={count + ' Aufgaben'}>
        {count}
      </span>
    </h4>
  );
}

export function ChildTaskBoard({
  list,
  done,
  today,
  now,
  unlocked,
  busy,
  loaded,
  onDone,
}: {
  list: BoardRow[];
  done: BoardTask[];
  today: string;
  now: string;
  unlocked: boolean;
  busy: boolean;
  loaded: boolean;
  onDone: (row: BoardRow) => void;
}) {
  const [showLater, setShowLater] = useState(false);
  const [showExpired, setShowExpired] = useState(false);
  const [expandedCatchup, setExpandedCatchup] = useState<string[]>([]);
  const groups = groupTasks(list, today, now);
  const catchup = catchupGroups(groups.catchup);
  const first = nextStart(groups.later, today);
  const card = (row: BoardRow, kind: Parameters<typeof ChildTaskCard>[0]['kind']) => (
    <ChildTaskCard
      key={row.id}
      task={row}
      kind={kind}
      now={now}
      today={today}
      unlocked={unlocked}
      busy={busy}
      onDone={() => onDone(row)}
    />
  );
  const finished = groups.waiting.length + done.length;
  let empty: ReactNode = null;
  if (loaded && !groups.now.length)
    empty =
      !list.length && done.length ? (
        <p className="flex items-center gap-2 rounded-2xl bg-family-good border border-emerald-200 p-4 text-lg font-semibold text-family-success">
          <Icon name="now" size={30} /> Alles geschafft für heute!
        </p>
      ) : list.length ? (
        <p className="rounded-2xl bg-family-surface2 border p-3 text-family-text2">Gerade gibt es nichts zu tun.</p>
      ) : (
        <p className="rounded-2xl bg-family-surface2 border p-3 text-family-text2">Heute keine Aufgaben.</p>
      );
  return (
    <div className="space-y-4">
      {groups.now.length > 0 && (
        <section aria-label="Jetzt erledigen" className="space-y-2">
          <Heading icon="now" title="Jetzt erledigen" count={groups.now.length} tone="text-family-success" />
          {groups.now.map((row) => card(row, 'now'))}
        </section>
      )}
      {empty}
      {catchup.length > 0 && (
        <section aria-label="Noch nachholen" className="space-y-2 rounded-2xl bg-family-warm border border-amber-200 p-2 sm:p-3">
          <Heading icon="catchup" title="Noch nachholen" count={catchup.length} tone="text-family-warning" />
          {catchup.map((rows) => {
            const row = rows.find(t => t.available) ?? rows[0];
            const open = expandedCatchup.includes(row.title);
            const others = rows.filter(t => t.id !== row.id);
            return (
              <div key={row.title} className="space-y-1">
                {card(row, 'catchup')}
                {others.length > 0 && <>
                  <button type="button" className="min-h-10 w-full rounded-xl border px-3 text-left text-sm text-family-text2"
                    aria-expanded={open}
                    onClick={() => setExpandedCatchup(old => open ? old.filter(t => t !== row.title) : [...old, row.title])}>
                    {open ? 'Weitere Termine ausblenden' : `Weitere offene Termine: ${others.length}`}
                  </button>
                  {open && <div className="space-y-2 pl-3">{others.map(t => card(t, 'catchup'))}</div>}
                </>}
              </div>
            );
          })}
        </section>
      )}
      {groups.later.length > 0 && (
        <section aria-label="Kommt später" className="space-y-2">
          <Toggle open={showLater} onToggle={() => setShowLater((v) => !v)} icon="later" title="Kommt später" count={groups.later.length}>
            {first ? '· ab ' + first : ''}
          </Toggle>
          {showLater && <div className="space-y-2 opacity-80">{groups.later.map((row) => card(row, 'later'))}</div>}
        </section>
      )}
      {finished > 0 && (
        <section aria-label="Geschafft" className="space-y-1.5 border-t pt-3">
          <Heading icon="done" title="Geschafft!" count={finished} tone="text-family-success" />
          {groups.waiting.map((row) => (
            <p key={row.id} className="flex items-center gap-2 text-family-warning">
              <Icon name="wait" size={20} />
              <TaskIcon title={row.title} />
              <span className="min-w-0 [overflow-wrap:anywhere]">{row.title}</span>
              <span className="ml-auto shrink-0 text-sm font-semibold">Wartet auf Eltern</span>
            </p>
          ))}
          {done.map((t) => (
            <p key={t.id} className="flex items-center gap-2 text-family-success">
              <Icon name="done" size={20} />
              <TaskIcon title={t.title} />
              <span className="min-w-0 [overflow-wrap:anywhere]">{t.title}</span>
              {t.points > 0 && <strong className="ml-auto shrink-0">+{t.points} Pkt.</strong>}
            </p>
          ))}
        </section>
      )}
      {/* Over and not catchable: kept visible for reference, neutral and folded away. */}
      {groups.expired.length > 0 && (
        <section aria-label="Zeit vorbei" className="space-y-2">
          <Toggle
            open={showExpired}
            onToggle={() => setShowExpired((v) => !v)}
            icon="over"
            title="Zeit vorbei"
            count={groups.expired.length}
            quiet
          />
          {showExpired && <div className="space-y-2 opacity-70">{groups.expired.map((row) => card(row, 'expired'))}</div>}
        </section>
      )}
    </div>
  );
}

function Toggle({
  open,
  onToggle,
  icon,
  title,
  count,
  quiet,
  children,
}: {
  open: boolean;
  onToggle: () => void;
  icon: keyof typeof icons;
  title: string;
  count: number;
  quiet?: boolean;
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className={
        'w-full min-h-[56px] flex items-center gap-2 rounded-2xl border px-3 text-left ' +
        (quiet
          ? 'border-stone-200/70 bg-transparent text-family-text3 active:bg-family-surface2'
          : 'border-family-border bg-family-surface2 text-family-text2 active:bg-family-surface2')
      }
    >
      <Icon name={icon} size={26} />
      <span className={quiet ? 'font-semibold text-base' : 'font-bold text-lg'}>{title}</span>
      {children && <span className="text-sm">{children}</span>}
      <span className="ml-auto flex items-center gap-2">
        <span className="rounded-full bg-family-surface border px-2.5 text-base tabular-nums" aria-label={count + ' Aufgaben'}>
          {count}
        </span>
        <span className={open ? 'rotate-180' : ''}>
          <Icon name="chevron" />
        </span>
      </span>
    </button>
  );
}
