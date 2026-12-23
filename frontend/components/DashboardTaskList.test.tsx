import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TaskList, type DailyRow } from './DashboardTaskList';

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

it('shows relevant tasks first and folds later tasks into one line', () => {
  render(<TaskList rows={rows()} clock="14:00" today="2026-12-23" remote />);
  expect(lines()).toEqual(['Brotdose', 'Geige üben', 'Hausaufgaben', 'Wäsche', 'Später · 2 Aufgaben']);
  expect(screen.getByText('Nachholen')).toBeTruthy();
  expect(screen.getByText('Verpasst')).toBeTruthy();
  expect(screen.getByText('Wartet auf Eltern')).toBeTruthy();
  expect(screen.getByText('ab 16:00')).toBeTruthy();
  expect(screen.queryByText('Bett machen')).toBeNull();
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

it('keeps the space limit and counts every hidden task', () => {
  height = 80;
  render(<TaskList rows={rows()} clock="14:00" today="2026-12-23" remote />);
  // 80px: (80 - 21) / 25 = 2 rows plus "+ N weitere".
  expect(lines()).toEqual(['Brotdose', 'Geige üben']);
  expect(screen.getByText('+ 4 weitere')).toBeTruthy();
  height = 400;
});

it('regroups when the clock passes a window', () => {
  const { rerender } = render(<TaskList rows={rows()} clock="15:59" today="2026-12-23" remote />);
  expect(screen.queryByText('Bett machen')).toBeNull();
  rerender(<TaskList rows={rows()} clock="16:00" today="2026-12-23" remote />);
  expect(lines()[0]).toBe('Bett machen');
  expect(screen.getByText('Abgelaufen')).toBeTruthy();
});
