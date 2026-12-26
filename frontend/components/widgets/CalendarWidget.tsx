'use client';

import Link from 'next/link';
import { useClientDateStr } from '@/hooks/useClientDate';
import { planCalendarDay, startsIn, type DayEvent } from './dayPlan';

interface CalendarWidgetProps {
  events?: DayEvent[];
  degraded?: boolean;
  fetched_at?: string;
  loading?: boolean;
  /** Re-render trigger from the dashboard clock (HH:MM). */
  clock?: string;
  /** Injected for tests; defaults to the current time. */
  now?: Date;
}

const MAX_TOMORROW = 3;
const card = { background: 'var(--family-surface)', border: '0.5px solid var(--family-border)' };

function isStale(fetchedAt?: string, maxAgeMs = 10 * 60 * 1000): boolean {
  if (!fetchedAt) return false;
  return Date.now() - new Date(fetchedAt).getTime() > maxAgeMs;
}

const time = (iso: string) => new Date(iso).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });

export function Freshness({ fetched_at, degraded, stale }: { fetched_at?: string; degraded?: boolean; stale: boolean }) {
  if (!stale && !degraded) return null;
  return (
    <span className="flex items-center gap-1.5 text-[10px] font-sans" style={{ color: 'var(--family-text3)' }}>
      <span
        style={{ width: 6, height: 6, borderRadius: '50%', background: stale ? '#e0a020' : '#3a9a6e', display: 'inline-block' }}
      />
      {!fetched_at ? 'nicht verfügbar' : stale ? `möglicherweise veraltet · ${time(fetched_at)}` : 'aktuell'}
    </span>
  );
}

export default function CalendarWidget({ events = [], degraded, fetched_at, loading, now: fixedNow }: CalendarWidgetProps) {
  const todayStr = useClientDateStr();

  if (loading || !todayStr) {
    return (
      <div className="rounded-2xl p-4 flex-shrink-0" style={{ ...card, height: 120 }} aria-busy="true">
        <div style={{ background: 'var(--family-surface3)', borderRadius: 4, height: 10, width: 70, marginBottom: 14 }} />
        <div style={{ background: 'var(--family-surface3)', borderRadius: 8, height: 40 }} />
      </div>
    );
  }

  const now = fixedNow ?? new Date();
  const stale = degraded || isStale(fetched_at, 10 * 60_000);
  const day = planCalendarDay(events, todayStr, now);
  const nothingToday = !day.allDay.length && !day.upcoming.length;
  const tomorrow = day.tomorrow.slice(0, MAX_TOMORROW);

  return (
    // Height follows the content; only a long day scrolls inside the card.
    <section
      aria-label="Termine heute"
      className="rounded-2xl flex flex-col"
      style={{
        ...card,
        padding: '12px 16px',
        flex: '0 1 auto',
        // Never squeeze below the next event (plus the all-day line).
        minHeight: day.upcoming.length ? (day.allDay.length ? 140 : 104) : 0,
        overflow: 'hidden',
      }}
    >
      <div className="flex items-center justify-between mb-1.5 flex-shrink-0">
        <Link href="/calendar" className="text-[10px] font-sans font-semibold uppercase tracking-wider" style={{ color: 'var(--family-text3)' }}>
          Unser Tag
          {day.past > 0 && <span className="normal-case tracking-normal font-normal"> · {day.past} vorbei</span>}
        </Link>
        <Freshness fetched_at={fetched_at} degraded={degraded} stale={stale} />
      </div>

      <div className="min-h-0 overflow-y-auto hide-scrollbar space-y-1.5">
        {day.allDay.length > 0 && (
          <div className="flex flex-wrap gap-1.5" aria-label="Ganztägig">
            {day.allDay.map((e) => (
              <span
                key={e.id}
                className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[13px] font-sans font-medium max-w-full"
                style={{ background: (e.color ?? '#6366f1') + '18', color: 'var(--family-text)' }}
              >
                <span style={{ width: 7, height: 7, borderRadius: '50%', background: e.color ?? '#6366f1', flexShrink: 0 }} />
                <span className="truncate">{e.title}</span>
              </span>
            ))}
          </div>
        )}

        {day.upcoming.map((e) => {
          const next = e.id === day.nextId;
          const color = e.color ?? '#6366f1';
          const hint = next ? (day.running ? 'Läuft gerade' : startsIn(e.start, now)) : undefined;
          return (
            <div
              key={e.id}
              data-next={next || undefined}
              className="flex items-center gap-3"
              style={{
                padding: next ? '8px 12px' : '4px 12px',
                borderLeft: `3px solid ${color}`,
                borderRadius: '0 10px 10px 0',
                background: next ? 'var(--family-surface2, #f5f2ee)' : 'transparent',
              }}
            >
              <span
                className="font-sans tabular-nums flex-shrink-0"
                style={{ color: next ? 'var(--family-text)' : 'var(--family-text2)', minWidth: 44, fontSize: next ? 16 : 14, fontWeight: next ? 600 : 400 }}
              >
                {time(e.start)}
              </span>
              <div className="flex-1 min-w-0">
                {next && (
                  <p className="text-[11px] font-sans font-semibold uppercase tracking-wide" style={{ color: '#5f5a54' }}>
                    {'Als Nächstes' + (hint ? ' · ' + hint : '')}
                  </p>
                )}
                <p
                  className="font-sans truncate"
                  style={{ color: 'var(--family-text)', fontSize: next ? 17 : 14, fontWeight: next ? 600 : 500, lineHeight: 1.25 }}
                >
                  {e.title}
                </p>
              </div>
              {e.recurring && <i className="ti ti-repeat flex-shrink-0" style={{ fontSize: 12, color: 'var(--family-text3)' }} aria-hidden="true" />}
            </div>
          );
        })}

        {nothingToday && (
          <p className="text-sm font-sans" style={{ color: 'var(--family-text3)' }}>
            {degraded && !events.length
              ? 'Termine derzeit nicht verfügbar'
              : day.past
                ? 'Heute keine weiteren Termine'
                : 'Heute keine Termine'}
          </p>
        )}

        {tomorrow.length > 0 && (
          <div className="pt-1.5" aria-label="Morgen">
            <p className="text-[10px] font-sans font-semibold uppercase tracking-wider mb-0.5" style={{ color: 'var(--family-text3)' }}>
              Morgen
            </p>
            {tomorrow.map((e) => (
              <p key={e.id} className="flex items-center gap-3 text-[13px] font-sans" style={{ color: 'var(--family-text2)', padding: '1px 0 1px 15px' }}>
                <span className="tabular-nums flex-shrink-0" style={{ minWidth: 44 }}>
                  {e.allDay ? 'Ganzt.' : time(e.start)}
                </span>
                <span className="truncate">{e.title}</span>
              </p>
            ))}
            {day.tomorrow.length > tomorrow.length && (
              <p className="text-[12px] font-sans" style={{ color: 'var(--family-text3)', paddingLeft: 15 }}>
                + {day.tomorrow.length - tomorrow.length} weitere
              </p>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
