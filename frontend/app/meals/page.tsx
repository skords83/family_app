'use client';

import { useState, useEffect, useLayoutEffect, useRef } from 'react';
import PageHeader from '@/components/ui/PageHeader';
import { useClientDate } from '@/hooks/useClientDate';
import { nextPlannedMeal } from './meal-times';
import { isNote, mealName, NoteIcon, NOTE_ICON_BG, NOTE_ICON_COLOR, type MealItemType } from './mealItem';
import { Utensils } from 'lucide-react';

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? '';

type Slot = 'Breakfast' | 'Lunch' | 'Dinner' | 'Snack';

interface PlannedRecipe {
  id: string;
  date: string;
  slot: Slot;
  itemType?: MealItemType;
  title?: string | null;
  recipeName: string | null;
  recipeImage: string | null;
  imageUrl: string | null;
  servings: number | null;
  calories: number | null;
  tags?: string[];
}

const SLOT_LABELS: Record<Slot, string> = {
  Breakfast: 'Früh',
  Lunch:     'Mittag',
  Dinner:    'Abend',
  Snack:     'Snack',
};

const SLOT_PILL_STYLE: Record<Slot, { background: string; color: string }> = {
  Breakfast: { background: '#fef9e3', color: '#8a6500' },
  Lunch:     { background: '#fef4e0', color: '#9a6200' },
  Dinner:    { background: '#eef2fb', color: '#2d5a9e' },
  Snack:     { background: '#eef7ee', color: '#2e7a2e' },
};

const SLOT_ORDER: Slot[] = ['Breakfast', 'Lunch', 'Dinner', 'Snack'];

const THUMB_FALLBACK_BG: Record<Slot, string> = {
  Breakfast: '#fef9e3',
  Lunch:     '#fef4e0',
  Dinner:    '#eef2fb',
  Snack:     '#eef7ee',
};
const THUMB_FALLBACK_ICON: Record<Slot, { icon: string; color: string }> = {
  Breakfast: { icon: 'ti-sunrise', color: '#e0a020' },
  Lunch:     { icon: 'ti-tools-kitchen-2', color: '#378ADD' },
  Dinner:    { icon: 'ti-moon-stars', color: '#6366f1' },
  Snack:     { icon: 'ti-cookie', color: 'var(--family-danger)' },
};

