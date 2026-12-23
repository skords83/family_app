import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { planTaskList, TaskList, type DailyRow } from './DashboardTaskList';

let height = 400;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-23T13:00:00Z'));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private cb: (e: { contentRect: { height: number } }[]) => void) {}
      observe() {
        this.cb([{ contentRect: { height } }]);
      }
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

let n = 0;
const row = (title: string, over: Partial<DailyRow> = {}): DailyRow => ({
  id: 'dt-' + n++,
  title,
  points: 1,
  assigned_to: 'u1',
  completed_at: null,
  date: '2026-12-23',
  available_from: null,
  due_time: '20:00',
  ...over,
});
const rows = () => [
  row('Bett machen', { available_from: '16:00' }),
  row('Ranzen packen', { available_from: '17:30' }),
  row('Brotdose', { available_from: '13:00', due_time: '15:00' }),
  row('Geige üben', { date: '2026-12-22' }),
  row('Wäsche', { date: '2026-12-22' }),
  row('Hausaufgaben', { pending: true }),
];

const lines = () => screen.getAllByText(/./, { selector: 'span.flex-1' }).map((e) => e.textContent);

it('shows current, catch-up and waiting tasks in groups and hides expired ones', () => {
  render(<TaskList rows={rows()} clock="14:00" today="2026-12-23" remote />);
  expect(lines()).toEqual(['Brotdose', 'Geige üben', 'Hausaufgaben', 'Später · 2 Aufgaben']);
  expect(screen.getByText('Jetzt erledigen')).toBeTruthy();
  expect(screen.getByText('Noch nachholen')).toBeTruthy();
  expect(screen.getByText('Eltern bestätigen')).toBeTruthy();
  expect(screen.getByText('bis 15:00')).toBeTruthy();
  expect(screen.getByText('Nachholen')).toBeTruthy();
  expect(screen.getByText('Wartet auf Eltern')).toBeTruthy();
  expect(screen.getByText('ab 16:00')).toBeTruthy();
  // "Wäsche" (yesterday, not catchable) is only on the child page.
  expect(screen.queryByText('Wäsche')).toBeNull();
  expect(screen.queryByText(/weitere/)).toBeNull();
  expect(screen.queryByText('Bett machen')).toBeNull();
});

it('needs no heading when only current tasks are relevant', () => {
  render(
    <TaskList
      rows={[row('Brotdose', { available_from: '13:00', due_time: '15:00' }), row('Bett machen', { available_from: '16:00' })]}
      clock="14:00"
      today="2026-12-23"
      remote
    />,
  );
  expect(lines()).toEqual(['Brotdose', 'Später · 1 Aufgabe']);
  expect(screen.queryByText('Jetzt erledigen')).toBeNull();
});

it('lists later tasks individually when nothing else is relevant', () => {
  render(
    <TaskList
      rows={[row('Bett machen', { available_from: '16:00' }), row('Ranzen packen', { available_from: '17:30' })]}
      clock="14:00"
      today="2026-12-23"
      remote
    />,
  );
  expect(lines()).toEqual(['Bett machen', 'Ranzen packen']);
  expect(screen.getAllByLabelText('Gesperrt')).toHaveLength(2);
});

it('only expired tasks leave a quiet note, not a list or a counter', () => {
  render(
    <TaskList
      rows={[row('Zähneputzen morgens', { available_from: '06:00', due_time: '08:00' }), row('Wäsche', { date: '2026-12-22' })]}
      clock="14:00"
      today="2026-12-23"
      remote
    />,
  );
  expect(screen.getByText('Gerade nichts offen')).toBeTruthy();
  expect(screen.queryByText('Wäsche')).toBeNull();
  expect(screen.queryByText(/weitere/)).toBeNull();
});

it('keeps the space limit, keeps the later summary and counts every hidden task once', () => {
  height = 80;
  render(<TaskList rows={rows()} clock="14:00" today="2026-12-23" remote />);
  // 80px: one current task (25) + later summary (25) + "+ N weitere" (21).
  expect(lines()).toEqual(['Brotdose', 'Später · 2 Aufgaben']);
  // Hidden: catch-up and waiting. Expired "Wäsche" is never counted.
  expect(screen.getByText('+ 2 weitere')).toBeTruthy();
  height = 400;
});

it('gives up the later summary before the last current task', () => {
  height = 50;
  render(<TaskList rows={rows()} clock="14:00" today="2026-12-23" remote />);
  expect(lines()).toEqual(['Brotdose']);
  // catch-up + waiting + 2 later tasks.
  expect(screen.getByText('+ 4 weitere')).toBeTruthy();
  height = 400;
});

it('plan never loses or duplicates a task at any height', () => {
  const mk = (k: number, p: string) => Array.from({ length: k }, (_, i) => row(p + i));
  for (const [a, b, c, later] of [
    [5, 3, 2, 4],
    [1, 0, 0, 0],
    [0, 4, 0, 2],
    [2, 2, 2, 0],
  ])
    for (let h = 0; h <= 400; h += 7) {
      const sections = [
        { kind: 'now' as const, title: 'Jetzt erledigen', rows: mk(a, 'n') },
        { kind: 'catchup' as const, title: 'Noch nachholen', rows: mk(b, 'c') },
        { kind: 'waiting' as const, title: 'Eltern bestätigen', rows: mk(c, 'w') },
      ];
      const plan = planTaskList(sections, later, h);
      const ids = plan.shown.flatMap((s) => s.rows.map((r) => r.id));
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.length + plan.hidden).toBe(a + b + c + (plan.summary ? 0 : later));
      // Current tasks are never pushed out by lower groups.
      const firstHidden = sections.flatMap((s) => s.rows).findIndex((r) => !ids.includes(r.id));
      if (firstHidden >= 0) expect(ids.length).toBe(firstHidden);
    }
});

it('regroups when the clock passes a window', () => {
  const { rerender } = render(<TaskList rows={rows()} clock="14:00" today="2026-12-23" remote />);
  expect(screen.queryByText('Bett machen')).toBeNull();
  expect(lines()[0]).toBe('Brotdose');
  rerender(<TaskList rows={rows()} clock="16:00" today="2026-12-23" remote />);
  expect(lines()[0]).toBe('Bett machen');
  // Brotdose (until 15:00) is over now and leaves the dashboard.
  expect(screen.queryByText('Brotdose')).toBeNull();
});
