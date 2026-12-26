'use client';

import { useClientDateStr } from '@/hooks/useClientDate';

type WasteType = 'bioabfall' | 'restmuell' | 'papier' | 'wertstoff';

interface WasteEvent {
  id: string;
  source: string;
  date: string; // YYYY-MM-DD
  type: WasteType;
  title: string;
  fetched_at: string;
}

interface WasteTodayData {
  active: boolean;
  events: WasteEvent[];
  next: WasteEvent | null;
  fetched_at: string;
}

interface WasteWidgetProps {
  data?: WasteTodayData;
  fetched_at?: string;
  loading?: boolean;
}

const BIN_CONFIG: Record<WasteType, { label: string; bg: string; border: string }> = {
  bioabfall: { label: 'Biotonne',    bg: '#97C459', border: '#3B6D11' },
  restmuell: { label: 'Restmüll',   bg: '#5A5A57', border: '#2C2C2A' },
  papier:    { label: 'Papiertonne', bg: '#378ADD', border: '#0C447C' },
  wertstoff: { label: 'Wertstoff',  bg: '#EF9F27', border: '#854F0B' },
};

function BinIllustration({ type, size = 'md' }: { type: WasteType; size?: 'sm' | 'md' }) {
  const { bg, border } = BIN_CONFIG[type];
  const w = size === 'sm' ? 30 : 52;
  const h = size === 'sm' ? 40 : 68;
  return (
    <div style={{
      width: w, height: h, background: bg,
      borderRadius: '5px 5px 3px 3px',
      position: 'relative', flexShrink: 0,
      border: `2px solid ${border}`,
    }}>
      <div style={{
        position: 'absolute', top: -5, left: 6, right: 6, height: 6,
        background: border, borderRadius: '3px 3px 0 0',
      }} />
      <div style={{
        position: 'absolute', top: 12, left: 5, right: 5, height: 3,
        background: border, borderRadius: 2, opacity: 0.35,
      }} />
    </div>
  );
}

// 26h: Cronjob läuft täglich 03:00, darf also ~26h alt sein
function isStale(fetchedAt?: string, maxAgeMs = 26 * 60 * 60 * 1000): boolean {
  if (!fetchedAt) return false;
  return Date.now() - new Date(fetchedAt).getTime() > maxAgeMs;
}

/** Tage bis zu einem YYYY-MM-DD-Datum */
function daysUntil(dateStr: string, todayStr: string): number {
  const target = new Date(dateStr + 'T00:00:00');
  const today = new Date(todayStr + 'T00:00:00');
  return Math.round((target.getTime() - today.getTime()) / (24 * 60 * 60 * 1000));
}

/** Wochentag des Vortags (= Rausstell-Tag) */
function prepWeekday(collectionDateStr: string): string {
  const d = new Date(collectionDateStr + 'T00:00:00');
  d.setDate(d.getDate() - 1);
  return d.toLocaleDateString('de-DE', { weekday: 'long' });
}

/** Wochentag des Abfuhrtags */
function collectionWeekday(dateStr: string): string {
  return new Date(dateStr + 'T00:00:00').toLocaleDateString('de-DE', { weekday: 'long' });
}

export default function WasteWidget({ data, fetched_at, loading }: WasteWidgetProps) {
  // ✅ Only available client-side — null on the first (server) render
  const todayStr = useClientDateStr();

  // Compact hint: a single line unless the bins have to go out today.
  const card = {
    background: 'var(--family-surface)',
    border: '0.5px solid var(--family-border)',
    borderRadius: 16,
    padding: '10px 16px',
  };

  if (loading) {
    return <div style={{ ...card, height: 44 }} className="animate-pulse" aria-busy="true" />;
  }

  const events = data?.events ?? [];
  if (!data || events.length === 0) {
    return (
      <section aria-label="Müllabfuhr" style={card} className="flex items-center gap-2">
        <i className="ti ti-trash flex-shrink-0" aria-hidden="true" style={{ fontSize: 15, color: 'var(--family-text3)' }} />
        <p className="text-[13px] font-sans" style={{ color: 'var(--family-text3)' }}>Müllabfuhr · keine Termine bekannt</p>
      </section>
    );
  }

  // Render nothing date-dependent until we're on the client
  if (!todayStr) {
    return <div style={{ ...card, height: 44 }} />;
  }

  const stale = isStale(fetched_at ?? data.fetched_at);
  const { active } = data;
  const firstDate = events[0].date;
  const isTodayCollection = firstDate === todayStr;
  const binLabels = events.map(e => BIN_CONFIG[e.type].label);
  const staleNote = stale && (
    <span className="text-[10px] font-sans flex items-center gap-1 flex-shrink-0" style={{ color: 'var(--family-text3)' }}>
      <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#e0a020', display: 'inline-block' }} />
      veraltet
    </span>
  );

  // ── Passiv ──────────────────────────────────────────────────────────────────
  if (!active) {
    const daysToPrep = daysUntil(firstDate, todayStr) - 1;
    const prep = prepWeekday(firstDate);
    const collection = collectionWeekday(firstDate);
    const daysLabel = daysToPrep <= 1 ? '' : `in ${daysToPrep} Tagen`;

    return (
      <section aria-label="Müllabfuhr" style={card} className="flex items-center gap-2.5">
        <span className="flex gap-1 flex-shrink-0" aria-hidden="true">
          {events.map(e => (
            <span key={e.id} style={{ width: 10, height: 10, borderRadius: '50%', background: BIN_CONFIG[e.type].bg, border: `1px solid ${BIN_CONFIG[e.type].border}`, display: 'inline-block' }} />
          ))}
        </span>
        <p className="text-[13px] font-sans flex-1 min-w-0" style={{ color: 'var(--family-text2)' }}>
          <span className="font-medium" style={{ color: 'var(--family-text)' }}>{binLabels.join(' + ')}</span>
          {' · '}{prep} rausstellen · Abfuhr {collection}
        </p>
        {daysLabel && <span className="text-[12px] font-sans flex-shrink-0" style={{ color: 'var(--family-text3)' }}>{daysLabel}</span>}
        {staleNote}
      </section>
    );
  }

  // ── Aktiv ───────────────────────────────────────────────────────────────────
  const actionText = isTodayCollection ? 'Wird heute abgeholt' : 'Heute Abend rausstellen';
  const timeText = `Abholung ${isTodayCollection ? 'heute' : 'morgen'} ab 6:00 Uhr`;

  return (
    <section aria-label="Müllabfuhr" style={{ ...card, padding: '8px 14px', background: '#fffaf0', border: '1px solid #f1d9a8' }}>
      <div className="flex items-center gap-3">
        <div className="flex gap-1.5 flex-shrink-0">
          {events.map(e => (
            <BinIllustration key={e.id} type={e.type} size="sm" />
          ))}
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <p className="font-sans font-semibold"
            style={{ fontSize: events.length > 2 ? 14 : 16, color: 'var(--family-text)', margin: 0, lineHeight: 1.2 }}>
            {binLabels.join(' + ')}
          </p>
          <p className="text-[12px] font-sans" style={{ color: '#854F0B', margin: '1px 0 0', lineHeight: 1.3 }}>
            <strong>{actionText}</strong> · {timeText}
          </p>
        </div>
        {staleNote}
      </div>
    </section>
  );
}
