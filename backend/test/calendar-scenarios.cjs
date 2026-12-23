'use strict';
// Synthetic calendars for the recurrence regression tests. Run as a child
// process with a given TZ (see calendar-sync.test.cjs): prints the parsed
// start/end/title of every scenario as JSON. All data is invented.
const NOW = Date.UTC(2026, 11, 18, 12); // Fri 18.12.2026, 13:00 Berlin

const cal = (...events) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Test//EN', ...events.flat(), 'END:VCALENDAR'].join('\r\n');
const ev = (...lines) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'];

// Weekly violin lesson, Wednesdays 16:50–17:35 Europe/Berlin, 5 times from 2.12.2026.
const VIOLIN = ['UID:violin@test', 'DTSTAMP:20261201T080000Z', 'DTSTART;TZID=Europe/Berlin:20261202T165000',
  'DTEND;TZID=Europe/Berlin:20261202T173500', 'SUMMARY:Geigen', 'RRULE:FREQ=WEEKLY;COUNT=5'];
const cancel23 = (rid = 'RECURRENCE-ID;TZID=Europe/Berlin:20261223T165000') => ev('UID:violin@test', rid,
  'DTSTART;TZID=Europe/Berlin:20261223T165000', 'DTEND;TZID=Europe/Berlin:20261223T173500', 'SUMMARY:Geigen', 'STATUS:CANCELLED');

