'use strict';
// READ-ONLY calendar diagnosis. Sends only PROPFIND and REPORT to CALDAV_URL and one GET to
// the local backend. Changes nothing in the calendar, the database or the app.
//
// Run inside the backend container (scratch image, no shell), script via stdin:
//   docker exec -i -e MATCH=Geigen -e DAY=2026-12-23 <backend-container> /usr/local/bin/node - < scripts/diagnose-calendar.cjs
//
// Prints for every VEVENT whose SUMMARY matches MATCH only the scheduling lines
// (UID shortened, no description/attendees/location) and what the backend currently serves.
const match = new RegExp(process.env.MATCH || 'Geigen', 'i');
const day = process.env.DAY || new Date().toISOString().slice(0, 10);
const { CALDAV_URL, CALDAV_USER, CALDAV_PASS } = process.env;
const KEEP = /^(DTSTART|DTEND|DURATION|RRULE|EXDATE|RDATE|RECURRENCE-ID|STATUS|SEQUENCE|LAST-MODIFIED|SUMMARY|UID)[;:]/;
const short = uid => require('node:crypto').createHash('sha256').update(uid).digest('hex').slice(0, 10);

(async () => {
  if (!CALDAV_URL || !CALDAV_USER || !CALDAV_PASS) throw Error('CALDAV_* not set in this container');
  const auth = 'Basic ' + Buffer.from(CALDAV_USER + ':' + CALDAV_PASS).toString('base64');
  const dav = (url, method, body) => fetch(url, {
    method, body, headers: { Authorization: auth, Depth: '1', 'Content-Type': 'application/xml' }, signal: AbortSignal.timeout(20000),
  }).then(async r => ({ status: r.status, text: await r.text() }));

  console.log(`== TZ=${process.env.TZ ?? '(unset)'} resolved=${Intl.DateTimeFormat().resolvedOptions().timeZone} now=${new Date().toISOString()}`);
  const list = await dav(CALDAV_URL, 'PROPFIND', '<?xml version="1.0"?><D:propfind xmlns:D="DAV:" xmlns:CS="http://calendarserver.org/ns/"><D:prop><D:displayname/><D:resourcetype/><CS:getctag/><D:sync-token/></D:prop></D:propfind>');
  console.log(`== PROPFIND ${list.status}`);
  const uids = new Map();
  for (const block of list.text.match(/<[^>]*response[\s\S]*?<\/[^>]*response>/gi) ?? []) {
    if (!/calendar/i.test(block) || /schedule-(in|out)box/i.test(block)) continue;
    const href = block.match(/<[^>]*href[^>]*>([^<]+)</i)?.[1]?.trim();
    const name = block.match(/<[^>]*displayname[^>]*>([^<]*)</i)?.[1]?.trim();
    const tag = block.match(/<[^>]*(?:getctag|sync-token)[^>]*>([^<]+)</i)?.[1]?.trim();
    if (!href || !name) continue;
    const url = href.startsWith('http') ? href : new URL(CALDAV_URL).origin + href;
    const rep = await dav(url, 'REPORT', '<?xml version="1.0"?><C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:prop><C:calendar-data/></D:prop><C:filter><C:comp-filter name="VCALENDAR"><C:comp-filter name="VEVENT"/></C:comp-filter></C:filter></C:calendar-query>');
    const raw = rep.text;
    console.log(`\n== Kalender "${name}" REPORT ${rep.status} tag=${tag ? 'ja' : 'nein'} &#13;=${raw.includes('&#13;')} CDATA=${raw.includes('<![CDATA[')} VTIMEZONE=${(raw.match(/BEGIN:VTIMEZONE/g) ?? []).length}`);
    const text = raw.replace(/&#13;/g, '\r').replace(/&#xD;/gi, '\r').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
    for (const ev of text.match(/BEGIN:VEVENT[\s\S]*?END:VEVENT/g) ?? []) {
      const lines = ev.replace(/\r?\n[ \t]/g, '').split(/\r?\n/).map(l => l.replace(/\r$/, ''));
      const summary = lines.find(l => /^SUMMARY[;:]/.test(l)) ?? '';
      if (!match.test(summary)) continue;
      const uid = (lines.find(l => /^UID[;:]/.test(l)) ?? 'UID:?').replace(/^UID[^:]*:/, '');
      uids.set(uid, [...(uids.get(uid) ?? []), name]);
      console.log(`-- VEVENT uid#${short(uid)}`);
      for (const l of lines) if (KEEP.test(l) && !l.startsWith('UID')) console.log('   ' + l);
    }
  }
  for (const [uid, cals] of uids) if (new Set(cals).size > 1) console.log(`\n!! uid#${short(uid)} liegt in mehreren Kalendern: ${[...new Set(cals)].join(', ')}`);

  const port = process.env.PORT || 3001;
  const res = await fetch(`http://127.0.0.1:${port}/api/widgets/calendar`);
  if (!res.ok) {
    // In production configureHttp() answers every request that does not come from the trusted
    // Traefik peer with 403 (only GET /api/health is allowed from 127.0.0.1). This is the network
    // guard, not a login problem; the CalDAV output above is complete. Check the app in the browser.
    console.log(`\n== Backend GET: HTTP ${res.status} (${res.status === 403 ? 'nur ueber Traefik erreichbar, CalDAV-Ausgabe oben ist vollstaendig' : await res.text()})`);
    return;
  }
  const body = await res.json();
  console.log(`\n== Backend GET: fetched_at=${body.fetched_at} from_cache=${body.from_cache} degraded=${body.degraded} synced_at=${body.synced_at ?? '-'} stale=${body.stale ?? '-'}`);
  for (const e of body.events ?? []) {
    const local = new Date(e.start).toLocaleString('sv-SE', { timeZone: 'Europe/Berlin' });
    if (local.startsWith(day) && match.test(e.title)) console.log(`   ${local} ${e.title} [${e.calendarName}] id#${short(e.id)}`);
  }
})().catch(err => { console.error('FEHLER', err.message); process.exit(1); });
