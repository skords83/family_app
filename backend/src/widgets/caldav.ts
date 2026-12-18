import { observe, failedRead } from '../lib/systemStatus';
import { formatDateInAppTz } from '../utils/date';
import { saveFamily, familyUnavailable } from '../lib/schoolDays';
import { createHash } from 'node:crypto';
import { requireParentAuth } from '../middleware/auth';
import { emitSSE } from '../sse';
import { Router, Request, Response } from 'express';
import { pool } from '../db/pool';
import * as ical from 'node-ical';
import { RRule } from 'rrule';
import {
  CalendarEventSchema,
  CalendarResponseSchema,
  CalendarCreateInputSchema,
  type CalendarEvent,
  type CalendarMeta,
} from '@family/shared';

export const caldavRouter = Router();

// Cache TTL: 5 Minuten
const CACHE_TTL_MS = 5 * 60 * 1000;

const FALLBACK_COLORS = [
  '#6366f1', '#f59e0b', '#10b981', '#ef4444',
  '#3b82f6', '#8b5cf6', '#ec4899', '#14b8a6',
];

// ICS-Titel können HTML-Entities enthalten (z.B. Nextcloud liefert &amp; statt &)
function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'");
}

// RFC-5545 erlaubt statt DTEND ein DURATION-Property (z.B. "PT30M"). node-ical
// setzt in diesem Fall event.end == event.start (keine Addition der Dauer) und
// legt den rohen ISO-8601-Duration-String separat unter event.duration ab.
function parseISODuration(iso: string): number {
  const match = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(iso);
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

// node-ical parsed TZID-Events falsch: DTSTART;TZID=Europe/Berlin:20260406T110000
// wird zu 2026-04-06T09:00:00Z (zieht den TZ-Offset ab statt ihn zu ignorieren).
// Betrifft neben DTSTART auch RECURRENCE-ID und die DTSTART/DTEND von
// Override-VEVENTs, daher als wiederverwendbare Funktion.
function computeTzOffsetMs(instant: Date, tzid: string | undefined): number {
  if (!tzid) return 0;
  try {
    const fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: tzid,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    });
    const parts = fmt.formatToParts(instant);
    const get = (t: string) => parseInt(parts.find(p => p.type === t)?.value ?? '0', 10);
    const wallAsUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
    return wallAsUtc - instant.getTime();
  } catch {
    return 0;
  }
}

// Baut ein CalendarEvent aus einem RECURRENCE-ID-Override (node-ical liefert
// diese unter event.recurrences[<Originaldatum>] statt als eigenständige
// VEVENTs — siehe Aufrufstelle in parseICSEvents).
// override.start/end sind bereits von node-ical korrekt (TZID-DST-bewusst)
// nach UTC aufgelöst — hier KEINE zusätzliche tzOffsetMs-Korrektur anwenden,
// sonst wird der Termin um eine volle Zeitzonenverschiebung zu spät angezeigt.
function buildOverrideCalendarEvent(
  override: any,
  masterUid: string,
  masterSummary: string | undefined,
  allDay: boolean,
  color: string,
  calendarName: string
): CalendarEvent {
  const overrideStart = new Date(override.start);

  const overrideIsoDuration: string | undefined = override.duration;
  const overrideDuration = overrideIsoDuration
    ? parseISODuration(overrideIsoDuration)
    : override.end
      ? new Date(override.end).getTime() - overrideStart.getTime()
      : 0;

  return CalendarEventSchema.parse({
    id: `${masterUid}-${overrideStart.toISOString()}`,
    title: decodeHtmlEntities(override.summary ?? masterSummary ?? '(no title)'),
    start: overrideStart.toISOString(),
    end: new Date(overrideStart.getTime() + overrideDuration).toISOString(),
    allDay,
    color,
    calendarName,
    recurring: true,
  });
}

