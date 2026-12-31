import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ChildTaskBoard, type BoardRow } from './ChildTaskBoard';
import type { BoardTask } from '@/hooks/useDonetickBoard';

afterEach(cleanup);

const today = '2026-12-23';
let next = 1;
function row(over: Partial<BoardRow> = {}): BoardRow {
  return {
    id: next++,
    title: 'Zähneputzen abends',
    date: today,
    start: '18:00',
    due: '20:00',
    pending: false,
    available: false,
    blocked: false,
    ...over,
  };
}
function done(title: string, points = 0): BoardTask {
  return {
    id: 'dt-' + next++,
    title,
    assigned_to: 'u1',
    date: today,
    due_time: null,
    available_from: null,
    approval: false,
    pending: false,
    completed_at: '2026-12-23T07:00:00Z',
    points,
  };
}
function show(list: BoardRow[], extra: Partial<Parameters<typeof ChildTaskBoard>[0]> = {}) {
  const onDone = vi.fn();
  render(
    <ChildTaskBoard
      list={list}
      done={[]}
      today={today}
      now="14:00"
      unlocked={false}
      busy={false}
      loaded
      onDone={onDone}
      {...extra}
    />,
  );
  return onDone;
}
const section = (name: string) => screen.queryByRole('region', { name });

it('splits into now, catch-up, later and done', () => {
  show(
    [
      row({ title: 'Brotdose', start: '13:00', due: '15:00' }),
      row({ title: 'Geige üben', date: '2026-12-22', start: null }),
      row({ title: 'Wäsche', date: '2026-12-22', start: null }),
      row({ title: 'Bett machen', start: '16:00' }),
      row({ title: 'Hausaufgaben', pending: true }),
    ],
    { done: [done('Zimmer aufräumen', 5)] },
  );
  expect(within(section('Jetzt erledigen')!).getByText('Brotdose')).toBeTruthy();
  const back = section('Noch nachholen')!;
  expect(within(back).getByText('Nachholen · von gestern')).toBeTruthy();
  expect(within(back).getByLabelText('1 Aufgaben')).toBeTruthy();
  expect(within(back).queryByText('Wäsche')).toBeNull();
  const over = section('Zeit vorbei')!;
  expect(within(over).getByLabelText('1 Aufgaben')).toBeTruthy();
  expect(within(over).queryByText('Wäsche')).toBeNull();
  fireEvent.click(within(over).getByRole('button'));
  expect(within(over).getByText('Nicht mehr möglich · von gestern')).toBeTruthy();
  const finished = section('Geschafft')!;
  expect(within(finished).getByText('Wartet auf Eltern')).toBeTruthy();
  expect(within(finished).getByText('+5 Pkt.')).toBeTruthy();
  expect(within(finished).getByLabelText('2 Aufgaben')).toBeTruthy();
});

it('later tasks are collapsed with count and next start, and expand on tap', () => {
  show([row({ title: 'Bett machen', start: '16:00' }), row({ title: 'Ranzen', start: '17:30' })]);
  const later = section('Kommt später')!;
  const toggle = within(later).getByRole('button');
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(within(later).getByText('· ab 16:00')).toBeTruthy();
  expect(within(later).getByLabelText('2 Aufgaben')).toBeTruthy();
  expect(screen.queryByText('Bett machen')).toBeNull();
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByText('Bett machen')).toBeTruthy();
  expect(screen.getByText('Ab 17:30')).toBeTruthy();
  fireEvent.click(toggle);
  expect(screen.queryByText('Bett machen')).toBeNull();
  expect(screen.getByText('Gerade gibt es nichts zu tun.')).toBeTruthy();
});

it('without NFC grant a current task asks for the figure; with grant the server decides', () => {
  const task = row({ title: 'Brotdose', start: '13:00', due: '15:00', available: true });
  show([task]);
  expect(screen.getByText('Figur auflegen')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /als erledigt/ })).toBeNull();
  cleanup();
  const onDone = show([task], { unlocked: true });
  fireEvent.click(screen.getByRole('button', { name: 'Brotdose als erledigt markieren' }));
  expect(onDone).toHaveBeenCalledWith(task);
  cleanup();
  show([{ ...task, available: false }], { unlocked: true });
  expect(screen.queryByRole('button', { name: /als erledigt/ })).toBeNull();
  expect(screen.getByText('Eltern fragen')).toBeTruthy();
});

it('blocked and pending tasks are never offered as doable', () => {
  show(
    [
      row({ title: 'Blockiert', blocked: true, available: true, start: '20:00' }),
      row({ title: 'Wartend', pending: true, available: true }),
    ],
    { unlocked: true },
  );
  expect(screen.queryByRole('button', { name: /als erledigt/ })).toBeNull();
  expect(within(section('Jetzt erledigen')!).getByText('Eltern fragen')).toBeTruthy();
  expect(within(section('Geschafft')!).getByText('Wartend')).toBeTruthy();
});

