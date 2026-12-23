'use strict';
// Regression tests for calendar synchronisation (fix/calendar-synchronization).
// All calendar data is synthetic.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const V = d => [`2026-12-${d}T15:50:00.000Z`, `2026-12-${d}T16:35:00.000Z`, 'Geigen', false];
const EXPECTED = {
  weekly: [V('02'), V('09'), V(16), V(23), V(30)],
  exdateTzid: [V('02'), V('09'), V(16), V(30)],
  exdateUtc: [V('02'), V('09'), V(16), V(30)],
  exdateDate: [V('02'), V('09'), V(16), V(30)],
  exdateFloating: [V('02'), V('09'), V(16), V(30)],
  exdateList: [V('02'), V('09'), V(30)],
  exdateWindows: [V('02'), V('09'), V(16), V(30)],
  cancelledAfterMaster: [V('02'), V('09'), V(16), V(30)],
  cancelledBeforeMaster: [['2026-12-22T09:00:00.000Z', '2026-12-22T09:00:00.000Z', 'Anderes', false], V('02'), V('09'), V(16), V(30)],
  cancelledUtcRid: [V('02'), V('09'), V(16), V(30)],
  moved: [V('02'), V('09'), V(16), ['2026-12-24T09:00:00.000Z', '2026-12-24T09:45:00.000Z', 'Geigen (verlegt)', false], V(30)],
  renamed: [V('02'), V('09'), ['2026-12-16T15:50:00.000Z', '2026-12-16T16:35:00.000Z', 'Geigen Vorspiel', false], V(23), V(30)],
  untilUtc: [V('02'), V('09'), V(16)],
  cancelledSeries: [],
  duplicateResource: [V('02'), V('09'), V(16), V(30)],
  dstAutumn: [
    ['2026-10-14T14:50:00.000Z', '2026-10-14T15:35:00.000Z', 'Herbst', false],
    ['2026-10-21T14:50:00.000Z', '2026-10-21T15:35:00.000Z', 'Herbst', false],
    ['2026-11-04T15:50:00.000Z', '2026-11-04T16:35:00.000Z', 'Herbst', false],
  ],
  dstSpring: [
    ['2027-03-17T15:50:00.000Z', '2027-03-17T16:35:00.000Z', 'Frühling', false],
    ['2027-03-24T15:50:00.000Z', '2027-03-24T16:35:00.000Z', 'Frühling', false],
  ],
  utcSeries: [
    ['2027-03-17T15:15:00.000Z', '2027-03-17T16:00:00.000Z', 'Harfe', false],
    ['2027-03-24T15:15:00.000Z', '2027-03-24T16:00:00.000Z', 'Harfe', false],
  ],
  lateWeekday: [
    ['2026-12-02T23:30:00.000Z', '2026-12-03T00:30:00.000Z', 'Spät', false],
    ['2026-12-09T23:30:00.000Z', '2026-12-10T00:30:00.000Z', 'Spät', false],
  ],
  allDaySeries: [
    ['2026-12-01T23:00:00.000Z', '2026-12-02T23:00:00.000Z', 'Ganztag', true],
    ['2026-12-15T23:00:00.000Z', '2026-12-16T23:00:00.000Z', 'Ganztag', true],
  ],
  single: [['2026-12-23T07:30:00.000Z', '2026-12-23T09:00:00.000Z', 'Einkaufen , Markt', false]],
  singleFloating: [['2026-12-23T09:45:00.000Z', '2026-12-23T10:45:00.000Z', 'Friseur', false]],
  singleCancelled: [],
  folded: [['2026-12-23T07:30:00.000Z', '2026-12-23T09:00:00.000Z', 'Langer Titel', false]],
};

// Open-ended series: compared between 15.11.2026 and 25.01.2027 only.
// Every Wednesday 15:50–16:35 Berlin (CET = 14:50Z), except 23.12. and 30.12.
const OPEN_FROM = '2026-11-15';
const OPEN_TO = '2027-01-25';
const W = day => [`${day}T14:50:00.000Z`, `${day}T15:35:00.000Z`, 'Geigen', false];
const WEEKLY_WITHOUT_HOLIDAYS = ['2026-11-18', '2026-11-25', '2026-12-02', '2026-12-09', '2026-12-16',
  '2027-01-06', '2027-01-13', '2027-01-20'].map(W);
const OPEN_ENDED = {
  prodUtcWeekly: WEEKLY_WITHOUT_HOLIDAYS,
  prodUtcWeeklyMultiExdate: WEEKLY_WITHOUT_HOLIDAYS,
  tzidMultiExdate: WEEKLY_WITHOUT_HOLIDAYS,
  // 18.12. and 25.12. excluded exactly; 01.01. only has a 14:50 EXDATE and therefore stays.
  prodTzidOffExdate: ['2027-01-01', '2027-01-08', '2027-01-15', '2027-01-22'].map(W),
};

