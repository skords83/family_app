'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useClientDateStr } from '@/hooks/useClientDate';
import { Freshness } from './CalendarWidget';
import { planMeals, type Slot } from './dayPlan';

interface PlannedRecipe {
  id: string;
  date: string;
  slot: Slot;
  recipeName: string | null;
  imageUrl?: string | null;
}

interface MealsWidgetProps {
  byDate?: Record<string, Partial<Record<Slot, PlannedRecipe[]>>>;
  degraded?: boolean;
  fetched_at?: string;
  loading?: boolean;
  /** Re-render trigger from the dashboard clock (HH:MM). */
  clock?: string;
  /** Injected for tests; defaults to the current time. */
  now?: Date;
}

const SLOT_LABELS: Record<Slot, string> = {
  Breakfast: 'Frühstück',
  Lunch: 'Mittag',
  Dinner: 'Abend',
  Snack: 'Snack',
};
const SLOT_ICONS: Record<Slot, { icon: string; color: string }> = {
  Breakfast: { icon: 'ti-sunrise', color: '#e0a020' },
  Lunch: { icon: 'ti-tools-kitchen-2', color: '#378ADD' },
  Dinner: { icon: 'ti-moon-stars', color: '#6366f1' },
  Snack: { icon: 'ti-cookie', color: '#e85d3a' },
};
const card = { background: 'var(--family-surface)', border: '0.5px solid var(--family-border)' };

function isStale(fetchedAt?: string, maxAgeMs = 60 * 60 * 1000): boolean {
  if (!fetchedAt) return false;
  return Date.now() - new Date(fetchedAt).getTime() > maxAgeMs;
}

// The image comes with the plan the dashboard already loaded; only the
// highlighted meal shows it, and a broken image falls back to the slot icon.
function Thumb({ url, slot }: { url?: string | null; slot: Slot }) {
  const [broken, setBroken] = useState(false);
  if (!url || broken)
    return (
      <span className="grid place-items-center rounded-lg flex-shrink-0 bg-white" style={{ width: 34, height: 34 }}>
        <i className={`ti ${SLOT_ICONS[slot].icon}`} aria-hidden="true" style={{ fontSize: 20, color: SLOT_ICONS[slot].color }} />
      </span>
    );
  return (
    <img
      src={url}
      alt=""
      loading="lazy"
      onError={() => setBroken(true)}
      className="rounded-lg object-cover flex-shrink-0"
      style={{ width: 34, height: 34 }}
    />
  );
}

export default function MealsWidget({ byDate = {}, degraded, fetched_at, loading, now: fixedNow }: MealsWidgetProps) {
  // null on server render → kein Hydration-Mismatch
  const todayStr = useClientDateStr();

  if (loading || !todayStr) {
    return (
      <div className="rounded-2xl p-4 flex-shrink-0" style={{ ...card, height: 96 }} aria-busy="true">
        <div className="h-3 rounded w-20 mb-3" style={{ background: '#e8e4de' }} />
        <div className="h-8 rounded" style={{ background: '#e8e4de' }} />
      </div>
    );
  }

  const stale = degraded || isStale(fetched_at, 15 * 60_000);
  const meals = planMeals(byDate[todayStr] ?? {}, fixedNow ?? new Date());

  return (
    <section aria-label="Essen heute" className="rounded-2xl flex-shrink-0" style={{ ...card, padding: '12px 16px' }}>
      <div className="flex items-center justify-between mb-1.5">
        <Link href="/meals" className="text-[10px] font-sans font-semibold uppercase tracking-wider" style={{ color: '#a09d99' }}>
          Essen heute ›
        </Link>
        <Freshness fetched_at={fetched_at} degraded={degraded} stale={stale} />
      </div>

      {meals.length === 0 ? (
        <Link href="/meals" className="block text-sm font-sans" style={{ color: '#8a8680' }}>
          {degraded && !fetched_at ? 'Essensplan nicht verfügbar' : 'Heute nichts geplant'}
        </Link>
      ) : (
        <Link href="/meals" className="block space-y-1">
          {meals.map(({ slot, items, next, past }) => {
            const names = items.map((r) => r.recipeName ?? '–').join(', ');
            return next ? (
              <div
                key={slot}
                data-next
                className="flex items-center gap-2.5 rounded-xl px-2.5 py-1.5"
                style={{ background: 'var(--family-surface2)', borderLeft: `3px solid ${SLOT_ICONS[slot].color}` }}
              >
                <Thumb url={items.find((r) => r.imageUrl)?.imageUrl} slot={slot} />
                <div className="min-w-0 flex-1">
                  <p className="text-[10px] font-sans font-semibold uppercase tracking-wide" style={{ color: '#6b6760' }}>
                    {SLOT_LABELS[slot]}
                  </p>
                  <p className="font-sans font-semibold leading-tight truncate" style={{ color: '#1a1814', fontSize: 16 }} title={names}>
                    {names}
                  </p>
                </div>
              </div>
            ) : (
              <div key={slot} className="flex items-center gap-2 px-2.5 py-0.5" style={{ opacity: past ? 0.5 : 1 }}>
                <i
                  className={`ti ${SLOT_ICONS[slot].icon} flex-shrink-0`}
                  aria-hidden="true"
                  style={{ fontSize: 15, color: SLOT_ICONS[slot].color }}
                />
                <span className="text-[12px] font-sans flex-shrink-0" style={{ color: '#6b6760', minWidth: 58 }}>
                  {SLOT_LABELS[slot]}
                </span>
                <span className="text-[13px] font-sans truncate" style={{ color: '#1a1814' }}>
                  {names}
                </span>
              </div>
            );
          })}
        </Link>
      )}
    </section>
  );
}