export function parseICSEvents(icsData: string, color: string, calendarName: string, weeksAhead = 26): CalendarEvent[] {
  const parsed = ical.sync.parseICS(icsData);
  const events: CalendarEvent[] = [];

  const now = new Date();
  const rangeStart = new Date(now.getTime() - 52 * 7 * 24 * 60 * 60 * 1000);
  const futureLimit = new Date(now.getTime() + weeksAhead * 7 * 24 * 60 * 60 * 1000);

  for (const key of Object.keys(parsed)) {
    const component = parsed[key];
    if (component.type !== 'VEVENT') continue;

    const event = component as ical.VEvent;
    if (!event.start || event.status === 'CANCELLED') continue;

    const originalStart = new Date(event.start);
    // RFC-5545: ein VEVENT hat entweder DTEND oder DURATION, nie beide.
    // node-ical setzt bei DURATION event.end == event.start, daher hat
    // DURATION Vorrang, wenn vorhanden.
    const isoDuration: string | undefined = (event as any).duration;
    const duration = isoDuration
      ? parseISODuration(isoDuration)
      : event.end
        ? new Date(event.end).getTime() - originalStart.getTime()
        : 0;

    const allDay = event.datetype === 'date';
    // RRULE expands DATE at UTC midnight, whereas EXDATE/RECURRENCE-ID
    // may use local midnight. Compare calendar days for date-only series.
    const occurrenceKey = (d: Date) => allDay ? Date.parse(formatDateInAppTz(d)) : d.getTime();

    // node-ical löst DTSTART (und EXDATE/RECURRENCE-ID) korrekt DST-bewusst nach
    // UTC auf. Das eigentliche Problem sitzt in RRULE: rrule.between() wiederholt
    // nur die rohen UTC-Uhrzeit-Felder von DTSTART (reine Tages-Arithmetik) und
    // berücksichtigt keinen Zeitzonenwechsel zwischen DTSTART-Datum und dem
    // jeweiligen Occurrence-Datum. Liegt DTSTART z.B. vor der Sommerzeitumstellung
    // und die Occurrence danach, ist die rohe RRULE-Occurrence um die DST-Differenz
    // (i.d.R. 1h) verschoben. Fix: pro Occurrence die Differenz zwischen dem
    // DTSTART-Offset und dem tatsächlichen Offset an diesem Occurrence-Datum
    // ausgleichen (siehe occOffsetMs weiter unten).
    //
    // Manche Termine (z.B. "Harfen Unterricht") wurden ohne echtes TZID mit
    // reinem UTC-DTSTART ("Z"-Suffix) angelegt — node-ical liefert dafür
    // tz: 'Etc/UTC'. Rechnerisch korrekt hat 'Etc/UTC' nie einen DST-Offset,
    // wodurch obige Korrektur wirkungslos bliebe. Die EXDATE-Einträge solcher
    // Termine zeigen aber, dass client-seitig mit der lokalen Familien-Zeitzone
    // gerechnet wurde (z.B. EXDATE 14:15Z im Sommer bei DTSTART 15:15Z im
    // Winter — beides entspricht 16:15 Europe/Berlin). Ohne echtes TZID wird
    // deshalb auf die Familien-Heimzeitzone zurückgefallen, damit Anzeige und
    // EXDATE-Abgleich der tatsächlich gemeinten lokalen Uhrzeit folgen.
    const HOME_TZID = 'Europe/Berlin';
    const rawTzid: string | undefined = !allDay && (event as any).rrule ? (event.start as any).tz : undefined;
    const tzid = rawTzid && rawTzid !== 'Etc/UTC' && rawTzid !== 'UTC' ? rawTzid : (rawTzid ? HOME_TZID : undefined);
    const tzOffsetMs = computeTzOffsetMs(originalStart, tzid);

    // Wiederkehrende Termine per RRULE expandieren — recurring: true mitliefern
    if ((event as any).rrule) {
      try {
        const rruleObj: RRule = (event as any).rrule;

        const exdates = new Set<number>();
        if ((event as any).exdate) {
          // node-ical liefert exdate als Array-artiges Objekt mit length 0 —
          // die Date-Werte hängen unter benannten (Datums-)Keys statt Indizes,
          // daher liefert Array.isArray() true, aber for..of über das "Array"
          // findet nichts. Object.values() funktioniert für beide Formen.
          // EXDATE wird von node-ical bereits korrekt DST-bewusst aufgelöst
          // (wie DTSTART) — keine zusätzliche Offset-Korrektur nötig. Muss gegen
          // die per-Occurrence korrigierte startDate unten verglichen werden.
          const ex = (event as any).exdate;
          for (const d of Object.values(ex) as unknown[]) {
            if (d instanceof Date) exdates.add(occurrenceKey(d));
          }
        }

        // RECURRENCE-ID-Overrides ("nur dieser Termin"-Bearbeitungen): node-ical
        // liefert sie nicht als eigene VEVENTs, sondern verschachtelt unter
        // event.recurrences[<Originaldatum als YYYY-MM-DD>]. Nach dem
        // Original-Occurrence-Zeitstempel (in ms) indizieren, damit wir sie beim
        // Durchlauf der RRULE-Expansion der jeweils passenden Occurrence
        // zuordnen können — die Master-Zeit wird dann durch die Override-Zeit
        // ersetzt statt zusätzlich stehen zu bleiben.
        // RECURRENCE-ID wird von node-ical ebenfalls bereits korrekt DST-bewusst
        // aufgelöst (wie DTSTART/EXDATE) — keine zusätzliche Offset-Korrektur.
        const overridesByOriginalTime = new Map<number, any>();
        if ((event as any).recurrences) {
          for (const override of Object.values((event as any).recurrences) as any[]) {
            const recurrenceId: Date | undefined = override.recurrenceid;
            if (!(recurrenceId instanceof Date)) continue;
            if (override.status === 'CANCELLED') {
              exdates.add(occurrenceKey(recurrenceId));
              continue;
            }
            overridesByOriginalTime.set(occurrenceKey(recurrenceId), override);
          }
        }
        const handledOverrides = new Set<number>();

        const occurrences = rruleObj.between(rangeStart, futureLimit, true);

        for (const occ of occurrences) {
          // occ trägt noch DTSTARTs DST-Zustand (siehe Kommentar oben) — pro
          // Occurrence auf den tatsächlichen Offset an diesem Datum umrechnen.
          const occOffsetMs = computeTzOffsetMs(occ, tzid);
          const startDate = new Date(occ.getTime() + tzOffsetMs - occOffsetMs);
          // Bei UTC-Serien kann die Ausnahme die ursprüngliche UTC-Zeit
          // oder die an die Berliner Sommerzeit angepasste Zeit verwenden.
          const keyTime = occurrenceKey(startDate);
          if (exdates.has(keyTime) || exdates.has(occ.getTime())) {
            handledOverrides.add(keyTime);
            handledOverrides.add(occ.getTime());
            continue;
          }

          const override = overridesByOriginalTime.get(keyTime);
          if (override) {
            handledOverrides.add(keyTime);
            events.push(buildOverrideCalendarEvent(override, event.uid ?? key, event.summary, allDay, color, calendarName));
            continue;
          }

          const span = allDay ? Math.round(duration / 86400000) * 86400000 : duration;
          const endDate = new Date(startDate.getTime() + span);
          events.push(CalendarEventSchema.parse({
            id: `${event.uid ?? key}-${startDate.toISOString()}`,
            title: decodeHtmlEntities(event.summary ?? '(no title)'),
            start: startDate.toISOString(),
            end: endDate.toISOString(),
            allDay,
            color,
            calendarName,
            recurring: true,
          }));
        }

        // Verwaiste Overrides: die ursprüngliche Occurrence liegt außerhalb des
        // von rruleObj.between() gelieferten Fensters (z.B. Verschiebung um
        // mehrere Wochen nahe der Fenstergrenze), wurde also oben nicht
        // getroffen. Trotzdem anzeigen, sofern die NEUE Zeit im Anzeigefenster liegt.
        for (const [originalTime, override] of overridesByOriginalTime) {
          if (handledOverrides.has(originalTime) || exdates.has(originalTime)) continue;
          const overrideEvent = buildOverrideCalendarEvent(override, event.uid ?? key, event.summary, allDay, color, calendarName);
          const overrideStartMs = new Date(overrideEvent.start).getTime();
          if (overrideStartMs >= rangeStart.getTime() && overrideStartMs <= futureLimit.getTime()) {
            events.push(overrideEvent);
          }
        }
      } catch (err) {
        console.warn(`[caldav] RRULE expansion failed for ${event.uid}:`, err);
        const endDate = new Date(originalStart.getTime() + duration);
        if (originalStart >= rangeStart && originalStart <= futureLimit) {
          events.push(CalendarEventSchema.parse({
            id: event.uid ?? key,
            title: decodeHtmlEntities(event.summary ?? '(no title)'),
            start: originalStart.toISOString(),
            end: endDate.toISOString(),
            allDay,
            color,
            calendarName,
            recurring: true,
          }));
        }
      }
      continue;
    }

    // Einmalige Termine
    const endDate = new Date(originalStart.getTime() + duration);
    if (originalStart > futureLimit || endDate < rangeStart) continue;

    events.push(CalendarEventSchema.parse({
      id: event.uid ?? key,
      title: decodeHtmlEntities(event.summary ?? '(no title)'),
      start: originalStart.toISOString(),
      end: endDate.toISOString(),
      allDay,
      color,
      calendarName,
      recurring: false,
    }));
  }

  return events;
}

