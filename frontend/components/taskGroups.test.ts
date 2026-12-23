// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { berlinNow, CATCH_UP_TITLES, classify, groupTasks, nextStart } from './taskGroups';

const today = '2026-12-23';
const t = (over: Record<string, unknown> = {}) => ({
  title: 'Zähneputzen abends',
  date: today,
  start: '18:00',
  due: '20:00',
  ...over,
});

describe('classify', () => {
  it('before, inside and after the window', () => {
    expect(classify(t(), today, '17:59')).toBe('later');
    expect(classify(t(), today, '18:00')).toBe('now');
    expect(classify(t(), today, '20:00')).toBe('now');
    expect(classify(t(), today, '20:01')).toBe('expired');
  });
  it('tasks without a window are due now', () => {
    expect(classify(t({ start: null, due: null }), today, '06:00')).toBe('now');
    expect(classify(t({ start: null }), today, '06:00')).toBe('now');
    expect(classify(t({ due: null }), today, '23:59')).toBe('now');
  });
  it('earlier days: catch-up only for the server allowlist', () => {
    expect(classify(t({ title: 'Geige üben', date: '2026-12-22' }), today, '10:00')).toBe('catchup');
    expect(classify(t({ date: '2026-12-22' }), today, '10:00')).toBe('expired');
  });
  it('a catch-up task before its start time stays in the catch-up group', () => {
    expect(classify(t({ title: 'Harfe üben', date: '2026-12-20', start: '15:00' }), today, '08:00')).toBe('catchup');
  });
  it('parent approval, blocked and done', () => {
    expect(classify(t({ pending: true }), today, '21:00')).toBe('waiting');
    expect(classify(t({ blocked: true }), today, '10:00')).toBe('now');
    expect(classify(t({ blocked: true, date: '2026-12-01' }), today, '10:00')).toBe('now');
    expect(classify(t({ done: true, pending: true }), today, '10:00')).toBe('done');
  });
  it('day change turns yesterday into catch-up or expired', () => {
    const geige = t({ title: 'Geige üben', start: null, due: '19:00' });
    expect(classify(geige, today, '18:00')).toBe('now');
    expect(classify(geige, '2026-12-24', '00:00')).toBe('catchup');
    expect(classify(t(), '2026-12-24', '00:00')).toBe('expired');
  });
});

describe('groupTasks', () => {
  const tasks = [
    t({ title: 'Zähneputzen morgens', start: '06:00', due: '08:00' }),
    t({ title: 'Brotdose', start: '13:00', due: '15:00' }),
    t({ title: 'Zimmer aufräumen', date: '2026-12-22', start: null }),
    t({ title: 'Wäsche', date: '2026-12-21', start: null }),
    t({ title: 'Hausaufgaben', start: null, due: '18:00', pending: true }),
    t({ title: 'Bett machen', start: '16:00', due: '19:00' }),
    t({ title: 'Ranzen packen', start: '17:00', due: '19:00' }),
  ];
  it('assigns every task to exactly one group', () => {
    const g = groupTasks(tasks, today, '14:00');
    const all = Object.values(g).flat();
    expect(all).toHaveLength(tasks.length);
    expect(new Set(all).size).toBe(tasks.length);
    expect(g.now.map((x) => x.title)).toEqual(['Brotdose']);
    expect(g.catchup.map((x) => x.title)).toEqual(['Zimmer aufräumen']);
    expect(g.expired.map((x) => x.title)).toEqual(['Wäsche', 'Zähneputzen morgens']);
    expect(g.later.map((x) => x.title)).toEqual(['Bett machen', 'Ranzen packen']);
    expect(g.waiting.map((x) => x.title)).toEqual(['Hausaufgaben']);
    expect(nextStart(g.later, today)).toBe('16:00');
  });
  it('empty input gives empty groups', () => {
    const g = groupTasks([], today, '10:00');
    expect(Object.values(g).every((x) => x.length === 0)).toBe(true);
    expect(nextStart(g.later, today)).toBeUndefined();
  });
});

it('Berlin clock independent of the device time zone', () => {
  expect(berlinNow(new Date('2026-12-23T23:30:00Z'))).toEqual({ today: '2026-12-24', time: '00:30' });
  expect(berlinNow(new Date('2026-07-01T21:59:00Z'))).toEqual({ today: '2026-07-01', time: '23:59' });
});

it('catch-up list matches the server allowlist', () => {
  const source = readFileSync(
    fileURLToPath(new URL('../../backend/src/lib/donetickActions.ts', import.meta.url)),
    'utf8',
  );
  const list = source.match(/const carry =[\s\S]*?\[([^\]]+)\]/)![1];
  const titles = [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]);
  expect([...titles].sort()).toEqual([...CATCH_UP_TITLES].sort());
});