it('expired task without server permission has no button, catch-up waits for today\'s start', () => {
  show(
    [
      row({ title: 'Zähneputzen morgens', start: '06:00', due: '08:00' }),
      row({ title: 'Harfe üben', date: '2026-12-21', start: '15:00' }),
    ],
    { unlocked: true },
  );
  const over = section('Zeit vorbei')!;
  fireEvent.click(within(over).getByRole('button'));
  expect(within(over).getAllByText('Zeit vorbei')).toHaveLength(2);
  expect(screen.queryByRole('button', { name: /als erledigt/ })).toBeNull();
  expect(screen.getByText('Ab 15:00')).toBeTruthy();
  expect(screen.getByText('Nachholen · von Montag')).toBeTruthy();
});

it('empty day and completed day', () => {
  show([]);
  expect(screen.getByText('Heute keine Aufgaben.')).toBeTruthy();
  expect(section('Jetzt erledigen')).toBeNull();
  expect(section('Kommt später')).toBeNull();
  cleanup();
  show([], { done: [done('Bett machen'), done('Brotdose', 2)] });
  expect(screen.getByText('Alles geschafft für heute!')).toBeTruthy();
  expect(within(section('Geschafft')!).getByLabelText('2 Aufgaben')).toBeTruthy();
});

it('shows nothing misleading while still loading', () => {
  show([], { loaded: false });
  expect(screen.queryByText('Heute keine Aufgaben.')).toBeNull();
});

it('orders the groups now, catch-up, later, done, over; every task exactly once', () => {
  const list = [
    row({ title: 'Brotdose', start: '13:00', due: '15:00' }),
    row({ title: 'Geige üben', date: '2026-12-22', start: null }),
    row({ title: 'Wäsche', date: '2026-12-22', start: null }),
    row({ title: 'Zähneputzen morgens', start: '06:00', due: '08:00' }),
    row({ title: 'Bett machen', start: '16:00' }),
    row({ title: 'Hausaufgaben', pending: true }),
  ];
  show(list, { done: [done('Zimmer aufräumen', 5)], unlocked: true });
  const order = [...document.querySelectorAll('section')].map((s) => s.getAttribute('aria-label'));
  expect(order).toEqual(['Jetzt erledigen', 'Noch nachholen', 'Kommt später', 'Geschafft', 'Zeit vorbei']);
  // Catch-up open, later and over folded by default.
  expect(within(section('Kommt später')!).getByRole('button').getAttribute('aria-expanded')).toBe('false');
  const over = section('Zeit vorbei')!;
  expect(within(over).getByRole('button').getAttribute('aria-expanded')).toBe('false');
  expect(within(over).getByLabelText('2 Aufgaben')).toBeTruthy();
  fireEvent.click(within(section('Kommt später')!).getByRole('button'));
  fireEvent.click(within(over).getByRole('button'));
  for (const t of list) expect(screen.getAllByText(t.title)).toHaveLength(1);
  // Over is neutral: no action, no warning colours.
  expect(within(over).queryByRole('button', { name: /als erledigt/ })).toBeNull();
  expect(over.innerHTML).not.toMatch(/red-|rose-/);
});

it('hides empty catch-up and over groups', () => {
  show([row({ title: 'Brotdose', start: '13:00', due: '15:00' })]);
  expect(section('Noch nachholen')).toBeNull();
  expect(section('Zeit vorbei')).toBeNull();
});

it('moves a task from now to over when its window closes', () => {
  const list = [row({ title: 'Brotdose', start: '13:00', due: '15:00' })];
  const { rerender } = render(
    <ChildTaskBoard list={list} done={[]} today={today} now="14:59" unlocked={false} busy={false} loaded onDone={vi.fn()} />,
  );
  expect(within(section('Jetzt erledigen')!).getByText('Brotdose')).toBeTruthy();
  rerender(<ChildTaskBoard list={list} done={[]} today={today} now="15:01" unlocked={false} busy={false} loaded onDone={vi.fn()} />);
  expect(section('Jetzt erledigen')).toBeNull();
  expect(within(section('Zeit vorbei')!).getByLabelText('1 Aufgaben')).toBeTruthy();
});

it('groups repeated catch-up appointments with explicit access to each distinct task', () => {
  const first = row({title:'Geige üben',date:'2026-12-20',start:null,available:true});
  const second = row({title:'Geige üben',date:'2026-12-22',start:null,available:true});
  const onDone = show([first,first,second],{unlocked:true});
  const back = section('Noch nachholen')!;
  expect(within(back).getAllByText('Geige üben')).toHaveLength(1);
  expect(within(back).getByLabelText('1 Aufgaben')).toBeTruthy();
  fireEvent.click(within(back).getByText('Weitere offene Termine: 1'));
  expect(within(back).getAllByText('Geige üben')).toHaveLength(2);
  fireEvent.click(within(back).getAllByRole('button',{name:/als erledigt markieren/})[1]);
  expect(onDone).toHaveBeenCalledWith(second);
});
