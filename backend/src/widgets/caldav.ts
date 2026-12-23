import { observe, failedRead } from '../lib/systemStatus';
import { saveFamily, familyUnavailable } from '../lib/schoolDays';
import { createHash } from 'node:crypto';
import { requireParentAuth } from '../middleware/auth';
import { emitSSE } from '../sse';
import { Router, Request, Response } from 'express';
import { pool } from '../db/pool';
import { expandCalendar, decodeXmlText } from '../lib/icalendar';
import {
  CalendarEventSchema,
  CalendarResponseSchema,
  CalendarCreateInputSchema,
  type CalendarEvent,
  type CalendarMeta,
} from '@family/shared';

export const caldavRouter = Router();

// Background sync: one PROPFIND (collection tags) every 2 minutes; a REPORT
// only for calendars whose tag changed. Readers older than the TTL trigger a
// refresh themselves, so a change in the source shows up within ~3 minutes.
const SYNC_INTERVAL_MS = 2 * 60 * 1000;
const CACHE_TTL_MS = 3 * 60 * 1000;
const DAY_MS = 86_400_000;

type Source = CalendarMeta & { tag?: string };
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

export function parseICSEvents(icsData: string, color: string, calendarName: string, weeksAhead = 26): CalendarEvent[] {
  const now = Date.now();
  const from = now - 52 * 7 * DAY_MS;
  const to = now + weeksAhead * 7 * DAY_MS;
  const { events, invalid } = expandCalendar(icsData, from, to);
  if (invalid) console.warn(`[caldav] ${calendarName}: ${invalid} unreadable event(s) skipped`);
  return events.map(e => {
    const start = new Date(e.start).toISOString();
    return CalendarEventSchema.parse({
      id: e.recurring ? `${e.uid}-${start}` : e.uid,
      title: decodeHtmlEntities(e.title),
      start,
      end: new Date(e.end).toISOString(),
      allDay: e.allDay,
      color,
      calendarName,
      recurring: e.recurring,
    });
  });
}

