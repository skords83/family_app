// iCalendar parsing and recurrence expansion for the CalDAV widget.
//
// Why not node-ical for this: node-ical 0.17 resolves floating times and
// VALUE=DATE values against the *process* timezone and builds its RRule with
// the UTC wall time labelled as the event TZID. Under TZ=UTC every weekly
// occurrence of a Europe/Berlin series is shifted by one hour, so EXDATE and
// RECURRENCE-ID (incl. STATUS:CANCELLED) no longer match and cancelled lessons
// stay visible. The result of everything here depends only on the input and the
// explicit HOME_TZ, never on process.env.TZ.
//
// Approach: every DATE-TIME is kept as what the calendar says (UTC instant,
// wall time + TZID, or date). Recurrences are expanded in wall time ("floating",
// rrule without tzid works on UTC fields only) and each occurrence is then
// converted to an instant in the series timezone. Exceptions are matched by
// instant, by the raw-UTC instant for UTC series and by calendar day for
// date-valued EXDATE/RECURRENCE-ID.
import { RRule } from 'rrule';

export const HOME_TZ = 'Europe/Berlin';
const DAY = 86_400_000;

export type ICalTime =
  | { kind: 'date'; day: number } // midnight of that date as UTC ms (floating)
  | { kind: 'utc'; at: number }
  | { kind: 'local'; wall: number; tz: string };

interface Prop {
  name: string;
  params: Record<string, string>;
  value: string;
}

class RawEvent {
  constructor(readonly props: Prop[]) {}
  get(name: string) {
    return this.props.find(p => p.name === name);
  }
  all(name: string) {
    return this.props.filter(p => p.name === name);
  }
  text(name: string) {
    const p = this.get(name);
    return p ? unescapeText(p.value) : undefined;
  }
}

export interface ExpandedEvent {
  uid: string;
  start: number;
  end: number;
  allDay: boolean;
  title: string;
  recurring: boolean;
}

// ─── XML / text decoding ────────────────────────────────────────────────────

const NAMED: Record<string, string> = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|quot|apos|amp);/gi, (_, e: string) => {
    if (e[0] !== '#') return NAMED[e.toLowerCase()];
    const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return String.fromCodePoint(code);
  });
}

/** Text content of an XML element: CDATA kept verbatim, entities (e.g. SabreDAV's &#13;) decoded. */
export function decodeXmlText(s: string): string {
  return s
    .split(/(<!\[CDATA\[[\s\S]*?\]\]>)/)
    .map(part => (part.startsWith('<![CDATA[') ? part.slice(9, -3) : decodeEntities(part)))
    .join('');
}

function unescapeText(v: string): string {
  return v.replace(/\\([nN,;\\])/g, (_, c: string) => (c === 'n' || c === 'N' ? ' ' : c));
}

// ─── Content lines ──────────────────────────────────────────────────────────

function parseLine(line: string): Prop | undefined {
  let quoted = false;
  let colon = -1;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') quoted = !quoted;
    else if (c === ':' && !quoted) {
      colon = i;
      break;
    }
  }
  if (colon < 0) return undefined;
  const head = line.slice(0, colon);
  const parts: string[] = [];
  quoted = false;
  let cur = '';
  for (const c of head) {
    if (c === '"') quoted = !quoted;
    if (c === ';' && !quoted) {
      parts.push(cur);
      cur = '';
    } else cur += c;
  }
  parts.push(cur);
  const params: Record<string, string> = {};
  for (const p of parts.slice(1)) {
    const eq = p.indexOf('=');
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, '');
  }
  return { name: parts[0].toUpperCase(), params, value: line.slice(colon + 1) };
}