// The production container ran in UTC; the result must not depend on the process timezone.
for (const tz of ['Europe/Berlin', 'UTC', 'America/New_York', 'Asia/Tokyo']) {
  test(`Recurring events, exceptions and DST are independent of TZ=${tz}`, () => {
    const out = JSON.parse(execFileSync(process.execPath, [path.join(__dirname, 'calendar-scenarios.cjs')], {
      env: { ...process.env, TZ: tz },
      encoding: 'utf8',
    }));
    const byStart = list => [...list].sort((a, b) => a[0].localeCompare(b[0]));
    for (const [name, expected] of Object.entries(EXPECTED)) {
      assert.deepEqual(byStart(out[name]), byStart(expected), `${name} under TZ=${tz}`);
    }
    for (const [name, expected] of Object.entries(OPEN_ENDED)) {
      const window = out[name].filter(e => e[0] >= OPEN_FROM && e[0] < OPEN_TO);
      assert.deepEqual(byStart(window), byStart(expected), `${name} under TZ=${tz}`);
    }
    // Production record explicitly: holidays hidden, January at 15:50 Berlin.
    const berlin = e => new Date(e[0]).toLocaleString('sv-SE', { timeZone: 'Europe/Berlin' }).slice(0, 16);
    const shown = out.prodUtcWeekly.map(berlin);
    assert.ok(!shown.some(s => s.startsWith('2026-12-23') || s.startsWith('2026-12-30')), `holidays hidden under TZ=${tz}`);
    assert.ok(shown.includes('2027-01-13 15:50'), `January lesson at 15:50 Berlin under TZ=${tz}`);
    assert.ok(!shown.some(s => s.endsWith('16:50')), `no 16:50 shift under TZ=${tz}`);
  });
}

test('XML-encoded calendar data (SabreDAV &#13;, &amp;, CDATA) is decoded', () => {
  const { decodeXmlText } = require('../dist/lib/icalendar');
  assert.equal(decodeXmlText('A&#13;\nB &amp; C &lt;x&gt; &#x41;'), 'A\r\nB & C <x> A');
  assert.equal(decodeXmlText('<![CDATA[A &amp; B]]>'), 'A &amp; B');
});

// ─── Synchronisation against a fake CalDAV server ──────────────────────────

const WEEK = 7 * 86_400_000;
const stamp = ms => new Date(ms).toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';

