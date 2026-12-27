import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import TimetablePage from './page';

// The 45-cell grid is relatively expensive to query under parallel CI load.
vi.setConfig({ testTimeout: 20000 });

vi.mock('@/components/ui/PageHeader', () => ({ default: () => <h1>Stundenpläne</h1> }));
// Use the real parent auth hook, with a deterministic PIN dialog.
vi.mock('@/components/ui/PinModal', () => ({ default: ({ verify, onSuccess, onCancel }: any) => (
  <div><button onClick={async () => { if (await verify('1234')) onSuccess(); }}>PIN bestätigen</button>
    <button onClick={onCancel}>PIN abbrechen</button></div>
) }));

const kid = { id: 'kid', name: 'Kind', role: 'child', color: '#123456', avatar: 'K' };
const lesson = { name: 'Deutsch', bg: '#fde8e3', fg: '#d4432f' };
let plans: Record<string, any>;
let loadStatus: number;
let writeStatus: number;
let pinStatus: number;
const calls = vi.fn(async (url: string, init?: RequestInit) => {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  if (url.includes('/api/users')) return json([kid]);
  if (url.endsWith('verify-parent-pin')) return json({ valid: pinStatus === 200, token: 'test-token' }, pinStatus);
  if (init?.method === 'PUT') return json({}, writeStatus);
  if (url.endsWith('subject-colors')) return json({});
  return json(plans, loadStatus);
});
beforeEach(() => {
  plans = {};
  loadStatus = writeStatus = pinStatus = 200;
  calls.mockClear();
  localStorage.clear();
  vi.stubGlobal('fetch', calls);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const writes = () => calls.mock.calls.filter(([, init]) => init?.method === 'PUT');
async function enterEdit() {
  const button = await screen.findByRole('button', { name: 'Stundenplan bearbeiten' });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(button);
  fireEvent.click(await screen.findByRole('button', { name: 'PIN bestätigen' }));
  await screen.findByRole('button', { name: 'Bearbeitung beenden' });
}
it('has explicit parent-only edit mode; cancelling does not unlock it', async () => {
  render(<TimetablePage />);
  const cell = await screen.findByRole('button', { name: 'Mo, 1. Stunde' });
  expect((cell as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByText('Stundenplan bearbeiten'));
  fireEvent.click(await screen.findByText('PIN abbrechen'));
  await waitFor(() => expect(screen.queryByText('PIN abbrechen')).toBeNull());
  expect((cell as HTMLButtonElement).disabled).toBe(true);
  await enterEdit();
  expect((cell as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(screen.getByText('Bearbeitung beenden'));
  expect((cell as HTMLButtonElement).disabled).toBe(true);
  expect(writes()).toHaveLength(0);
});
it('does not present a failed load as an empty timetable', async () => {
  loadStatus = 500;
  render(<TimetablePage />);
  expect((await screen.findByRole('alert')).textContent).toContain('konnten nicht geladen werden');
  expect(screen.queryByText('Noch kein Stundenplan eingetragen.')).toBeNull();
  expect((screen.getByText('Stundenplan bearbeiten') as HTMLButtonElement).disabled).toBe(true);
});
it('keeps unsaved edits open and only updates confirmed data', async () => {
  plans = { kid: { Mo_0: lesson } };
  render(<TimetablePage />);
  await screen.findByRole('button', { name: 'Mo, 1. Stunde: Deutsch' });
  await enterEdit();
  fireEvent.click(screen.getByRole('button', { name: 'Mo, 1. Stunde: Deutsch' }));
  fireEvent.change(screen.getByPlaceholderText('z.B. Englisch'), { target: { value: 'Mathe' } });
  writeStatus = 500;
  fireEvent.click(screen.getByText('Speichern'));
  expect((await screen.findByRole('alert')).textContent).toContain('nicht gespeichert');
  expect(screen.getByRole('button', { name: 'Mo, 1. Stunde: Deutsch' })).toBeTruthy();
  expect(writes()).toHaveLength(1);
  writeStatus = 200;
  fireEvent.click(screen.getByText('Speichern'));
  await screen.findByRole('button', { name: 'Mo, 1. Stunde: Mathe' });
  await waitFor(() => expect(screen.queryByPlaceholderText('z.B. Englisch')).toBeNull());
  expect(writes()).toHaveLength(3);
});
it('discovers legacy data even with the premature migration flag; restores only explicitly', async () => {
  localStorage.setItem('family_timetables', JSON.stringify({ kid: { Mo_0: lesson } }));
  localStorage.setItem('family_timetables_migrated_v2', 'true');
  render(<TimetablePage />);
  await screen.findByText(/Eine ältere lokale Kopie/);
  expect(writes()).toHaveLength(0);
  await enterEdit();
  fireEvent.click(screen.getByText('Lokalen Stundenplan wiederherstellen'));
  await screen.findByText('Lokaler Stundenplan wiederhergestellt.');
  expect(writes()).toHaveLength(1);
  const init = writes()[0][1]!;
  expect(new Headers(init.headers).get('If-None-Match')).toBe('*');
  expect(JSON.parse(init.body as string)).toEqual({ Mo_0: lesson, Mo_1: lesson });
  expect(localStorage.getItem('family_timetables')).not.toBeNull();
});
it('never offers legacy overwrite when an empty server row already exists', async () => {
  plans = { kid: {} };
  localStorage.setItem('family_timetables', JSON.stringify({ kid: { Mo_0: lesson } }));
  render(<TimetablePage />);
  await screen.findByText('Noch kein Stundenplan eingetragen.');
  expect(screen.queryByText(/Eine ältere lokale Kopie/)).toBeNull();
  expect(writes()).toHaveLength(0);
});