function toLocalDateStr(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function shortDay(dateStr: string): string {
  return new Date(dateStr + 'T12:00:00').toLocaleDateString('de-DE', { weekday: 'short' }).toUpperCase();
}
function shortDate(dateStr: string): string {
  return new Date(dateStr + 'T12:00:00').toLocaleDateString('de-DE', { day: 'numeric', month: 'long' });
}
function longDayDate(dateStr: string): string {
  return new Date(dateStr + 'T12:00:00')
    .toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' })
    .toUpperCase();
}

// ── Thumbnail mit Fallback ────────────────────────────────────────────────────
function MealThumb({ imageUrl, slot, note = false }: { imageUrl: string | null; slot: Slot; note?: boolean }) {
  const [err, setErr] = useState(false);
  const show = !note && !!imageUrl && !err;
  return (
    <div style={{
      width: 'var(--today-thumb-size, 48px)', height: 'var(--today-thumb-size, 48px)', borderRadius: 8, flexShrink: 0, overflow: 'hidden',
      background: show ? '#2e2520' : note ? NOTE_ICON_BG : THUMB_FALLBACK_BG[slot],
      color: note ? NOTE_ICON_COLOR : undefined,
      display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 20,
    }}>
      {show ? (
        <img
          src={imageUrl!}
          alt=""
          onError={() => setErr(true)}
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
        />
      ) : note ? (
        <NoteIcon size={20} />
      ) : (
        <i className={`ti ${THUMB_FALLBACK_ICON[slot].icon}`} aria-hidden="true" style={{ color: THUMB_FALLBACK_ICON[slot].color }} />
      )}
    </div>
  );
}

// ── Heute-Block ───────────────────────────────────────────────────────────────
const TODAY_SLOT_LABELS: Record<Slot, string> = {
  Breakfast: 'Frühstück', Lunch: 'Mittagessen', Dinner: 'Abendessen', Snack: 'Snack',
};

function TodayRecipeImage({ recipe, slot }: { recipe: PlannedRecipe; slot: Slot }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (isNote(recipe)) {
    return (
      <div style={{
        width: 'var(--today-image-width, 100%)', height: 'var(--today-image-height, auto)', aspectRatio: '16 / 9', flexShrink: 0, borderRadius: 8,
        background: NOTE_ICON_BG, color: NOTE_ICON_COLOR,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}>
        <NoteIcon size={40} />
      </div>
    );
  }
  return recipe.imageUrl && recipe.imageUrl !== failedUrl ? (
    <img
      src={recipe.imageUrl}
      alt={recipe.recipeName ?? 'Rezeptbild'}
      onError={() => setFailedUrl(recipe.imageUrl)}
      style={{ display: 'block', width: 'var(--today-image-width, 100%)', height: 'var(--today-image-height, auto)', aspectRatio: '16 / 9', flexShrink: 0, objectFit: 'cover', borderRadius: 8 }}
    />
  ) : (
    <div style={{
      width: 'var(--today-image-width, 100%)', height: 'var(--today-image-height, auto)', aspectRatio: '16 / 9', flexShrink: 0, borderRadius: 8,
      background: THUMB_FALLBACK_BG[slot], color: THUMB_FALLBACK_ICON[slot].color,
      display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 40,
    }}>
      <i className={`ti ${THUMB_FALLBACK_ICON[slot].icon}`} aria-hidden="true" />
    </div>
  );
}

function TodayCard({ daySlots, dateStr, localMinutes }: {
  daySlots: Partial<Record<Slot, PlannedRecipe[]>>;
  dateStr: string;
  localMinutes: number;
}) {
  const presentSlots = SLOT_ORDER.filter(s => daySlots[s]?.length);
  const highlightedSlot = nextPlannedMeal(presentSlots, localMinutes);
  const regionRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const region = regionRef.current;
    if (!region || typeof ResizeObserver === 'undefined') return;
    const content = region.firstElementChild as HTMLElement;
    let disposed = false;
    const fit = () => {
      if (disposed || !region.clientHeight) return;
      const count = highlightedSlot ? daySlots[highlightedSlot]?.length ?? 0 : 0;
      if (!count) return;
      // Measure all headings, wrapped names, metadata and compact meals first.
      // Zero-height hero images expose the exact remaining image budget.
      region.dataset.layout = 'stacked';
      region.dataset.spacing = 'normal';
      region.style.removeProperty('--today-thumb-size');
      region.style.setProperty('--today-image-height', '0px');
      const available = () => region.clientHeight -
        parseFloat(getComputedStyle(region).paddingTop) -
        parseFloat(getComputedStyle(region).paddingBottom);
      const budget = () => (available() - content.getBoundingClientRect().height) / count;
      let height = budget();
      if (height < 80) {
        region.dataset.spacing = 'tight';
        height = budget();
      }
      if (height >= 80) {
        // Preserve the original large 16:9 format when there is enough room.
        const naturalHeight = content.clientWidth * 9 / 16;
        region.style.setProperty('--today-image-height', `${Math.floor(Math.min(height, naturalHeight))}px`);
      } else {
        region.dataset.layout = 'compact';
        region.style.setProperty('--today-image-height', '48px');
        if (content.getBoundingClientRect().height > available()) {
          region.style.setProperty('--today-thumb-size', '40px');
          region.style.setProperty('--today-image-height', '40px');
        }
      }
    };
    const observer = new ResizeObserver(fit);
    observer.observe(region);
    document.fonts?.ready.then(fit);
    fit();
    return () => { disposed = true; observer.disconnect(); };
  }, [daySlots, highlightedSlot]);

  return (
    <section aria-label="Heute" style={{
      gridColumn: '1', gridRow: '1 / 3',
      borderRadius: 16, border: '1.5px solid var(--family-accent-text)',
      background: 'var(--family-surface)', overflow: 'hidden',
      display: 'flex', flexDirection: 'column', minHeight: 0,
      // Keep full names readable; retain scrolling as a fallback outside kiosk sizes.
      // 64px sidebar + 2 × 24px page padding; future cards stay unchanged.
      minWidth: 'min(280px, calc(100vw - 112px))',
    }}>
      <h2 style={{
        margin: 0, padding: '12px 14px', flexShrink: 0,
        fontSize: 10, fontWeight: 600, letterSpacing: '0.07em',
        color: 'var(--family-text2)', borderBottom: '0.5px solid var(--family-border)',
        overflowWrap: 'anywhere',
      }}>
        Heute · {longDayDate(dateStr)}
      </h2>
      <div ref={regionRef} className="today-recipes" role="region" aria-label="Gerichte für heute" tabIndex={0} style={{
        flex: 1, minHeight: 0, overflowY: 'auto', padding: 'var(--today-padding, 12px) 14px',
      }}>
        <div>
          {presentSlots.map(slot => {
            const highlighted = slot === highlightedSlot;
            return (
              <section key={slot} aria-label={TODAY_SLOT_LABELS[slot]} aria-current={highlighted ? 'true' : undefined}
                className="today-meal">
                <h3 style={{
                  ...SLOT_PILL_STYLE[slot], display: 'inline-block', margin: '0 0 var(--today-heading-gap, 8px)',
                  padding: '3px 7px', borderRadius: 4, fontSize: 10, fontWeight: 500,
                }}>
                  {TODAY_SLOT_LABELS[slot]}
                </h3>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--today-row-gap, 9px)' }}>
                  {daySlots[slot]!.map(recipe => (
                    <article className={highlighted ? 'today-highlighted' : undefined} key={recipe.id} aria-label={mealName(recipe)} style={{
                      display: 'flex', flexDirection: highlighted ? undefined : 'row',
                      alignItems: highlighted ? 'stretch' : 'flex-start', gap: 'var(--today-recipe-gap, 8px)', minWidth: 0,
                    }}>
                      {highlighted
                        ? <TodayRecipeImage recipe={recipe} slot={slot} />
                        : <MealThumb key={recipe.imageUrl} imageUrl={recipe.imageUrl} slot={slot} note={isNote(recipe)} />}
                      <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                        <div style={{
                          fontSize: highlighted ? 22 : 12, lineHeight: 1.35,
                          fontFamily: highlighted ? 'Georgia, serif' : undefined,
                          color: 'var(--family-text)',
                        }}>
                          {mealName(recipe)}
                        </div>
                        {!isNote(recipe) && (
                          <div style={{ fontSize: 10, color: 'var(--family-text2)', marginTop: 2 }}>
                            {[
                              recipe.servings ? `${recipe.servings} Port.` : null,
                              recipe.calories ? `${recipe.calories} kcal` : null,
                            ].filter(Boolean).join(' · ')}
                          </div>
                        )}
                      </div>
                    </article>
                  ))}
                </div>
              </section>
            );
          })}
          {presentSlots.length === 0 && (
            <p style={{ fontSize: 11, color: 'var(--family-text2)', opacity: 0.5, fontStyle: 'italic' }}>
              Keine Einträge für heute
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

// ── Tages-Kachel ─────────────────────────────────────────────────────────────
function DayCard({ dateStr, daySlots, style }: {
  dateStr: string;
  daySlots: Partial<Record<Slot, PlannedRecipe[]>>;
  style?: React.CSSProperties;
}) {
  const presentSlots = SLOT_ORDER.filter(s => daySlots[s]?.length);
  const entryCount = presentSlots.reduce((count, slot) => count + daySlots[slot]!.length, 0);
  // From three entries on, the tile gets tighter so every entry fits a kiosk
  // tile (1024 × 600): smaller thumbnails and gaps, and the meal label only
  // once per meal. Font sizes stay; one or two entries look as before.
  const compact = entryCount >= 3;

  return (
    <div data-day-tile={dateStr} data-compact={compact ? '' : undefined} style={{
      borderRadius: 16,
      border: '0.5px solid var(--family-border)',
      background: 'var(--family-surface)',
      overflow: 'hidden',
      display: 'flex',
      flexDirection: 'column',
      alignSelf: 'stretch',
      minHeight: 0,
      ...style,
    }}>
      {/* Kopfzeile */}
      <div style={{
        display: 'flex', alignItems: 'baseline', gap: 7,
        padding: '12px 14px 10px',
        borderBottom: '0.5px solid var(--family-border)',
        flexShrink: 0,
      }}>
        <span style={{ fontSize: 10, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.07em', color: 'var(--family-text2)' }}>
          {shortDay(dateStr)}
        </span>
        <span style={{ fontSize: 15, fontWeight: 400, color: 'var(--family-text)', fontFamily: 'Georgia, serif' }}>
          {shortDate(dateStr)}
        </span>
      </div>

      {/* Gerichte mit Thumbnail */}
      <div style={{
        padding: compact ? '6px 14px 8px' : '10px 14px 14px', display: 'flex', flexDirection: 'column', gap: compact ? 4 : 10,
        flex: 1, overflowY: 'auto', justifyContent: 'flex-start',
        ...(compact ? { '--today-thumb-size': '32px' } as React.CSSProperties : {}),
      }}>
        {presentSlots.flatMap(slot => daySlots[slot]!.map((recipe, index) => {
          const showLabel = !compact || index === 0;
          return (
            <div key={recipe.id} data-meal-entry="" style={{ display: 'flex', alignItems: 'center', gap: compact ? 8 : 10 }}>
              <MealThumb imageUrl={recipe.imageUrl} slot={slot} note={isNote(recipe)} />
              <div style={{ flex: 1, minWidth: 0 }}>
                {showLabel && (
                  <div style={{ fontSize: 8, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.07em', color: 'var(--family-text2)', marginBottom: compact ? 1 : 3 }}>
                    {SLOT_LABELS[slot]}
                  </div>
                )}
                <div style={{ fontSize: 13, fontWeight: 400, color: 'var(--family-text)', lineHeight: 1.35, fontFamily: 'Georgia, serif', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                  {mealName(recipe)}
                </div>
                {!isNote(recipe) && (
                  <div style={{ fontSize: 10, color: 'var(--family-text2)', marginTop: 2 }}>
                    {[
                      recipe.servings ? `${recipe.servings} Port.` : null,
                      recipe.calories ? `${recipe.calories} kcal` : null,
                    ].filter(Boolean).join(' · ')}
                  </div>
                )}
              </div>
            </div>
          );
        }))}
        {presentSlots.length === 0 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div style={{ width: 48, height: 48, borderRadius: 8, background: 'var(--family-surface2)', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 18, opacity: 0.4 }}>—</div>
            <p style={{ fontSize: 11, color: 'var(--family-text2)', opacity: 0.4, fontStyle: 'italic' }}>Nicht geplant</p>
          </div>
        )}
        {/* Bei nur einem Gericht die Kachel wie bisher auffüllen */}
        {entryCount === 1 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, opacity: 0.3 }}>
            <div style={{ width: 48, height: 48, borderRadius: 8, background: 'var(--family-surface2)', flexShrink: 0, border: '1.5px dashed var(--family-border-ui)' }} />
            <div>
              <div style={{ fontSize: 8, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.07em', color: 'var(--family-text2)', marginBottom: 4 }}>Weiterer Slot</div>
              <div style={{ fontSize: 12, fontStyle: 'italic', color: 'var(--family-text2)' }}>Nicht geplant</div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ── Hauptseite ────────────────────────────────────────────────────────────────
export default function MealsPage() {
  const [byDate, setByDate] = useState<Record<string, Partial<Record<Slot, PlannedRecipe[]>>>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError]     = useState(false);

  function load() {
    setLoading(true);
    setError(false);
    fetch(`${API_BASE}/api/widgets/meals?range=month`)
      .then(r => r.json())
      .then(data => {
        if (data?.byDate) setByDate(data.byDate);
        else setError(true);
      })
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  }

  useEffect(() => { load(); }, []);

  const now         = useClientDate();
  const today       = now ? toLocalDateStr(now) : '';
  const sortedDates = Object.keys(byDate).filter(d => d >= today).sort().slice(0, 7);
  const todayDate   = sortedDates[0] === today ? today : null;
  const restDates   = sortedDates.filter(d => d !== today).slice(0, 6);

  return (
    <div>
      <PageHeader title="Essensplan" variant="page" />

      <div style={{ padding: '0 24px 24px', width: '100%' }}>

        {/* Refresh */}
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 12 }}>
          <button
            onClick={load}
            style={{
              width: 34, height: 34, borderRadius: 10,
              border: '0.5px solid var(--family-border)',
              background: 'transparent', cursor: 'pointer',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              color: 'var(--family-text2)',
            }}
            title="Aktualisieren"
          >
            <i className="ti ti-refresh" style={{ fontSize: 16 }} />
          </button>
        </div>

        {/* Loading-Skeleton */}
        {loading && (
          <div style={{
            display: 'grid',
            gridTemplateColumns: '1.7fr 1fr 1fr 1fr',
            gridTemplateRows: '1fr 1fr',
            alignItems: 'stretch',
            gap: 8, height: 460,
          }}>
            <div style={{ gridColumn: 1, gridRow: '1 / 3', borderRadius: 16, background: 'var(--family-surface2)' }} />
            {[0,1,2,3,4,5].map(i => (
              <div key={i} style={{ borderRadius: 16, background: 'var(--family-surface2)' }} />
            ))}
          </div>
        )}

        {/* Fehler / leer */}
        {!loading && (error || sortedDates.length === 0) && (
          <div style={{
            borderRadius: 16, padding: 40, textAlign: 'center',
            background: 'var(--family-surface)',
            border: '0.5px solid var(--family-border)',
          }}>
            <Utensils aria-hidden="true" size={32} color="#d8d4cf" style={{ display: 'block', margin: '0 auto 12px' }} />
            <p style={{ fontSize: 14, fontWeight: 500, color: 'var(--family-text)', marginBottom: 6 }}>
              Kein Essensplan verfügbar
            </p>
            <p style={{ fontSize: 12, color: 'var(--family-text2)' }}>
              Norish liefert noch keine Daten für diese Woche.
            </p>
          </div>
        )}

        {/* 4×2 Grid — alle Kinder direkt im Grid, kein Wrapper-Div */}
        {!loading && !error && sortedDates.length > 0 && (
          <div style={{
            display: 'grid',
            gridTemplateColumns: '1.7fr 1fr 1fr 1fr',
            gridTemplateRows: '1fr 1fr',
            gap: 8,
            width: '100%',
            height: 'calc(100vh - 180px)',
            minHeight: 380,
            maxHeight: 520,
          }}>
            {/* Heute: gridColumn/gridRow direkt auf der Komponente */}
            {todayDate ? (
              <TodayCard key={todayDate} daySlots={byDate[todayDate] ?? {}} dateStr={todayDate}
                localMinutes={now!.getHours() * 60 + now!.getMinutes()} />
            ) : (
              <div style={{
                gridColumn: 1, gridRow: '1 / 3',
                borderRadius: 16,
                border: '0.5px solid var(--family-border)',
                background: 'var(--family-surface2)',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
              }}>
                <p style={{ fontSize: 12, color: 'var(--family-text2)', opacity: 0.5, fontStyle: 'italic' }}>
                  Kein Eintrag für heute
                </p>
              </div>
            )}

            {/* Rest-Kacheln: ebenfalls direkt im Grid, gridColumn/Row per style */}
            {restDates.map((date, idx) => {
              const col = (idx % 3) + 2;       // Spalten 2, 3, 4
              const row = idx < 3 ? 1 : 2;     // erste 3 → Zeile 1, nächste 3 → Zeile 2
              return (
                <DayCard
                  key={date}
                  dateStr={date}
                  daySlots={byDate[date] ?? {}}
                  style={{ gridColumn: col, gridRow: row }}
                />
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}