test('Synchronisation: deletions, unchanged tags, outages and recovery', { skip: process.env.TEST_PGLITE !== '1' }, async t => {
  const { PGlite } = require('./database.cjs');
  const db = new PGlite();
  t.after(() => db.close());
  const { schema } = require('../dist/db/schema');
  await db.exec('CREATE TABLE users(name text, color text);' +
    schema.match(/CREATE TABLE IF NOT EXISTS (?:calendar_visibility|widget_cache) [^;]+;/g).join('\n'));
  // Cache content of an older backend version must not be served.
  await db.exec("INSERT INTO widget_cache(widget_type,data) VALUES ('calendar','[{}]')");
  const { pool } = require('../dist/db/pool');
  t.mock.method(pool, 'query', db.query.bind(db));
  Object.assign(process.env, { CALDAV_URL: 'https://dav.test/home/', CALDAV_USER: 'demo', CALDAV_PASS: 'demo', JWT_SECRET: 'test' });

  const caldav = require('../dist/widgets/caldav');
  const { sseEmitter } = require('../dist/sse');
  const sse = [];
  const onEvent = e => sse.push(e.type);
  sseEmitter.on('event', onEvent);
  t.after(() => sseEmitter.off('event', onEvent));

  const express = require('express');
  const app = express();
  app.use(caldav.caldavRouter);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await require('node:events').once(server, 'listening');
  const realFetch = fetch;
  const base = 'http://127.0.0.1:' + server.address().port;
  const get = async () => (await realFetch(base + '/')).json();

  // Weekly series relative to "now" so the test never ages out of the window.
  const monday = Date.now() - ((new Date().getUTCDay() + 6) % 7) * 86_400_000;
  const first = Math.floor(monday / 86_400_000) * 86_400_000 + 15 * 3_600_000; // Monday 15:00Z
  const lesson = `UID:lesson@test\r\nDTSTART:${stamp(first)}\r\nDURATION:PT45M\r\nSUMMARY:Unterricht\r\nRRULE:FREQ=WEEKLY;COUNT=4`;
  const dentist = `UID:dentist@test\r\nDTSTART:${stamp(first + 86_400_000)}\r\nDURATION:PT1H\r\nSUMMARY:Tom &amp; Jerry`;
  const state = {
    propfindDown: false,
    family: { tag: '1', down: false, events: [lesson, dentist] },
    kids: { tag: 'a', down: false, events: ['UID:kids@test\r\nDTSTART:' + stamp(first + 2 * 86_400_000) + '\r\nSUMMARY:Turnen'] },
  };
  const reports = [];
  t.mock.method(global, 'fetch', async (url, init) => {
    if (String(url).startsWith(base)) return realFetch(url, init);
    if (init.method === 'PROPFIND') {
      if (state.propfindDown) throw new TypeError('fetch failed');
      return new Response([['family', 'Familie'], ['kids', 'Kids']].map(([id, name]) =>
        `<D:response><D:href>/home/${id}/</D:href><C:calendar/><D:displayname>${name}</D:displayname>` +
        `<CS:getctag>${state[id].tag}</CS:getctag></D:response>`).join(''), { status: 207 });
    }
    assert.equal(init.method, 'REPORT');
    const id = String(url).match(/home\/(\w+)/)[1];
    reports.push(id);
    if (state[id].down) return new Response('down', { status: 503 });
    // One resource per event, CR encoded like SabreDAV does.
    return new Response('<D:multistatus>' + state[id].events.map(e =>
      `<D:response><C:calendar-data>${['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', e, 'END:VEVENT', 'END:VCALENDAR']
        .join('\r\n').replace(/\r\n/g, '&#13;\n')}</C:calendar-data></D:response>`).join('') + '</D:multistatus>', { status: 207 });
  });
  const titles = body => body.events.map(e => e.title).sort();
  const sync = () => caldav.syncFamilyCalendar();

  // 1. Initial read; the legacy cache row is ignored.
  let body = await get();
  assert.deepEqual(titles(body), ['Tom & Jerry', 'Turnen', 'Unterricht', 'Unterricht', 'Unterricht', 'Unterricht']);
  assert.equal(body.stale, false);
  assert.ok(body.synced_at);
  assert.deepEqual(reports.sort(), ['family', 'kids']);
  const firstSync = body.synced_at;

  // 2. Unchanged collection tags: only PROPFIND, no REPORT, nothing changes.
  reports.length = 0;
  sse.length = 0;
  await sync();
  assert.deepEqual(reports, []);
  assert.deepEqual(sse, []);

  // 3. Single event deleted, one lesson cancelled (EXDATE), one lesson moved.
  const second = first + WEEK;
  state.family.events = [lesson + `\r\nEXDATE:${stamp(second)}`,
    `UID:lesson@test\r\nRECURRENCE-ID:${stamp(first + 2 * WEEK)}\r\nDTSTART:${stamp(first + 2 * WEEK + 3_600_000)}\r\nDURATION:PT45M\r\nSUMMARY:Unterricht verlegt`];
  state.family.tag = '2';
  await sync();
  assert.deepEqual(reports, ['family']);
  assert.deepEqual(sse, ['calendar_updated']);
  body = await get();
  assert.deepEqual(titles(body), ['Turnen', 'Unterricht', 'Unterricht', 'Unterricht verlegt']);
  assert.ok(!body.events.some(e => e.start === new Date(second).toISOString()), 'cancelled lesson removed');
  assert.ok(!body.events.some(e => e.start === new Date(first + 2 * WEEK).toISOString()), 'moved lesson not at old slot');

  // 4. Whole series deleted.
  state.family.events = [];
  state.family.tag = '3';
  await sync();
  body = await get();
  assert.deepEqual(titles(body), ['Turnen']);

  // 5. Source unreachable: last good data stays, marked as possibly outdated.
  state.propfindDown = true;
  await sync();
  body = await get();
  assert.deepEqual(titles(body), ['Turnen']);
  assert.equal(body.stale, true);
  assert.equal(body.degraded, true);
  assert.ok(body.synced_at >= firstSync);
  const lastGood = body.synced_at;

  // 6. Partial outage: the failing calendar keeps its last good events.
  state.propfindDown = false;
  state.kids.down = true;
  state.kids.tag = 'b';
  state.family.events = [dentist];
  state.family.tag = '4';
  await sync();
  body = await get();
  assert.deepEqual(titles(body), ['Tom & Jerry', 'Turnen']);
  assert.equal(body.stale, true);
  assert.deepEqual(body.stale_calendars, ['Kids']);
  assert.equal(body.synced_at, lastGood, 'incomplete sync does not count as successful');

  // 7. Same after a restart (memory lost): fall back to the persisted cache.
  caldav.resetCalendarSources();
  await sync();
  body = await get();
  assert.deepEqual(titles(body), ['Tom & Jerry', 'Turnen']);
  assert.deepEqual(body.stale_calendars, ['Kids']);

  // 8. Recovery: everything current again, stale markers cleared.
  state.kids.down = false;
  state.kids.events = [dentist]; // shared into both calendars: shown once
  await sync();
  body = await get();
  assert.deepEqual(titles(body), ['Tom & Jerry']);
  assert.equal(body.stale, false);
  assert.deepEqual(body.stale_calendars, []);
  assert.ok(body.synced_at > lastGood);

  // 9. System overview separates the source sync from the cached data.
  const { systemStatus } = require('../dist/lib/systemStatus');
  const services = (await systemStatus(false, false, false)).services;
  const source = services.find(s => s.name === 'Kalender · Abruf');
  const cached = services.find(s => s.name === 'Kalender · Anzeige');
  assert.equal(source.at, body.synced_at);
  assert.equal(source.status, 'Aktuell');
  assert.ok(cached.at);
});
