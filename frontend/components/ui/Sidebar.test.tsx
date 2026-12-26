import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Sidebar from './Sidebar';

let pathname = '/';
vi.mock('next/navigation', () => ({ usePathname: () => pathname }));
vi.mock('../burn-in/NightControl', () => ({ NightControl: () => null }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
beforeEach(() => {
  pathname = '/';
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => [
    { id: 'p1', name: 'Eltern 1', role: 'parent', avatar: '👩', color: '#789b88' },
    { id: 'c1', name: 'Kind', role: 'child', avatar: '🐻', color: '#ab9872' },
  ] })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('shows the meal plan with the Lucide knife-and-fork icon at the size of the other icons', () => {
  render(<Sidebar />);
  const link = screen.getByRole('link', { name: 'Essensplan' });
  expect(link.querySelector('.ti-bowl')).toBeNull();
  const svg = link.querySelector('svg[data-nav-icon]')!;
  expect(svg.getAttribute('class')).toContain('lucide-utensils');
  expect(svg.getAttribute('width')).toBe('22');
  expect(svg.getAttribute('height')).toBe('22');
  expect(svg.getAttribute('stroke')).toBe('currentColor');
  // Other entries keep their webfont icons.
  expect(screen.getByRole('link', { name: 'Kalender' }).querySelector('.ti-calendar')).toBeTruthy();
});

it('keeps the same box and active state for the meal plan entry', () => {
  pathname = '/meals';
  render(<Sidebar />);
  const meals = screen.getByRole('link', { name: 'Essensplan' });
  const calendar = screen.getByRole('link', { name: 'Kalender' });
  expect(meals.className).toBe(calendar.className);
  expect(meals.style.width).toBe('44px');
  expect(meals.style.height).toBe('44px');
  expect(meals.style.color).toBe('rgb(255, 255, 255)');
  expect(meals.style.background).toBe('rgba(255, 255, 255, 0.13)');
  expect(calendar.style.color).toBe('rgba(255, 255, 255, 0.6)');
  pathname = '/';
});

it('shows the heating entry with the Lucide Heater icon at 22 px', () => {
  render(<Sidebar />);
  const link = screen.getByRole('link', { name: 'Heizung' });
  expect(link.querySelector('.ti-thermometer')).toBeNull();
  const svg = link.querySelector('svg[data-nav-icon]')!;
  expect(svg.getAttribute('class')).toContain('lucide-heater');
  expect(svg.getAttribute('width')).toBe('22');
  expect(svg.getAttribute('height')).toBe('22');
  expect(svg.getAttribute('stroke')).toBe('currentColor');
  expect(svg.getAttribute('stroke-width')).toBe('1.75');
});

it('keeps the same box, hover base and active state for the heating entry', () => {
  pathname = '/heating';
  render(<Sidebar />);
  const heating = screen.getByRole('link', { name: 'Heizung' });
  const calendar = screen.getByRole('link', { name: 'Kalender' });
  expect(heating.className).toBe(calendar.className);
  expect(heating.style.width).toBe('44px');
  expect(heating.style.height).toBe('44px');
  expect(heating.style.color).toBe('rgb(255, 255, 255)');
  expect(heating.style.background).toBe('rgba(255, 255, 255, 0.13)');
  expect(calendar.style.color).toBe('rgba(255, 255, 255, 0.6)');
  pathname = '/';
});

it('keeps the same family navigation and parent shortcuts on every page, including route changes', async () => {
  const { rerender } = render(<Sidebar />);
  const parent = await screen.findByRole('link', { name: 'Eltern 1 · Profil' });
  expect(parent.getAttribute('href')).toBe('/user?id=p1');
  expect(screen.queryByRole('link', { name: 'Kind · Profil' })).toBeNull();
  for (const route of ['/calendar', '/timetable', '/meals', '/shopping', '/heating', '/weather', '/user', '/members', '/admin']) {
    pathname = route;
    rerender(<Sidebar />);
    expect(screen.getByRole('navigation', { name: 'Hauptnavigation' }).classList.contains('family-sidebar')).toBe(true);
    expect(screen.getByRole('link', { name: 'Eltern 1 · Profil' })).toBe(parent);
  }
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
});
