import { pool } from '../db/pool';
import { formatDateInAppTz, getTodayInAppTz, getDayOfWeek } from '../utils/date';
import { emitSSE } from '../sse';

export type Break = { start: string; end: string; title: string; kind: 'School' | 'Public' | 'Family' };
type Event = { title: string; start: string; end: string; allDay: boolean };
type Part = { entries: Break[]; updated: string; source?: string };
const cache = new Map<string, Part>();
const failed = new Set<string>();
const prefix = 'school:';
const dayMs = 86400000;
function valid(x: unknown): x is string {
  return (
    typeof x === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(x) &&
    Number.isFinite(Date.parse(x)) &&
    new Date(x).toISOString().slice(0, 10) === x
  );
}
export function shift(day: string, n: number) {
  return new Date(Date.parse(day) + n * dayMs).toISOString().slice(0, 10);
}
export function familyDays(events: Event[]): Break[] {
  const days = new Map<string, Break>();
  for (const e of events) {
    if (e.title.trim().toLowerCase() !== 'schulfrei') continue;
    const from = Date.parse(e.start),
      to = Date.parse(e.end);
    if (!Number.isFinite(from)) continue;
    const start = formatDateInAppTz(new Date(from));
    // All-day DTEND is exclusive. A timed event ending at midnight also excludes the next day.
    const end = !(to > from)
      ? start
      : e.allDay
        ? shift(formatDateInAppTz(new Date(to)), -1)
        : formatDateInAppTz(new Date(to - 1));
    days.set(start + '-' + end, {
      start,
      end: end < start ? start : end,
      title: 'Schulfrei',
      kind: 'Family',
    });
  }
  return [...days.values()];
}
export function decodeHolidays(input: unknown, kind: 'Public' | 'School', year: number): Break[] {
  if (!Array.isArray(input) || !input.length) throw Error('Missing holidays');
  const entries: Break[] = [];
  for (const h of input) {
    if (
      h.type !== kind ||
      !valid(h.startDate) ||
      !valid(h.endDate) ||
      h.endDate < h.startDate ||
      Date.parse(h.endDate) - Date.parse(h.startDate) > 90 * dayMs
    )
      throw Error('Invalid holiday');
    if (!h.nationwide && !h.subdivisions?.some((v: { code: string }) => v.code === 'DE-HH')) continue;
    if (h.temporalScope !== 'FullDay' || h.endDate < year + '-01-01' || h.startDate > year + '-12-31')
      continue;
    const title = h.name?.find((n: { language: string }) => n.language === 'DE')?.text;
    if (typeof title !== 'string' || !title.trim()) throw Error('Invalid holiday name');
    entries.push({ start: h.startDate, end: h.endDate, kind, title });
  }
  if (!entries.length) throw Error('No Hamburg dates');
  return entries;
}
export function isFree(day: string, entries: Break[]) {
  return [0, 6].includes(getDayOfWeek(day)) || entries.some((e) => e.start <= day && e.end >= day);
}
export function pauseTask(
  t: { title: string; date: string | null; pending: boolean },
  entries: Break[],
  keepLunch = false,
) {
  if (t.pending || !t.date) return false;
  if (t.title === 'Schulranzen packen') return isFree(shift(t.date, 1), entries);
  if (t.title === 'Hausaufgaben' || (t.title === 'Brotdose auspacken' && !keepLunch))
    return isFree(t.date, entries);
  return false;
}
export function hint(today: string, entries: Break[]) {
  const hits = entries.filter((e) => e.start <= today && e.end >= today);
  const school = hits.find((e) => e.kind === 'School');
  const tomorrow = shift(today, 1);
  if (isFree(today, entries) && !isFree(tomorrow, entries) && school)
    return school.title + ' · morgen wieder Schule';
  if (school) {
    const count = 1 + (Date.parse(school.end) - Date.parse(today)) / dayMs;
    return school.title + (count > 1 ? ' · noch ' + count + ' Tage' : ' · letzter Tag');
  }
  if (hits.length) return hits.find((e) => e.kind === 'Public')?.title ?? 'Heute schulfrei';
  if (
    isFree(today, entries) &&
    !isFree(tomorrow, entries) &&
    entries.some((e) => e.kind === 'School' && e.end >= shift(today, -2) && e.end < today)
  ) {
    for (let n = 1; n <= 2; n++) {
      const prev = shift(today, -n);
      if (entries.some((e) => e.kind === 'School' && e.end === prev))
        return 'Morgen beginnt wieder die Schule';
      if (!isFree(prev, entries)) break;
    }
  }
  if (entries.some((e) => e.kind === 'Family' && e.start === tomorrow)) return 'Morgen schulfrei';
  return '';
}
export function allBreaks() {
  const unique = new Map<string, Break>();
  for (const part of cache.values())
    for (const e of part.entries) unique.set(e.kind + e.start + e.end + e.title, e);
  return [...unique.values()].sort((a, b) => a.start.localeCompare(b.start));
}
async function storePart(key: string, data: Part) {
  await pool.query(
    `INSERT INTO widget_cache(widget_type,data,fetched_at) VALUES($1,$2,NOW())
 ON CONFLICT(widget_type) DO UPDATE SET data=EXCLUDED.data,fetched_at=NOW()`,
    [prefix + key, JSON.stringify(data)],
  );
  const changed = JSON.stringify(cache.get(key)?.entries) !== JSON.stringify(data.entries);
  cache.set(key, data);
  failed.delete(key);
  if (changed) emitSSE({ type: 'donetick_updated' });
}
export async function saveFamily(source: string, events: Event[]) {
  await storePart('Family', { entries: familyDays(events), source, updated: new Date().toISOString() });
}
export function familyUnavailable() {
  failed.add('Family');
}
let exceptions: string[] = [];
export function keepLunch(child: string) {
  return exceptions.includes(child);
}
export async function setLunchExceptions(ids: string[]) {
  await pool.query(
    `INSERT INTO widget_cache(widget_type,data,fetched_at) VALUES('school-lunch',$1,NOW())
 ON CONFLICT(widget_type) DO UPDATE SET data=EXCLUDED.data,fetched_at=NOW()`,
    [JSON.stringify(ids)],
  );
  exceptions = ids;
  emitSSE({ type: 'donetick_updated' });
}
function sources() {
  const year = Number(getTodayInAppTz().slice(0, 4));
  return [year, year + 1].flatMap((y) =>
    (['School', 'Public'] as const).map((kind) => ({ year: y, kind, key: kind + y })),
  );
}
let running: Promise<void> | undefined;
async function sync(force: boolean) {
  for (const { year, kind, key } of sources()) {
    const saved = cache.get(key);
    if (!force && !failed.has(key) && saved && Date.now() - Date.parse(saved.updated) < 86400000) continue;
    try {
      const url =
        'https://openholidaysapi.org/' +
        kind +
        'Holidays?countryIsoCode=DE&subdivisionCode=DE-HH&languageIsoCode=DE&validFrom=' +
        year +
        '-01-01&validTo=' +
        year +
        '-12-31';
      const r = await fetch(url, {
        headers: { Accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) throw Error('Holiday fetch failed');
      const entries = decodeHolidays(await r.json(), kind, year);
      await storePart(key, { entries, updated: new Date().toISOString() });
    } catch {
      failed.add(key);
    }
  }
}
export function refreshHolidays(force = false) {
  if (!running)
    running = sync(force).finally(() => {
      running = undefined;
    });
  return running;
}
export async function startSchoolDays() {
  const rows = await pool.query(
    "SELECT widget_type,data FROM widget_cache WHERE widget_type LIKE 'school:%' OR widget_type='school-lunch'",
  );
  for (const r of rows.rows) {
    if (r.widget_type === 'school-lunch') exceptions = r.data;
    else if (Array.isArray(r.data?.entries)) cache.set(r.widget_type.slice(prefix.length), r.data);
  }
  void refreshHolidays();
  setInterval(() => void refreshHolidays(), 3600000).unref();
}
export function schoolOverview() {
  const today = getTodayInAppTz();
  const entries = allBreaks();
  return {
    today,
    entries: entries.filter((e) => e.end >= today),
    exceptions,
    family: cache.get('Family')?.source,
    sources: ['Family', ...sources().map((s) => s.key)].map((key) => ({
      key,
      updated: cache.get(key)?.updated,
      failed: failed.has(key),
    })),
    free: isFree(today, entries),
    tomorrowFree: isFree(shift(today, 1), entries),
  };
}
