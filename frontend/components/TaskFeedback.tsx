import { useEffect, useRef, useState } from 'react';
import { Coins, coinsByAge } from './ShopPoints';
import { TaskIcon } from './TaskPresentation';
import type { BoardTask } from '@/hooks/useDonetickBoard';

type Receipt = { title: string; approval?: boolean; points?: number };

export function TaskFeedback({
  receipt,
  rows,
  birthdate,
}: {
  receipt?: Receipt;
  rows: BoardTask[];
  birthdate?: string | null;
}) {
  const [notice, show] = useState<Receipt>();
  const seen = useRef<Set<string> | undefined>(undefined);
  useEffect(() => {
    if (receipt) show(receipt);
  }, [receipt]);
  useEffect(() => {
    // Existing credits on profile entry belong in the list, not in a new notification.
    const known = seen.current;
    const credited = rows.filter((t) => t.completed_at && t.points > 0 && !known?.has(t.id));
    if (!known) seen.current = new Set();
    for (const t of credited) seen.current!.add(t.id);
    if (known && credited.length)
      show({
        title: credited.length === 1 ? credited[0].title : credited.length + ' Aufgaben',
        points: credited.reduce((sum, t) => sum + t.points, 0),
      });
  }, [rows]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => show(undefined), 3500);
    return () => clearTimeout(timer);
  }, [notice]);

  const coins = coinsByAge(birthdate);
  return (
    <div
      role="status"
      aria-atomic="true"
      className="fixed top-4 inset-x-0 z-50 pointer-events-none flex justify-center px-3"
    >
      {notice && (
        <div
          className={
            'flex items-center gap-3 shadow-xl border rounded-2xl max-w-sm ' +
            (coins ? 'p-4 ' : 'px-4 py-3 ') +
            (notice.approval
              ? 'bg-family-warm border-amber-300 text-family-warning'
              : 'bg-family-good border-emerald-300 text-family-success')
          }
        >
          <TaskIcon title={notice.title} size={coins ? 44 : 26} />
          <div className="min-w-0">
            <p className="font-semibold break-words">{notice.title}</p>
            <strong className={coins ? 'text-xl' : 'text-base'}>
              {notice.approval
                ? 'Wartet auf Eltern'
                : notice.points
                  ? '+' + notice.points + (notice.points === 1 ? ' Punkt' : ' Punkte')
                  : 'Erledigt'}
            </strong>
            {coins && !!notice.points && <Coins amount={notice.points} />}
          </div>
          <svg
            aria-hidden="true"
            className="shrink-0"
            width={coins ? 44 : 28}
            height={coins ? 44 : 28}
            viewBox="0 0 24 24"
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            {notice.approval ? (
              <path
                stroke="currentColor"
                strokeWidth="2"
                d="M5 3h14M5 21h14M7 3v4l10 10v4M17 3v4L7 17v4M8 7h8M9 19h6"
              />
            ) : (
              <>
                <circle cx="12" cy="12" r="11" fill="#047857" />
                <path d="M6 12l4 4 8-8" stroke="white" strokeWidth="2.6" />
              </>
            )}
          </svg>
        </div>
      )}
    </div>
  );
}
