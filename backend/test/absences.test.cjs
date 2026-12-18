const test = require('node:test');
const assert = require('node:assert/strict');
const { dishwasher, responsible, paused } = require('../dist/lib/absences');
const { excusedStep, planStep } = require('../dist/lib/donetickRollover');
const day = '2026-12-18';
const links = [2, 3, 4, 7].map((remote) => ({ remote, id: String(remote) }));
const task = { title: dishwasher, owner: 7, date: day, rotation: [2, 3, 4, 7], frequency: 'daily' };
const leave = (child, mode = 'sick') => ({ child: String(child), mode, day });
test('rotation wraps, respects multiple absences and keeps school-free children eligible', () => {
  const days = [leave(7), leave(2, 'away'), leave(3, 'grandparents'), leave(4, 'school')];
  assert.equal(responsible(task, links, days, day).remote, 4);
  assert.equal(
    responsible(
      task,
      links,
      links.map((c) => leave(c.id)),
      day,
    ),
    undefined,
  );
  assert.equal(responsible({ ...task, rotation: [] }, links, days, day), undefined);
  assert.equal(responsible({ ...task, pending: true }, links, days, day).remote, 7);
  assert.equal(responsible(task, links, days, '2026-12-19').remote, 7);
});
test('illness, absence, individual school closure and overdue work', () => {
  const school = [leave(2, 'school')];
  assert.equal(paused(school, '2', 'Schulranzen packen', '2026-12-17'), true);
  assert.equal(paused(school, '2', 'Schulranzen packen', day), false);
  assert.equal(paused(school, '2', 'Brotdose auspacken', day), true);
  assert.equal(paused(school, '2', 'Geige üben', day), false);
  assert.equal(paused([leave(2)], '2', 'Zähneputzen morgens', day), false);
  assert.equal(paused([leave(2, 'away')], '2', 'Zähneputzen morgens', day), true);
  assert.equal(paused([leave(2)], '2', 'Zimmer aufräumen', day), true);
  const earlier = { ...task, title: 'Geige üben', date: '2026-12-16' };
  assert.equal(responsible(earlier, links, [leave(7)], day), undefined);
  assert.equal(responsible(earlier, links, [leave(7)], '2026-12-19').remote, 7);
});
test('only excused fixed tasks may advance without points, across DST', () => {
  const row = {
    name: 'Bett ab- und beziehen',
    assignedTo: 2,
    frequency: 14,
    frequencyMetadata: { timezone: 'Europe/Berlin', unit: 'days' },
    frequencyType: 'interval',
    points: 5,
    status: 0,
    isActive: true,
    isRolling: false,
    id: 1,
    syncVersion: 33,
    assignStrategy: 'keep_last_assigned',
    nextDueDate: '2026-03-21T19:00:00+01:00',
  };
  const kids = new Set([2]);
  assert.equal(planStep(row, kids), undefined);
  assert.equal(excusedStep(row, kids).next, '2026-04-04T17:00:00.000Z');
  assert.equal(excusedStep({ ...row, status: 3 }, kids), undefined);
  assert.equal(excusedStep({ ...row, name: 'Unbekannt' }, kids), undefined);
});
