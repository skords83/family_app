import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import CalendarWidget from './CalendarWidget';
import MealsWidget from './MealsWidget';
import WasteWidget from './WasteWidget';
import { planCalendarDay, planMeals, startsIn, type DayEvent } from './dayPlan';
import { calendarFromResponse } from './calendarFeed';

vi.mock('@/hooks/useClientDate', () => ({ useClientDateStr: () => '2026-12-23' }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const today = '2026-12-23';
const at = (hhmm: string, day = today) => new Date(`${day}T${hhmm}:00`);
let n = 0;
const ev = (title: string, start: string, end: string, over: Partial<DayEvent> = {}): DayEvent => ({
  id: 'e' + n++,
  title,
  start: at(start).toISOString(),
  end: at(end).toISOString(),
  allDay: false,
  ...over,
});
const allDay = (title: string, day: string, endDay: string): DayEvent => ({
  id: 'e' + n++,
  title,
  start: day + 'T00:00:00.000Z',
  end: endDay + 'T00:00:00.000Z',
  allDay: true,
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(at('12:00'));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('plans the day: past counted, running highlighted, all-day separated, tomorrow previewed', () => {
  const events = [
    ev('Zahnarzt', '08:00', '09:00'),
    ev('Elternabend', '19:00', '21:00'),
    ev('Mittag mit Oma', '11:30', '12:30'),
    allDay('Ferien', '2026-12-21', '2027-01-06'),
    ev('Training', '17:00', '18:00', { start: at('17:00', '2026-12-24').toISOString(), end: at('18:00', '2026-12-24').toISOString() }),
    allDay('Heiligabend', '2026-12-24', '2026-12-25'),
  ];
  const day = planCalendarDay(events, today, at('12:00'));
  expect(day.past).toBe(1);
  expect(day.upcoming.map((e) => e.title)).toEqual(['Mittag mit Oma', 'Elternabend']);
  expect(day.running).toBe(true);
  expect(day.allDay.map((e) => e.title)).toEqual(['Ferien']);
  // A one-day all-day event does not spill into the next day.
  expect(day.tomorrow.map((e) => e.title)).toEqual(['Ferien', 'Heiligabend', 'Training']);
  const later = planCalendarDay(events, today, at('13:00'));
  expect(later.nextId).toBe(events[1].id);
  expect(later.running).toBe(false);
  expect(startsIn(events[1].start, at('18:35'))).toBe('in 25 Min.');
  expect(startsIn(events[1].start, at('16:20'))).toBe('in 2,5 Std.');
});

it('calendar: empty day is a single line, not a large empty card', () => {
  render(<CalendarWidget events={[]} fetched_at={new Date().toISOString()} now={at('12:00')} />);
  const card = screen.getByRole('region', { name: 'Termine heute' });
  expect(within(card).getByText('Heute keine Termine')).toBeTruthy();
  expect(card.getAttribute('style')).toContain('flex: 0 1 auto');
});

it('calendar: highlights the next event and hides ended ones', () => {
  const events = [ev('Zahnarzt', '08:00', '09:00'), ev('Fußball', '15:00', '16:30'), ev('Elternabend', '19:00', '21:00')];
  const { container } = render(<CalendarWidget events={events} fetched_at={new Date().toISOString()} now={at('14:30')} />);
  expect(screen.queryByText('Zahnarzt')).toBeNull();
  expect(screen.getByText(/1 vorbei/)).toBeTruthy();
  const next = container.querySelector('[data-next]')!;
  expect(within(next as HTMLElement).getByText('Fußball')).toBeTruthy();
  expect(within(next as HTMLElement).getByText('Als Nächstes · in 30 Min.')).toBeTruthy();
  expect(container.querySelectorAll('[data-next]')).toHaveLength(1);
});

it('calendar: a busy day keeps every event reachable by scrolling inside the card', () => {
  const events = Array.from({ length: 12 }, (_, i) => ev('Termin ' + i, `${String(13 + (i % 9)).padStart(2, '0')}:00`, '23:00'));
  render(<CalendarWidget events={events} fetched_at={new Date().toISOString()} now={at('12:00')} />);
  for (let i = 0; i < 12; i++) expect(screen.getByText('Termin ' + i)).toBeTruthy();
});

it('calendar: stale and failed data are marked, nothing is invented', () => {
  render(<CalendarWidget events={[]} degraded now={at('12:00')} />);
  expect(screen.getByText('nicht verfügbar')).toBeTruthy();
  expect(screen.getByText('Termine derzeit nicht verfügbar')).toBeTruthy();
  cleanup();
  render(<CalendarWidget events={[]} fetched_at={at('10:00').toISOString()} now={at('12:00')} />);
  expect(screen.getByText('möglicherweise veraltet · 10:00')).toBeTruthy();
});

it('calendar: a successful sync replaces the list, an outage keeps it marked as possibly outdated', () => {
  const lesson = ev('Geigen', '16:50', '17:35');
  const shop = ev('Einkaufen', '08:30', '10:00');
  const synced = at('11:58').toISOString();
  let state = calendarFromResponse({}, { events: [shop, lesson], fetched_at: synced, synced_at: synced, stale: false });
  expect(state).toEqual({ events: [shop, lesson], degraded: false, fetched_at: synced });

  // Instance deleted in the source: gone after the next successful sync, nothing kept from before.
  state = calendarFromResponse(state, { events: [shop], fetched_at: synced, synced_at: synced, stale: false });
  expect(state.events!.map((e) => e.title)).toEqual(['Einkaufen']);

  // Backend serves its last good data: shown with the time of the last successful source read.
  const later = at('12:20').toISOString();
  state = calendarFromResponse(state, { events: [shop], fetched_at: later, synced_at: synced, stale: true });
  expect(state).toEqual({ events: [shop], degraded: true, fetched_at: synced });
  render(<CalendarWidget {...state} now={at('12:00')} />);
  expect(screen.getByText('möglicherweise veraltet · 11:58')).toBeTruthy();
  expect(screen.queryByText('Geigen')).toBeNull();
  cleanup();

  // Backend unreachable (or 503 without data): keep the last list, mark it.
  expect(calendarFromResponse(state, null)).toEqual({ ...state, degraded: true });
  expect(calendarFromResponse(state, { error: 'Calendar data unavailable', events: [] })).toEqual({ ...state, degraded: true });

  // Recovery clears the marker.
  state = calendarFromResponse(state, { events: [shop], fetched_at: later, synced_at: later, stale: false });
  expect(state.degraded).toBe(false);
  render(<CalendarWidget {...state} now={at('12:20')} />);
  expect(screen.queryByText(/möglicherweise veraltet/)).toBeNull();
});

const recipe = (slot: 'Breakfast' | 'Lunch' | 'Dinner', recipeName: string, imageUrl: string | null = null) => ({
  id: slot + recipeName,
  date: today,
  slot,
  recipeName,
  imageUrl,
});
const plan = {
  [today]: {
    Breakfast: [recipe('Breakfast', 'Porridge')],
    Lunch: [recipe('Lunch', 'Linsensuppe', '/api/widgets/meals/image?url=x')],
    Dinner: [recipe('Dinner', 'Flammkuchen'), recipe('Dinner', 'Salat')],
  },
};

it('meals: next meal is highlighted with image, earlier ones fade, link to the full plan stays', () => {
  expect(planMeals(plan[today], at('12:00')).map((m) => [m.slot, m.next, m.past])).toEqual([
    ['Breakfast', false, true],
    ['Lunch', true, false],
    ['Dinner', false, false],
  ]);
  const { container } = render(<MealsWidget byDate={plan} fetched_at={new Date().toISOString()} now={at('12:00')} />);
  const next = container.querySelector('[data-next]') as HTMLElement;
  expect(within(next).getByText('Linsensuppe')).toBeTruthy();
  expect(next.querySelector('img')?.getAttribute('src')).toBe('/api/widgets/meals/image?url=x');
  // Only the highlighted meal loads an image.
  expect(container.querySelectorAll('img')).toHaveLength(1);
  expect(screen.getByText('Flammkuchen, Salat')).toBeTruthy();
  expect(screen.getByText('Porridge')).toBeTruthy();
  expect([...container.querySelectorAll('a')].every((a) => a.getAttribute('href') === '/meals')).toBe(true);
});

it('meals: after dinner time the last meal stays highlighted; empty day is one line', () => {
  expect(planMeals(plan[today], at('21:30')).find((m) => m.next)?.slot).toBe('Dinner');
  render(<MealsWidget byDate={{}} fetched_at={new Date().toISOString()} now={at('12:00')} />);
  expect(screen.getByText('Heute nichts geplant')).toBeTruthy();
});

const bin = (type: 'papier' | 'restmuell' | 'bioabfall', date: string) => ({
  id: type + date,
  source: 'test',
  type,
  date,
  title: type,
  fetched_at: new Date().toISOString(),
});

it('waste: upcoming collection is a single compact line', () => {
  render(
    <WasteWidget
      data={{ active: false, events: [bin('papier', '2026-12-28')], next: null, fetched_at: new Date().toISOString() }}
    />,
  );
  const hint = screen.getByRole('region', { name: 'Müllabfuhr' });
  expect(hint.textContent).toContain('Papiertonne');
  expect(hint.textContent).toContain('Sonntag rausstellen · Abfuhr Montag');
  expect(hint.textContent).toContain('in 4 Tagen');
});

it('waste: bins due tonight are highlighted; missing data takes one quiet line', () => {
  render(
    <WasteWidget
      data={{
        active: true,
        events: [bin('restmuell', '2026-12-24'), bin('bioabfall', '2026-12-24')],
        next: null,
        fetched_at: new Date().toISOString(),
      }}
    />,
  );
  expect(screen.getByText('Heute Abend rausstellen')).toBeTruthy();
  expect(screen.getByText('Restmüll + Biotonne')).toBeTruthy();
  expect(screen.getByRole('region', { name: 'Müllabfuhr' }).textContent).toContain('Abholung morgen ab 6:00 Uhr');
  cleanup();
  render(<WasteWidget data={undefined} />);
  expect(screen.getByText('Müllabfuhr · keine Termine bekannt')).toBeTruthy();
  cleanup();
  render(<WasteWidget data={{ active: false, events: [], next: null, fetched_at: '' } as never} />);
  expect(screen.getByText('Müllabfuhr · keine Termine bekannt')).toBeTruthy();
});