// PROPFIND to discover all calendar collections with their color and displayname
async function discoverCalendars(baseUrl: string, auth: string): Promise<CalendarMeta[]> {
  const propfindBody = `<?xml version="1.0" encoding="UTF-8"?>
<D:propfind xmlns:D="DAV:"
            xmlns:C="urn:ietf:params:xml:ns:caldav"
            xmlns:A="http://apple.com/ns/ical/">
  <D:prop>
    <D:resourcetype/>
    <D:displayname/>
    <A:calendar-color/>
  </D:prop>
</D:propfind>`;

  const response = await fetch(baseUrl, {
    method: 'PROPFIND',
    headers: {
      Authorization: `Basic ${auth}`,
      'Content-Type': 'application/xml',
      Depth: '1',
    },
    body: propfindBody,
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok && response.status !== 207) {
    throw new Error(`PROPFIND failed with status ${response.status}`);
  }

  const xml = await response.text();
  const calendars: CalendarMeta[] = [];
  const basePath = new URL(baseUrl).pathname.replace(/\/?$/, '/');

  const calendarBlocks = xml.match(/<D:response[\s\S]*?<\/D:response>/gi) ?? [];

  for (const block of calendarBlocks) {
    if (!block.includes('calendar') || block.includes('schedule-inbox') || block.includes('schedule-outbox')) {
      continue;
    }

    const hrefMatch = block.match(/<D:href[^>]*>([^<]+)<\/D:href>/i);
    if (!hrefMatch) continue;

    const href = hrefMatch[1].trim();
    const hrefPath = href.replace(/\/?$/, '/');
    if (hrefPath === basePath) continue;

    const fullUrl = href.startsWith('http') ? href : `${new URL(baseUrl).origin}${href}`;

    const nameMatch = block.match(/<D:displayname[^>]*>([^<]*)<\/D:displayname>/i);
    const name = nameMatch?.[1]?.trim() || href.split('/').filter(Boolean).pop() || 'Kalender';

    const colorMatch = block.match(/<[^>]*:?calendar-color[^>]*>([^<]+)<\/[^>]*:?calendar-color>/i);
    let color = colorMatch?.[1]?.trim() ?? '';
    if (color.match(/^#[0-9a-fA-F]{8}$/)) {
      color = color.slice(0, 7);
    }
    if (!color.match(/^#[0-9a-fA-F]{6}$/)) {
      color = FALLBACK_COLORS[calendars.length % FALLBACK_COLORS.length];
    }

    calendars.push({ url: fullUrl, color, name });
  }

  return calendars;
}

// REPORT on a single calendar to get raw VEVENT strings + VTIMEZONE blocks
async function fetchCalendarEvents(calendarUrl: string, auth: string): Promise<{ vevents: string[]; vtimezones: string[] }> {
  const reportBody = `<?xml version="1.0" encoding="UTF-8"?>
<C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <D:prop>
    <D:getetag/>
    <C:calendar-data/>
  </D:prop>
  <C:filter>
    <C:comp-filter name="VCALENDAR">
      <C:comp-filter name="VEVENT"/>
    </C:comp-filter>
  </C:filter>
</C:calendar-query>`;

  const response = await fetch(calendarUrl, {
    method: 'REPORT',
    headers: {
      Authorization: `Basic ${auth}`,
      'Content-Type': 'application/xml',
      Depth: '1',
    },
    body: reportBody,
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok && response.status !== 207) throw new Error(`REPORT failed: ${response.status}`);

  const xml = await response.text();
  const vevents: string[] = [];
  const vtimezones: string[] = [];

  const firstCalData = xml.match(/<[^>]*:?calendar-data[^>]*>([\s\S]*?)<\/[^>]*:?calendar-data>/i);
  if (firstCalData?.[1]) {
    const tzMatches = firstCalData[1].match(/BEGIN:VTIMEZONE[\s\S]*?END:VTIMEZONE/g);
    if (tzMatches) vtimezones.push(...tzMatches);
  }

  const calDataMatches = xml.match(/<[^>]*:?calendar-data[^>]*>([\s\S]*?)<\/[^>]*:?calendar-data>/gi) ?? [];

  for (const match of calDataMatches) {
    const innerMatch = match.match(/<[^>]*:?calendar-data[^>]*>([\s\S]*?)<\/[^>]*:?calendar-data>/i);
    if (!innerMatch?.[1]) continue;
    const icsBlock = innerMatch[1].trim();
    const veventMatches = icsBlock.match(/BEGIN:VEVENT[\s\S]*?END:VEVENT/g);
    if (veventMatches) vevents.push(...veventMatches);
  }

  return { vevents, vtimezones };
}

async function getUserColorMap(): Promise<Map<string, string>> {
  const result = await pool.query(`SELECT name, color FROM users WHERE color IS NOT NULL`);
  const map = new Map<string, string>();
  for (const row of result.rows) {
    map.set(row.name.toLowerCase(), row.color);
  }
  return map;
}

function calendarId(cal: CalendarMeta): string {
  return createHash('sha256').update(cal.url.replace(/\/$/, '')).digest('hex');
}

async function getVisibility() {
  const { rows } = await pool.query<{ calendar_id: string; visible: boolean }>(
    'SELECT calendar_id, visible FROM calendar_visibility ORDER BY calendar_id'
  );
  const overrides = new Map(rows.map(row => [row.calendar_id, row.visible]));
  return {
    // Auch ein verspäteter Hintergrundabruf darf keine alte Auswahl zurückbringen.
    cacheKey: createHash('sha256').update('calendar-v2:').update(JSON.stringify(rows)).digest('hex'),
    includes: (cal: CalendarMeta) => overrides.get(calendarId(cal))
      ?? (cal.name.trim().toLowerCase() !== 'oma+opa'),
  };
}

async function listSources() {
  const { CALDAV_URL, CALDAV_USER, CALDAV_PASS } = process.env;
  if (!CALDAV_URL || !CALDAV_USER || !CALDAV_PASS) throw new Error('CalDAV configuration missing');
  return discoverCalendars(CALDAV_URL, Buffer.from(CALDAV_USER + ':' + CALDAV_PASS).toString('base64'));
}

caldavRouter.get('/visibility', requireParentAuth, async (_req: Request, res: Response) => {
  try {
    const [sources, visibility] = await Promise.all([listSources(), getVisibility()]);
    res.json({ calendars: sources.map(cal => ({
      id: calendarId(cal), name: cal.name, color: cal.color, visible: visibility.includes(cal),
    })) });
  } catch (err) {
    console.error('[caldav] Discovery failed', err);
    res.status(503).json({ error: 'Kalender konnten nicht geladen werden.' });
  }
});

caldavRouter.patch('/visibility', requireParentAuth, async (req: Request, res: Response) => {
  const { id, visible } = req.body ?? {};
  if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id) || typeof visible !== 'boolean') {
    return res.status(400).json({ error: 'Ungültige Kalenderauswahl.' });
  }
  try {
    if (!(await listSources()).some(cal => calendarId(cal) === id)) {
      return res.status(404).json({ error: 'Kalender nicht gefunden.' });
    }
    await pool.query(`
      WITH changed AS (
        INSERT INTO calendar_visibility (calendar_id, visible) VALUES ($1, $2)
        ON CONFLICT (calendar_id) DO UPDATE SET visible = EXCLUDED.visible
      )
      DELETE FROM widget_cache WHERE widget_type = 'calendar'
    `, [id, visible]);
    emitSSE({ type: 'config_updated', data: {} });
    void syncFamilyCalendar();
    res.json({ id, visible });
  } catch (err) {
    console.error('[caldav] Visibility update failed', err);
    res.status(503).json({ error: 'Kalenderauswahl konnte nicht gespeichert werden.' });
  }
});

async function fetchCalDAV(visibility: Awaited<ReturnType<typeof getVisibility>>): Promise<CalendarEvent[]> {
  const caldavUrl = process.env.CALDAV_URL;
  const caldavUser = process.env.CALDAV_USER;
  const caldavPass = process.env.CALDAV_PASS;

  if (!caldavUrl || !caldavUser || !caldavPass) {
    throw new Error('CalDAV configuration missing');
  }

  const auth = Buffer.from(`${caldavUser}:${caldavPass}`).toString('base64');

  const [calendars, userColors] = await Promise.all([
    discoverCalendars(caldavUrl, auth),
    getUserColorMap(),
  ]);

  console.log(`Discovered ${calendars.length} calendars:`, calendars.map(c => `${c.name} (${c.color})`));

  if (calendars.length === 0) {
    throw new Error('No calendars found via PROPFIND');
  }

  const selected = calendars.filter(visibility.includes);
  const family = calendars.find(c => c.name.trim().toLowerCase() === 'familie');
  let familyEvents: CalendarEvent[] | undefined;
  let successful = 0;
  const allEvents: CalendarEvent[] = [];

  await Promise.all(
    selected.map(async (cal) => {
      try {
        const { vevents, vtimezones } = await fetchCalendarEvents(cal.url, auth);
        if (vevents.length === 0) {
          if (cal === family) familyEvents = [];
          successful++;
          return;
        }

        const userColor = userColors.get(cal.name.toLowerCase());
        const color = userColor ?? cal.color;

        const tzBlock = vtimezones.length > 0 ? vtimezones.join('\r\n') + '\r\n' : '';
        const icsContent = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Family Organizer//EN\r\n${tzBlock}${vevents.join('\r\n')}\r\nEND:VCALENDAR`;
        const events = parseICSEvents(icsContent, color, cal.name);
        if (cal === family) familyEvents = events;
        allEvents.push(...events);
        successful++;
      } catch (err) {
        console.warn(`Failed to fetch calendar ${cal.url}:`, err);
      }
    })
  );

  if ((await getVisibility()).cacheKey === visibility.cacheKey) {
    if (family && !selected.includes(family)) await saveFamily('', []).catch(familyUnavailable);
    else if (family && familyEvents) await saveFamily(family.name, familyEvents).catch(familyUnavailable);
    else familyUnavailable();
  }
  if (selected.length > 0 && successful === 0) {
    throw new Error('All calendar requests failed');
  }

  allEvents.sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());
  observe('calendar', successful === selected.length);
  return allEvents;
}

async function getCachedCalendar(cacheKey: string): Promise<{ data: CalendarEvent[]; fetched_at: string } | null> {
  const result = await pool.query(`
    SELECT data, fetched_at FROM widget_cache WHERE widget_type = 'calendar'
  `);
  if (result.rows[0]?.data?.cacheKey !== cacheKey) return null;
  return { data: result.rows[0].data.events, fetched_at: result.rows[0].fetched_at };
}

async function updateCalendarCache(data: CalendarEvent[], cacheKey: string): Promise<string> {
  const result = await pool.query(`
    INSERT INTO widget_cache (widget_type, data, fetched_at)
    VALUES ('calendar', $1, NOW())
    ON CONFLICT (widget_type)
    DO UPDATE SET data = $1, fetched_at = NOW()
    RETURNING fetched_at
  `, [JSON.stringify({ cacheKey, events: data })]);
  return result.rows[0].fetched_at;
}

const ALLOWED_CALENDARS = ['familie', 'sven', 'sanna', 'smilla', 'sophine', 'silja', 'samu'];

// GET /api/widgets/calendar/calendars
caldavRouter.get('/calendars', async (_req: Request, res: Response) => {
  try {
    const caldavUrl = process.env.CALDAV_URL;
    const caldavUser = process.env.CALDAV_USER;
    const caldavPass = process.env.CALDAV_PASS;
    if (!caldavUrl || !caldavUser || !caldavPass) {
      return res.status(503).json({ error: 'CalDAV configuration missing' });
    }
    const auth = Buffer.from(`${caldavUser}:${caldavPass}`).toString('base64');
    const [calendars, userColors, visibility] = await Promise.all([
      discoverCalendars(caldavUrl, auth),
      getUserColorMap(),
      getVisibility(),
    ]);
    const filtered = calendars
      .filter(visibility.includes)
      .filter(c => ALLOWED_CALENDARS.includes(c.name.toLowerCase()))
      .map(c => ({
        url: c.url,
        name: c.name,
        color: userColors.get(c.name.toLowerCase()) ?? c.color,
      }));
    res.json({ calendars: filtered });
  } catch (err) {
    console.error('Error fetching calendar list:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/widgets/calendar/events
caldavRouter.post('/events', async (req: Request, res: Response) => {
  const parsed = CalendarCreateInputSchema.safeParse(req.body);

  if (!parsed.success) {
    return res.status(400).json({ error: 'title, start, end, calendarUrl sind erforderlich' });
  }

  const { title, start, end, allDay, calendarUrl } = parsed.data;

  try {
    const caldavUser = process.env.CALDAV_USER;
    const caldavPass = process.env.CALDAV_PASS;
    if (!caldavUser || !caldavPass) {
      return res.status(503).json({ error: 'CalDAV configuration missing' });
    }
    const auth = Buffer.from(`${caldavUser}:${caldavPass}`).toString('base64');

    const [sources, visibility] = await Promise.all([listSources(), getVisibility()]);
    const target = sources.find(cal => cal.url === calendarUrl);
    if (!target || !visibility.includes(target) || !ALLOWED_CALENDARS.includes(target.name.toLowerCase())) {
      return res.status(403).json({ error: 'Dieser Kalender steht nicht zur Verfügung.' });
    }

    const uid = `${Date.now()}-${Math.random().toString(36).slice(2)}@family-organizer`;
    const filename = `${uid}.ics`;

    function toICalDate(iso: string): string {
      return iso.replace(/[-:]/g, '').replace(/\.\d{3}/, '').replace('Z', 'Z');
    }
    function toICalDateOnly(iso: string): string {
      return iso.split('T')[0].replace(/-/g, '');
    }

    const now = toICalDate(new Date().toISOString());
    const dtstart = allDay
      ? `DTSTART;VALUE=DATE:${toICalDateOnly(start)}`
      : `DTSTART:${toICalDate(start)}`;
    const dtend = allDay
      ? `DTEND;VALUE=DATE:${toICalDateOnly(end)}`
      : `DTEND:${toICalDate(end)}`;

    const icsContent = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Family Organizer//EN',
      'BEGIN:VEVENT',
      `UID:${uid}`,
      `DTSTAMP:${now}`,
      dtstart,
      dtend,
      `SUMMARY:${title}`,
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const putUrl = calendarUrl.replace(/\/?$/, '/') + filename;
    const putRes = await fetch(putUrl, {
      method: 'PUT',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'text/calendar; charset=utf-8',
      },
      body: icsContent,
      signal: AbortSignal.timeout(15000),
    });

    if (!putRes.ok && putRes.status !== 201 && putRes.status !== 204) {
      console.error(`[caldav] PUT failed: ${putRes.status} ${await putRes.text()}`);
      return res.status(502).json({ error: `CalDAV PUT failed: ${putRes.status}` });
    }

    await pool.query(`DELETE FROM widget_cache WHERE widget_type = 'calendar'`);
    console.log(`[caldav] Event created: "${title}" in ${calendarUrl}`);

    res.status(201).json({ ok: true, uid });
  } catch (err) {
    console.error('Error creating calendar event:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Gleichzeitige Anfragen mehrerer Displays teilen sich denselben CalDAV-Abruf.
const refreshes = new Map<string, Promise<{ data: CalendarEvent[]; fetched_at: string }>>();

function refreshCalendar(visibility: Awaited<ReturnType<typeof getVisibility>>) {
  const key = visibility.cacheKey;
  const pending = refreshes.get(key);
  if (pending) return pending;
  const request = fetchCalDAV(visibility)
    .then(async data => ({ data, fetched_at: await updateCalendarCache(data, key) }))
    .catch(err => { observe('calendar', false); throw err; })
    .finally(() => refreshes.delete(key));
  refreshes.set(key, request);
  return request;
}

export async function syncFamilyCalendar() {
  try {
    await refreshCalendar(await getVisibility());
  } catch {
    familyUnavailable();
  }
}

export function startSchoolCalendar() {
  void syncFamilyCalendar();
  setInterval(() => void syncFamilyCalendar(), CACHE_TTL_MS).unref();
}

// GET /api/widgets/calendar
caldavRouter.get('/', async (_req: Request, res: Response) => {
  try {
    const visibility = await getVisibility();
    const cached = await getCachedCalendar(visibility.cacheKey);

    const age = cached ? Date.now() - new Date(cached.fetched_at).getTime() : Infinity;
    if (cached && age < CACHE_TTL_MS) {
      return res.json({ ...CalendarResponseSchema.parse({
        events: cached.data,
        fetched_at: new Date(cached.fetched_at).toISOString(),
        from_cache: true,
      }), degraded: failedRead('calendar') });
    }

    // Beim ersten Abruf nach Ablauf bereits die neuen Termine liefern.
    try {
      const { data, fetched_at } = await refreshCalendar(visibility);
      return res.json({ ...CalendarResponseSchema.parse({
        events: data,
        fetched_at: new Date(fetched_at).toISOString(),
        from_cache: false,
      }), degraded: failedRead('calendar') });
    } catch (fetchErr) {
      console.error('[caldav] Refresh failed:', fetchErr);
      if (cached) {
        return res.json({ ...CalendarResponseSchema.parse({
          events: cached.data,
          fetched_at: new Date(cached.fetched_at).toISOString(),
          from_cache: true,
        }), degraded: failedRead('calendar') });
      }
      return res.status(503).json({ error: 'Calendar data unavailable', events: [] });
    }

  } catch (err) {
    console.error('Error in calendar handler:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});