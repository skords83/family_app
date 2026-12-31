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

it('shows current tasks as tiles and summarises the other groups', () => {
  const { container } = render(<TaskList rows={rows()} clock="14:00" today="2026-12-23" remote />);
  expect(container.querySelector('.dashboard-task-tiles')).toBeTruthy();
  expect(screen.getByText('Brotdose')).toBeTruthy();
  expect(screen.getByText('bis 15:00')).toBeTruthy();
  expect(screen.getByText(/1 nachholen/)).toBeTruthy();
  expect(screen.getByText(/1 Eltern bestätigen/)).toBeTruthy();
  expect(screen.getByText('Später · 2 Aufgaben').parentElement?.textContent).toContain('ab 16:00');
  for (const title of ['Geige üben', 'Wäsche', 'Hausaufgaben', 'Bett machen']) expect(screen.queryByText(title)).toBeNull();
});

it('does not present future tasks individually or expired tasks as due', () => {
  render(<TaskList rows={[row('Bett machen', { available_from: '16:00' }), row('Zähneputzen morgens', {due_time: '08:00'})]} clock="14:00" today="2026-12-23" remote />);
  expect(screen.getByText('Du hast gerade frei!')).toBeTruthy();
  expect(screen.getByText('Nächste Aufgabe ab 16:00')).toBeTruthy();
  expect(screen.queryByText('Bett machen')).toBeNull();
  expect(screen.queryByText('Zähneputzen morgens')).toBeNull();
});

it('uses a compact list and explicitly counts hidden current tasks', () => {
  height = 110;
  const tasks = Array.from({ length: 6 }, (_, i) => row('Aufgabe ' + i));
  const { container } = render(<TaskList rows={tasks} clock="14:00" today="2026-12-23" remote />);
  expect(container.querySelector('.dashboard-task-list')).toBeTruthy();
  expect(container.querySelectorAll('.dashboard-task')).toHaveLength(2);
  expect(screen.getByText('+ 4 weitere aktuelle Aufgaben')).toBeTruthy();
  height = 400;
});

it('regroups when the next time window opens', () => {
  const { rerender } = render(<TaskList rows={rows()} clock="14:00" today="2026-12-23" remote />);
  expect(screen.getByText('Brotdose')).toBeTruthy();
  rerender(<TaskList rows={rows()} clock="16:00" today="2026-12-23" remote />);
  expect(screen.getByText('Bett machen')).toBeTruthy();
  expect(screen.queryByText('Brotdose')).toBeNull();
});

it('counts repeated catch-up titles only once, including a repeated ID', () => {
  const first = row('Geige üben', {date:'2026-12-22'});
  render(<TaskList rows={[first, first, row('Geige üben', {date:'2026-12-20'}), row('Zimmer aufräumen',{date:'2026-12-21'})]} clock="14:00" remote />);
  expect(screen.getByText(/2 nachholen/)).toBeTruthy();
  expect(screen.queryByText('Geige üben')).toBeNull();
});