// PROPFIND to discover all calendar collections with their color and displayname
async function discoverCalendars(baseUrl: string, auth: string): Promise<Source[]> {
  const propfindBody = `<?xml version="1.0" encoding="UTF-8"?>
<D:propfind xmlns:D="DAV:"
            xmlns:C="urn:ietf:params:xml:ns:caldav"
            xmlns:A="http://apple.com/ns/ical/"
            xmlns:CS="http://calendarserver.org/ns/">
  <D:prop>
    <D:resourcetype/>
    <D:displayname/>
    <A:calendar-color/>
    <CS:getctag/>
    <D:sync-token/>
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
  const calendars: Source[] = [];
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

    // Change marker of the collection (CalendarServer ctag or RFC 6578 sync-token).
    const tagMatch = block.match(/<[^>]*:?getctag[^>]*>([^<]+)<\//i) ?? block.match(/<[^>]*:?sync-token[^>]*>([^<]+)<\//i);
    calendars.push({ url: fullUrl, color, name, tag: tagMatch?.[1]?.trim() || undefined });
  }

  return calendars;
}

// REPORT on a single calendar. Returns the decoded iCalendar text of all resources.
async function fetchCalendarIcs(calendarUrl: string, auth: string): Promise<string> {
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
  // calendar-data is XML text: SabreDAV/Nextcloud encode CR as &#13; and & as &amp;.
  const blocks = xml.match(/<[^>]*:?calendar-data[^>]*>[\s\S]*?<\/[^>]*:?calendar-data>/gi) ?? [];
  return blocks
    .map(block => decodeXmlText(block.replace(/^<[^>]*>/, '').replace(/<\/[^>]*>$/, '')).trim())
    .filter(Boolean)
    .join('\r\n');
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

// Last successfully read iCalendar text per calendar (memory only). Lets a
// sync skip the REPORT while the collection tag is unchanged and keeps the
// last good state of a calendar that is temporarily unreachable.
interface SourceState { tag?: string; ics: string; reportedAt: number }
const sourceStates = new Map<string, SourceState>();
// Even with an unchanged tag the full calendar is re-read now and then.
const FULL_REPORT_MS = 60 * 60 * 1000;
/** Simulates a backend restart in tests (memory state lost, DB cache kept). */
export function resetCalendarSources() {
  sourceStates.clear();
}

export interface CalendarSnapshot {
  events: CalendarEvent[];
  /** Last time every selected calendar was read successfully from the source. */
  synced_at: string | null;
  /** Calendars whose events come from an older, last successful read. */
  stale_calendars: string[];
}

async function fetchCalDAV(
  visibility: Awaited<ReturnType<typeof getVisibility>>,
  previous: CalendarSnapshot | null,
): Promise<CalendarSnapshot> {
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

  if (calendars.length === 0) {
    throw new Error('No calendars found via PROPFIND');
  }

  const selected = calendars.filter(visibility.includes);
  const family = calendars.find(c => c.name.trim().toLowerCase() === 'familie');
  let familyEvents: CalendarEvent[] | undefined;
  let successful = 0;
  let reports = 0;
  const staleCalendars: string[] = [];
  const allEvents: CalendarEvent[] = [];
  const now = Date.now();

  await Promise.all(
    selected.map(async (cal) => {
      const id = calendarId(cal);
      const color = userColors.get(cal.name.toLowerCase()) ?? cal.color;
      const known = sourceStates.get(id);
      let ics: string;
      try {
        if (known && cal.tag && known.tag === cal.tag && now - known.reportedAt < FULL_REPORT_MS) {
          ics = known.ics; // unchanged since the last successful REPORT
        } else {
          reports++;
          ics = await fetchCalendarIcs(cal.url, auth);
          sourceStates.set(id, { tag: cal.tag, ics, reportedAt: now });
        }
      } catch (err) {
        console.warn(`Failed to fetch calendar ${cal.url}:`, err);
        staleCalendars.push(cal.name);
        // Keep the last good state of this calendar instead of dropping it.
        if (known) allEvents.push(...parseICSEvents(known.ics, color, cal.name));
        else allEvents.push(...(previous?.events.filter(e => e.calendarName === cal.name) ?? []));
        return;
      }
      const events = parseICSEvents(ics, color, cal.name);
      if (cal === family) familyEvents = events;
      allEvents.push(...events);
      successful++;
    })
  );
  console.log(`[caldav] ${selected.length} calendars, ${reports} REPORT(s), ${staleCalendars.length} failed`);

  if ((await getVisibility()).cacheKey === visibility.cacheKey) {
    if (family && !selected.includes(family)) await saveFamily('', []).catch(familyUnavailable);
    else if (family && familyEvents) await saveFamily(family.name, familyEvents).catch(familyUnavailable);
    else familyUnavailable();
  }
  if (selected.length > 0 && successful === 0) {
    throw new Error('All calendar requests failed');
  }

  // The same event can be shared into several calendars.
  const seen = new Set<string>();
  const unique = allEvents.filter(e => !seen.has(e.id) && !!seen.add(e.id));
  unique.sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());
  const complete = staleCalendars.length === 0;
  observe('calendar', complete);
  return {
    events: unique,
    synced_at: complete ? new Date(now).toISOString() : previous?.synced_at ?? null,
    stale_calendars: staleCalendars.sort(),
  };
}

async function getCachedCalendar(cacheKey: string): Promise<(CalendarSnapshot & { fetched_at: string }) | null> {
  const result = await pool.query(`
    SELECT data, fetched_at FROM widget_cache WHERE widget_type = 'calendar'
  `);
  const data = result.rows[0]?.data;
  if (data?.cacheKey !== cacheKey || !Array.isArray(data.events)) return null;
  return {
    events: data.events,
    fetched_at: result.rows[0].fetched_at,
    synced_at: data.synced_at ?? null,
    stale_calendars: data.stale_calendars ?? [],
  };
}

async function updateCalendarCache(data: CalendarSnapshot, cacheKey: string): Promise<{ fetched_at: string; changed: boolean }> {
  const result = await pool.query(`
    WITH old AS (SELECT data->'events' AS events FROM widget_cache WHERE widget_type = 'calendar')
    INSERT INTO widget_cache (widget_type, data, fetched_at)
    VALUES ('calendar', $1, NOW())
    ON CONFLICT (widget_type)
    DO UPDATE SET data = $1, fetched_at = NOW()
    RETURNING fetched_at, (SELECT events FROM old) IS DISTINCT FROM ($1::jsonb)->'events' AS changed
  `, [JSON.stringify({ cacheKey, ...data })]);
  return { fetched_at: result.rows[0].fetched_at, changed: !!result.rows[0].changed };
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
    void syncFamilyCalendar();
    console.log(`[caldav] Event created: "${title}" in ${calendarUrl}`);

    res.status(201).json({ ok: true, uid });
  } catch (err) {
    console.error('Error creating calendar event:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Gleichzeitige Anfragen mehrerer Displays teilen sich denselben CalDAV-Abruf.
type Snapshot = CalendarSnapshot & { fetched_at: string };
const refreshes = new Map<string, Promise<Snapshot>>();

function refreshCalendar(visibility: Awaited<ReturnType<typeof getVisibility>>, previous?: Snapshot | null) {
  const key = visibility.cacheKey;
  const pending = refreshes.get(key);
  if (pending) return pending;
  const request = (async () => {
    const before = previous === undefined ? await getCachedCalendar(key) : previous;
    const data = await fetchCalDAV(visibility, before);
    const { fetched_at, changed } = await updateCalendarCache(data, key);
    if (changed) emitSSE({ type: 'calendar_updated' });
    return { ...data, fetched_at };
  })()
    .catch(err => { observe('calendar', false); throw err; })
    .finally(() => refreshes.delete(key));
  refreshes.set(key, request);
  return request;
}

// Background syncs (started without await, e.g. after a visibility change).
const backgroundSyncs = new Set<Promise<void>>();

export function syncFamilyCalendar(): Promise<void> {
  const sync = (async () => {
    try {
      await refreshCalendar(await getVisibility());
    } catch {
      familyUnavailable();
    }
  })();
  backgroundSyncs.add(sync);
  void sync.finally(() => backgroundSyncs.delete(sync));
  return sync;
}

/** Test hook: resolves once no background sync is running any more. */
export async function settleCalendarSync() {
  while (backgroundSyncs.size) await Promise.allSettled([...backgroundSyncs]);
}

export function startSchoolCalendar() {
  void syncFamilyCalendar();
  setInterval(() => void syncFamilyCalendar(), SYNC_INTERVAL_MS).unref();
}

// Data older than this counts as possibly outdated, even without a failure.
const STALE_AFTER_MS = 2 * SYNC_INTERVAL_MS + 60 * 1000;

function respond(res: Response, snap: Snapshot, fromCache: boolean) {
  const syncedAge = snap.synced_at ? Date.now() - new Date(snap.synced_at).getTime() : Infinity;
  const stale = failedRead('calendar') || snap.stale_calendars.length > 0 || syncedAge > STALE_AFTER_MS;
  return res.json({
    ...CalendarResponseSchema.parse({
      events: snap.events,
      fetched_at: new Date(snap.fetched_at).toISOString(),
      from_cache: fromCache,
    }),
    synced_at: snap.synced_at,
    stale,
    stale_calendars: snap.stale_calendars,
    degraded: stale,
  });
}

// GET /api/widgets/calendar
caldavRouter.get('/', async (_req: Request, res: Response) => {
  try {
    const visibility = await getVisibility();
    const cached = await getCachedCalendar(visibility.cacheKey);

    const age = cached ? Date.now() - new Date(cached.fetched_at).getTime() : Infinity;
    if (cached && age < CACHE_TTL_MS) return respond(res, cached, true);

    // Beim ersten Abruf nach Ablauf bereits die neuen Termine liefern.
    try {
      return respond(res, await refreshCalendar(visibility, cached), false);
    } catch (fetchErr) {
      console.error('[caldav] Refresh failed:', fetchErr);
      if (cached) return respond(res, cached, true);
      return res.status(503).json({ error: 'Calendar data unavailable', events: [], stale: true, degraded: true });
    }
  } catch (err) {
    console.error('Error in calendar handler:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});