/** All VEVENT components (nested VALARM etc. skipped). */
export function parseVEvents(ics: string): RawEvent[] {
  const lines = ics.replace(/\r\n|\r/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  const events: RawEvent[] = [];
  const stack: string[] = [];
  let current: Prop[] | undefined;
  for (const raw of lines) {
    if (!raw.trim()) continue;
    const prop = parseLine(raw);
    if (!prop) continue;
    if (prop.name === 'BEGIN') {
      const comp = prop.value.trim().toUpperCase();
      stack.push(comp);
      if (comp === 'VEVENT' && stack.length >= 1) current = [];
      continue;
    }
    if (prop.name === 'END') {
      const comp = stack.pop();
      if (comp === 'VEVENT' && current) {
        events.push(new RawEvent(current));
        current = undefined;
      }
      continue;
    }
    if (current && stack[stack.length - 1] === 'VEVENT') current.push(prop);
  }
  return events;
}

// ─── Time zones ─────────────────────────────────────────────────────────────

const formats = new Map<string, Intl.DateTimeFormat | null>();
function formatFor(tz: string): Intl.DateTimeFormat | null {
  if (!formats.has(tz)) {
    try {
      formats.set(
        tz,
        new Intl.DateTimeFormat('en-US', {
          timeZone: tz,
          hourCycle: 'h23',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }),
      );
    } catch {
      formats.set(tz, null);
    }
  }
  return formats.get(tz)!;
}

// Outlook/Exchange write Windows zone names.
const WINDOWS_TZ: Record<string, string> = {
  'W. Europe Standard Time': 'Europe/Berlin',
  'Central Europe Standard Time': 'Europe/Budapest',
  'Romance Standard Time': 'Europe/Paris',
  'GMT Standard Time': 'Europe/London',
  UTC: 'UTC',
};

export function resolveTz(tzid: string | undefined): string {
  if (!tzid) return HOME_TZ;
  if (formatFor(tzid)) return tzid;
  if (WINDOWS_TZ[tzid]) return WINDOWS_TZ[tzid];
  // e.g. "/freeassociation.sourceforge.net/Tzfile/Europe/Berlin"
  const m = /([A-Za-z_]+\/[A-Za-z_+-]+)$/.exec(tzid);
  if (m && formatFor(m[1])) return m[1];
  return HOME_TZ;
}

/** Offset (ms) of `tz` at instant `at`: wall time = at + offset. */
export function offsetAt(at: number, tz: string): number {
  const fmt = formatFor(tz);
  if (!fmt) return 0;
  const second = Math.floor(at / 1000) * 1000;
  const parts = fmt.formatToParts(new Date(second));
  const get = (t: string) => Number(parts.find(p => p.type === t)?.value ?? 0);
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - second;
}

export function instantToWall(at: number, tz: string): number {
  return at + offsetAt(at, tz);
}

export function wallToInstant(wall: number, tz: string): number {
  const guess = wall - offsetAt(wall, tz);
  return wall - offsetAt(guess, tz);
}

/** Calendar day (floating midnight ms) of an instant in the home timezone. */
export function homeDay(at: number): number {
  return Math.floor(instantToWall(at, HOME_TZ) / DAY) * DAY;
}

// ─── Values ─────────────────────────────────────────────────────────────────

export function parseTimes(p: Prop | undefined): ICalTime[] {
  if (!p) return [];
  const out: ICalTime[] = [];
  for (const v of p.value.split(',')) {
    const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/i.exec(v.trim());
    if (!m) continue;
    const [y, mo, d] = [Number(m[1]), Number(m[2]) - 1, Number(m[3])];
    if (p.params.VALUE === 'DATE' || m[4] === undefined) {
      out.push({ kind: 'date', day: Date.UTC(y, mo, d) });
      continue;
    }
    const wall = Date.UTC(y, mo, d, Number(m[4]), Number(m[5]), Number(m[6] ?? 0));
    if (m[7]) out.push({ kind: 'utc', at: wall });
    // Floating times (no TZID, no Z) are meant in the family's local time.
    else out.push({ kind: 'local', wall, tz: resolveTz(p.params.TZID) });
  }
  return out;
}

export function instantOf(t: ICalTime): number {
  if (t.kind === 'date') return wallToInstant(t.day, HOME_TZ);
  if (t.kind === 'utc') return t.at;
  return wallToInstant(t.wall, t.tz);
}

// RFC-5545 erlaubt statt DTEND ein DURATION-Property (z.B. "PT30M").
export function parseISODuration(iso: string): number {
  const match = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(iso.trim());
  if (!match) return 0;
  const [, sign, weeks, days, hours, minutes, seconds] = match;
  const ms =
    (Number(weeks ?? 0) * 7 * 24 * 60 * 60 +
      Number(days ?? 0) * 24 * 60 * 60 +
      Number(hours ?? 0) * 60 * 60 +
      Number(minutes ?? 0) * 60 +
      Number(seconds ?? 0)) *
    1000;
  return sign === '-' ? -ms : ms;
}

// ─── Expansion ──────────────────────────────────────────────────────────────

function cancelled(e: RawEvent) {
  return e.get('STATUS')?.value.trim().toUpperCase() === 'CANCELLED';
}

/** Newest copy wins if the same UID/RECURRENCE-ID shows up more than once. */
function newer(a: RawEvent, b: RawEvent): RawEvent {
  const seq = (e: RawEvent) => Number(e.get('SEQUENCE')?.value ?? 0) || 0;
  const stamp = (e: RawEvent) => (e.get('LAST-MODIFIED') ?? e.get('DTSTAMP'))?.value ?? '';
  if (seq(a) !== seq(b)) return seq(a) > seq(b) ? a : b;
  return stamp(b) >= stamp(a) ? b : a;
}

function durationOf(e: RawEvent, start: ICalTime): number {
  const dur = e.get('DURATION');
  if (dur) return parseISODuration(dur.value);
  const end = parseTimes(e.get('DTEND'))[0];
  if (end) {
    if (start.kind === 'date') return end.kind === 'date' ? end.day - start.day : DAY;
    return instantOf(end) - instantOf(start);
  }
  return start.kind === 'date' ? DAY : 0;
}

function allDayEnd(startDay: number, duration: number): number {
  const days = Math.max(1, Math.round(duration / DAY));
  return wallToInstant(startDay + days * DAY, HOME_TZ);
}

function buildRule(value: string, floatStart: number, frameTz: string | undefined): RRule | undefined {
  const untilMatch = /(?:^|;)UNTIL=([^;]+)/i.exec(value);
  const options = RRule.parseString(value.replace(/(^|;)UNTIL=[^;]+/i, '').replace(/^;/, ''));
  let until: number | undefined;
  if (untilMatch) {
    const t = parseTimes({ name: 'UNTIL', params: {}, value: untilMatch[1] })[0];
    if (t?.kind === 'date') until = t.day + DAY - 1000;
    else if (t?.kind === 'utc') until = frameTz ? instantToWall(t.at, frameTz) : homeDay(t.at) + DAY - 1000;
    else if (t) until = t.wall;
  }
  return new RRule({ ...options, dtstart: new Date(floatStart), until: until === undefined ? null : new Date(until) });
}

/**
 * Expands all VEVENTs of one calendar into concrete occurrences overlapping [from, to].
 */
export function expandCalendar(ics: string, from: number, to: number): { events: ExpandedEvent[]; invalid: number } {
  type Group = { master?: RawEvent; overrides: Map<string, RawEvent> };
  const groups = new Map<string, Group>();
  let invalid = 0;
  for (const e of parseVEvents(ics)) {
    const uid = e.get('UID')?.value.trim();
    if (!uid || !e.get('DTSTART')) {
      invalid++;
      continue;
    }
    const g: Group = groups.get(uid) ?? { overrides: new Map() };
    groups.set(uid, g);
    const rid = e.get('RECURRENCE-ID');
    if (rid) {
      const key = rid.value.trim();
      const prev = g.overrides.get(key);
      g.overrides.set(key, prev ? newer(prev, e) : e);
    } else g.master = g.master ? newer(g.master, e) : e;
  }

  const events: ExpandedEvent[] = [];
  const inRange = (start: number, end: number) => start <= to && Math.max(end, start) >= from;

  for (const [uid, { master, overrides }] of groups) {
    try {
      events.push(...expandGroup(uid, master, overrides, from, to, inRange));
    } catch (err) {
      invalid++;
      console.warn(`[caldav] Skipping unreadable event ${uid}:`, err);
    }
  }
  return { events, invalid };
}

function overrideEvent(
  uid: string,
  o: RawEvent,
  masterTitle: string | undefined,
  masterDuration: number,
): ExpandedEvent | undefined {
  const start = parseTimes(o.get('DTSTART'))[0];
  if (!start) return undefined;
  const hasEnd = o.get('DTEND') || o.get('DURATION');
  const duration = hasEnd ? durationOf(o, start) : masterDuration;
  const allDay = start.kind === 'date';
  const at = instantOf(start);
  return {
    uid,
    start: at,
    end: allDay ? allDayEnd(start.day, duration) : at + duration,
    allDay,
    title: o.text('SUMMARY') ?? masterTitle ?? '(no title)',
    recurring: true,
  };
}

function expandGroup(
  uid: string,
  master: RawEvent | undefined,
  overrides: Map<string, RawEvent>,
  from: number,
  to: number,
  inRange: (s: number, e: number) => boolean,
): ExpandedEvent[] {
  const out: ExpandedEvent[] = [];

  // Only single instances of a series were shared with us (no master).
  if (!master) {
    for (const o of overrides.values()) {
      if (cancelled(o)) continue;
      const ev = overrideEvent(uid, o, undefined, 0);
      if (ev && inRange(ev.start, ev.end)) out.push(ev);
    }
    return out;
  }
  if (cancelled(master)) return out;

  const start = parseTimes(master.get('DTSTART'))[0];
  if (!start) throw new Error('invalid DTSTART');
  const allDay = start.kind === 'date';
  const title = master.text('SUMMARY') ?? '(no title)';
  const duration = durationOf(master, start);

  // Frame in which the series repeats its wall time. Series stored in UTC
  // ("Z", e.g. "Harfen Unterricht") were created by clients thinking in the
  // family's local time, so they follow Europe/Berlin across DST.
  const frameTz = start.kind === 'local' ? start.tz : start.kind === 'utc' ? HOME_TZ : undefined;
  const floatStart = start.kind === 'date' ? start.day : start.kind === 'local' ? start.wall : instantToWall(start.at, HOME_TZ);
  const toFloat = (t: ICalTime) =>
    t.kind === 'date'
      ? allDay ? t.day : t.day + (floatStart - Math.floor(floatStart / DAY) * DAY)
      : allDay ? homeDay(instantOf(t)) : instantToWall(instantOf(t), frameTz!);

  const rrules = master.all('RRULE');
  const rdates = master.all('RDATE').flatMap(p => parseTimes(p));
  const recurring = rrules.length > 0 || rdates.length > 0 || overrides.size > 0;

  const floats = new Set<number>([floatStart]);
  for (const r of rrules) {
    const rule = buildRule(r.value, floatStart, frameTz);
    for (const d of rule?.between(new Date(from - 2 * DAY), new Date(to + 2 * DAY), true) ?? []) floats.add(d.getTime());
  }
  for (const t of rdates) floats.add(toFloat(t));

  // Exceptions: instants, plus whole days for VALUE=DATE (some clients write
  // EXDATE;VALUE=DATE even for timed series).
  const exAt = new Set<number>();
  const exDay = new Set<number>();
  for (const t of master.all('EXDATE').flatMap(p => parseTimes(p))) {
    if (t.kind === 'date') exDay.add(t.day);
    else if (allDay) exDay.add(homeDay(instantOf(t)));
    else exAt.add(instantOf(t));
  }

  const byAt = new Map<number, RawEvent>();
  const byDay = new Map<number, RawEvent>();
  for (const o of overrides.values()) {
    const rid = parseTimes(o.get('RECURRENCE-ID'))[0];
    if (!rid) continue;
    if (rid.kind === 'date') byDay.set(rid.day, o);
    else if (allDay) byDay.set(homeDay(instantOf(rid)), o);
    else byAt.set(instantOf(rid), o);
  }
  const used = new Set<RawEvent>();

  for (const f of [...floats].sort((a, b) => a - b)) {
    const at = allDay ? wallToInstant(f, HOME_TZ) : wallToInstant(f, frameTz!);
    // UTC series: an exception may carry the plain UTC repetition instead.
    const alt = start.kind === 'utc' ? start.at + (f - floatStart) : undefined;
    const day = allDay ? f : homeDay(at);
    const override =
      byAt.get(at) ?? (alt !== undefined ? byAt.get(alt) : undefined) ?? byDay.get(day);
    if (override) used.add(override);

    if (exAt.has(at) || (alt !== undefined && exAt.has(alt)) || exDay.has(day)) continue;
    if (override) {
      if (cancelled(override)) continue;
      const ev = overrideEvent(uid, override, title, duration);
      if (ev && inRange(ev.start, ev.end)) out.push(ev);
      continue;
    }
    const end = allDay ? allDayEnd(f, duration) : at + duration;
    if (inRange(at, end)) out.push({ uid, start: at, end, allDay, title, recurring });
  }

  // Moved instances whose original slot lies outside the expansion window.
  for (const o of overrides.values()) {
    if (used.has(o) || cancelled(o)) continue;
    const ev = overrideEvent(uid, o, title, duration);
    if (ev && inRange(ev.start, ev.end)) out.push(ev);
  }
  return out;
}
