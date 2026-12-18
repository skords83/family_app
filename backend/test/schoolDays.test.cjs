const test = require('node:test');
const assert = require('node:assert/strict');
const s = require('../dist/lib/schoolDays');
const { getTodayInAppTz } = require('../dist/utils/date');
const holidays = [{ kind: 'School', title: 'Weihnachtsferien', start: '2026-12-21', end: '2027-01-01' }];
const task = (title, date = '2026-12-21', pending = false) => ({ title, date, pending });
test('Hamburg holidays apply to school routines, only the bag looks ahead', () => {
  for (const title of ['Hausaufgaben', 'Brotdose auspacken', 'Schulranzen packen']) {
    assert.equal(s.pauseTask(task(title), holidays), true);
    assert.equal(s.pauseTask(task(title, '2026-12-21', true), holidays), false);
  }
  assert.equal(s.pauseTask(task('Brotdose auspacken'), holidays, true), false);
  for (const title of ['Geige üben', 'Zimmer aufräumen', 'Geschirrspüler ausräumen'])
    assert.equal(s.pauseTask(task(title), holidays), false);
  assert.equal(s.pauseTask(task('Schulranzen packen', '2026-12-20'), holidays), true);
  assert.equal(s.pauseTask(task('Schulranzen packen', '2027-01-03'), holidays), false);
  assert.equal(s.isFree('2027-01-01', holidays), true);
  assert.equal(s.isFree('2027-01-02', []), true);
  assert.equal(s.isFree('2027-01-04', holidays), false);
  assert.match(s.hint('2026-12-22', holidays), /Weihnachtsferien/);
  assert.match(s.hint('2027-01-03', holidays), /Morgen beginnt/);
  assert.equal(s.hint('2027-01-04', holidays), '');
});
test('additional closure hides previous evening bag but restores it on last free evening', () => {
  const entries = s.familyDays([
    { title: '  SCHULFREI ', start: '2026-12-14T00:00:00Z', end: '2026-12-16T00:00:00Z', allDay: true },
    { title: 'nicht schulfrei', start: '2026-12-16T00:00:00Z', end: '2026-12-17T00:00:00Z', allDay: true },
  ]);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].end, '2026-12-15');
  assert.equal(s.pauseTask(task('Schulranzen packen', '2026-12-13'), entries), true);
  assert.equal(s.pauseTask(task('Schulranzen packen', '2026-12-15'), entries), false);
  assert.equal(s.hint('2026-12-14', entries), 'Heute schulfrei');
  assert.equal(
    s.familyDays([
      { title: 'Schulfrei', start: '2026-06-14T22:00:00Z', end: '2026-06-15T22:00:00Z', allDay: false },
    ])[0].end,
    '2026-06-15',
  );
});
test('CalDAV recurrence excludes cancelled occurrence', () => {
  const { parseICSEvents } = require('../dist/widgets/caldav');
  const d = (n) => s.shift(getTodayInAppTz(), n).replaceAll('-', '');
  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'UID:free',
    'SUMMARY:Schulfrei',
    'DTSTART;VALUE=DATE:' + d(1),
    'DTEND;VALUE=DATE:' + d(2),
    'RRULE:FREQ=DAILY;COUNT=3',
    'EXDATE;VALUE=DATE:' + d(2),
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  assert.deepEqual(
    s.familyDays(parseICSEvents(ics, '#ffffff', 'Familie')).map((x) => x.start.replaceAll('-', '')),
    [d(1), d(3)],
  );
});
const holiday = (year, type) => ({
  type,
  nationwide: true,
  temporalScope: 'FullDay',
  startDate: year + '-05-01',
  endDate: year + '-05-01',
  name: [{ language: 'DE', text: 'Feiertag' }],
});
test('filter state, nationwide, reject corrupt and empty data', () => {
  const h = holiday(2026, 'Public');
  const regional = (code) => ({ ...h, nationwide: false, subdivisions: [{ code }] });
  assert.equal(s.decodeHolidays([h, regional('DE-BY'), regional('DE-HH')], 'Public', 2026).length, 2);
  assert.throws(() => s.decodeHolidays([], 'Public', 2026));
  assert.throws(() => s.decodeHolidays([{ ...h, startDate: '2026-02-31' }], 'Public', 2026));
});
test(
  'persist dates, tolerate outages and clear removed events',
  { skip: process.env.TEST_PGLITE !== '1' },
  async (t) => {
    const { PGlite } = require('@electric-sql/pglite');
    const db = new PGlite();
    t.after(() => db.close());
    await db.exec('CREATE TABLE widget_cache(widget_type text unique,data jsonb,fetched_at timestamptz)');
    t.mock.method(require('../dist/db/pool').pool, 'query', (sql, args) => db.query(sql, args));
    const fetcher = t.mock.method(global, 'fetch', async (url) => ({
      ok: true,
      json: async () => [
        holiday(
          new URL(url).searchParams.get('validFrom').slice(0, 4),
          url.includes('School') ? 'School' : 'Public',
        ),
      ],
    }));
    await s.refreshHolidays(true);
    assert.equal(s.allBreaks().length, 4);
    await s.refreshHolidays();
    assert.equal(fetcher.mock.callCount(), 4);
    fetcher.mock.mockImplementation(async () => {
      throw Error();
    });
    await s.refreshHolidays(true);
    assert.equal(s.allBreaks().length, 4);
    await s.saveFamily('Familie', [
      { title: 'Schulfrei', start: '2026-12-18T00:00:00Z', end: '2026-12-19T00:00:00Z', allDay: true },
    ]);
    s.familyUnavailable();
    assert.equal(s.isFree('2026-12-18', s.allBreaks()), true);
    await s.saveFamily('Familie', []);
    assert.equal(s.isFree('2026-12-18', s.allBreaks()), false);
    await s.setLunchExceptions(['id']);
    assert.equal(s.keepLunch('id'), true);
    assert.equal((await db.query('SELECT * FROM widget_cache')).rows.length, 6);
  },
);
