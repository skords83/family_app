import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import ParentOverview from './ParentOverview';
vi.mock('next/link', () => ({ default: ({href, children, ...rest}: any) => <a href={href} {...rest}>{children}</a> }));
afterEach(cleanup);
it('shows a useful parent landing even without appointments, with existing guarded destination links', () => {
  render(<ParentOverview events={[]} calendarAvailable board={{ enabled: true, tasks: [] }} />);
  expect(screen.getByText('Keine anstehenden eigenen oder Familientermine heute und morgen.')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Keine offenen Bestätigungen' }).getAttribute('href')).toBe('/admin');
  expect(screen.getByRole('link', { name: 'Heizung & Klima' }).getAttribute('href')).toBe('/heating');
  expect(screen.queryByRole('button')).toBeNull();
});
it('does not imply clear agenda or approvals on unavailable data', () => {
  render(<ParentOverview events={[]} calendarAvailable={false} board={{ error: 'offline', tasks: [] }} />);
  expect(screen.getByRole('status').textContent).toContain('nicht aktuell');
  expect(screen.getByText('Bestätigungsstatus nicht verfügbar')).toBeTruthy();
  expect(screen.queryByText('Keine offenen Bestätigungen')).toBeNull();
});