const scenarios = {
  weekly: cal(ev(...VIOLIN)),
  exdateTzid: cal(ev(...VIOLIN, 'EXDATE;TZID=Europe/Berlin:20261223T165000')),
  exdateUtc: cal(ev(...VIOLIN, 'EXDATE:20261223T155000Z')),
  exdateDate: cal(ev(...VIOLIN, 'EXDATE;VALUE=DATE:20261223')),
  exdateFloating: cal(ev(...VIOLIN, 'EXDATE:20261223T165000')),
  exdateList: cal(ev(...VIOLIN, 'EXDATE;TZID=Europe/Berlin:20261216T165000,20261223T165000')),
  exdateWindows: cal(ev(...VIOLIN, 'EXDATE;TZID="W. Europe Standard Time":20261223T165000')),
  cancelledAfterMaster: cal(ev(...VIOLIN), cancel23()),
  cancelledBeforeMaster: cal(cancel23(), ev('UID:other@test', 'DTSTART:20261222T090000Z', 'SUMMARY:Anderes'), ev(...VIOLIN)),
  cancelledUtcRid: cal(ev(...VIOLIN), cancel23('RECURRENCE-ID:20261223T155000Z')),
  // Moved to Thursday morning; the Wednesday slot must disappear.
  moved: cal(ev(...VIOLIN), ev('UID:violin@test', 'RECURRENCE-ID;TZID=Europe/Berlin:20261223T165000',
    'DTSTART;TZID=Europe/Berlin:20261224T100000', 'DTEND;TZID=Europe/Berlin:20261224T104500', 'SUMMARY:Geigen (verlegt)')),
  // Only the title changes, no DTEND: keeps the series duration.
  renamed: cal(ev(...VIOLIN), ev('UID:violin@test', 'RECURRENCE-ID;TZID=Europe/Berlin:20261216T165000',
    'DTSTART;TZID=Europe/Berlin:20261216T165000', 'SUMMARY:Geigen Vorspiel')),
  untilUtc: cal(ev(...VIOLIN.slice(0, -1), 'RRULE:FREQ=WEEKLY;UNTIL=20261216T235959Z')),
  cancelledSeries: cal(ev(...VIOLIN, 'STATUS:CANCELLED')),
  duplicateResource: cal(ev(...VIOLIN), ev(...VIOLIN.map(l => (l.startsWith('DTSTAMP') ? 'DTSTAMP:20261210T080000Z' : l)), 'EXDATE;TZID=Europe/Berlin:20261223T165000')),
  // Summer start: 16:50 CEST must stay 16:50 local after the switch to CET (25.10.2026).
  dstAutumn: cal(ev('UID:autumn@test', 'DTSTART;TZID=Europe/Berlin:20261014T165000', 'DTEND;TZID=Europe/Berlin:20261014T173500',
    'SUMMARY:Herbst', 'RRULE:FREQ=WEEKLY;COUNT=4', 'EXDATE;TZID=Europe/Berlin:20261028T165000')),
  // Winter start, crossing the switch to CEST (28.03.2027).
  dstSpring: cal(ev('UID:spring@test', 'DTSTART;TZID=Europe/Berlin:20270317T165000', 'DTEND;TZID=Europe/Berlin:20270317T173500',
    'SUMMARY:Frühling', 'RRULE:FREQ=WEEKLY;COUNT=3', 'EXDATE:20270331T145000Z')),
  // Stored in UTC by the client but meant as 16:15 local; summer exception in local time.
  utcSeries: cal(ev('UID:harp@test', 'DTSTART:20270317T151500Z', 'DURATION:PT45M', 'SUMMARY:Harfe',
    'RRULE:FREQ=WEEKLY;COUNT=3', 'EXDATE:20270331T141500Z')),
  // 00:30 local on Thursdays is still Wednesday in UTC.
  lateWeekday: cal(ev('UID:late@test', 'DTSTART;TZID=Europe/Berlin:20261203T003000', 'DURATION:PT1H',
    'SUMMARY:Spät', 'RRULE:FREQ=WEEKLY;BYDAY=TH;COUNT=2')),
  allDaySeries: cal(ev('UID:allday@test', 'DTSTART;VALUE=DATE:20261202', 'DTEND;VALUE=DATE:20261203', 'SUMMARY:Ganztag',
    'RRULE:FREQ=WEEKLY;COUNT=3', 'EXDATE;VALUE=DATE:20261209')),
  single: cal(ev('UID:single@test', 'DTSTART;TZID=Europe/Berlin:20261223T083000', 'DTEND;TZID=Europe/Berlin:20261223T100000', 'SUMMARY:Einkaufen \\, Markt')),
  singleFloating: cal(ev('UID:float@test', 'DTSTART:20261223T104500', 'DTEND:20261223T114500', 'SUMMARY:Friseur')),
  singleCancelled: cal(ev('UID:gone@test', 'DTSTART:20261223T090000Z', 'SUMMARY:Abgesagt', 'STATUS:CANCELLED')),
  folded: cal(ev('UID:fold@test', 'DTSTART;TZID=Europe/Berlin:20261223T083000', 'DTEND;TZID=Europe/Berlin:20261223T1',
    ' 00000', 'SUMMARY:Lang', ' er Titel', 'BEGIN:VALARM', 'TRIGGER:-PT15M', 'SUMMARY:Alarm', 'END:VALARM')),

  // ── Open-ended series (checked within a date range, see OPEN_ENDED in calendar-sync.test.cjs) ──
  // Anonymised production record (Dec 2026): weekly lesson stored by the client in UTC,
  // 15:50–16:35 Berlin, no COUNT/UNTIL, two exceptions in one comma-separated EXDATE.
  // The node-ical/rrule parser showed it at 16:50 under TZ=Europe/Berlin and kept 23.12./30.12.
  prodUtcWeekly: cal(ev('UID:anon-weekly@test', 'DTSTAMP:20261211T114032Z', 'DTSTART:20261118T145000Z',
    'DTEND:20261118T153500Z', 'RRULE:FREQ=WEEKLY;BYDAY=WE', 'EXDATE:20261223T145000Z,20261230T145000Z',
    'LAST-MODIFIED:20261211T114032Z', 'SUMMARY:Geigen')),
  // Same record with the exceptions spread over several EXDATE properties, one value repeated.
  prodUtcWeeklyMultiExdate: cal(ev('UID:anon-weekly-multi@test', 'DTSTART:20261118T145000Z', 'DTEND:20261118T153500Z',
    'RRULE:FREQ=WEEKLY;BYDAY=WE', 'EXDATE:20261223T145000Z', 'EXDATE:20261230T145000Z', 'EXDATE:20261223T145000Z,20261230T145000Z',
    'SUMMARY:Geigen')),
  // Several EXDATE properties with TZID, repeated values and a list (series with explicit time zone).
  tzidMultiExdate: cal(ev('UID:anon-tzid-multi@test', 'DTSTART;TZID=Europe/Berlin:20261118T155000',
    'DTEND;TZID=Europe/Berlin:20261118T163500', 'RRULE:FREQ=WEEKLY;BYDAY=WE',
    'EXDATE;TZID=Europe/Berlin:20261223T155000', 'EXDATE;TZID=Europe/Berlin:20261223T155000',
    'EXDATE;TZID=Europe/Berlin:20261230T155000,20261223T155000', 'SUMMARY:Geigen')),
  // Anonymised production record (Dec 2026): Friday series 15:50 Berlin whose EXDATE list also holds
  // repeated values one hour off (14:50). Only exact matches are exceptions; the off values must not
  // be "corrected", so 01.01.2027 (EXDATE 14:50 only) stays visible. The source calendar decides.
  prodTzidOffExdate: cal(ev('UID:anon-friday@test', 'DTSTART;TZID=Europe/Berlin:20261218T155000',
    'DTEND;TZID=Europe/Berlin:20261218T163500', 'SEQUENCE:10', 'RRULE:FREQ=WEEKLY',
    'EXDATE;TZID=Europe/Berlin:20261225T155000,20261218T145000,20261218T145000,20261218T145000,20261218T145000,' +
      '20261218T155000,20270101T145000,20270101T145000',
    'LAST-MODIFIED:20261218T005031Z', 'STATUS:CONFIRMED', 'SUMMARY:Geigen')),
};

if (require.main === module) {
  Date.now = () => NOW;
  const { parseICSEvents } = require('../dist/widgets/caldav');
  const out = {};
  for (const [name, ics] of Object.entries(scenarios)) {
    out[name] = parseICSEvents(ics, '#112233', 'Test').map(e => [e.start, e.end, e.title, e.allDay]);
  }
  process.stdout.write(JSON.stringify(out));
}
module.exports = { scenarios, NOW, cal, ev, VIOLIN };
