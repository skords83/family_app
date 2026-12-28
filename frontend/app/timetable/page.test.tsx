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
let members: Array<typeof kid & { is_schoolchild?: boolean }>;
let loadStatus: number;
let writeStatus: number;
let pinStatus: number;
const calls = vi.fn(async (url: string, init?: RequestInit) => {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  if (url.includes('/api/users')) return json(members);
  if (url.endsWith('verify-parent-pin')) return json({ valid: pinStatus === 200, token: 'test-token' }, pinStatus);
  if (init?.method === 'PUT') return json({}, writeStatus);
  if (url.endsWith('subject-colors')) return json({});
  return json(plans, loadStatus);
});
beforeEach(() => {
  plans = {};
  members = [kid];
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

it('merges exactly the three permitted blocks and never adjacent hours across boundaries', async () => {
  const other = { ...lesson, name: 'Sport' };
  plans = { kid: {
    Mo_0: lesson, Mo_1: lesson, Mo_2: lesson, Mo_3: lesson,
    Mo_4: lesson, Mo_5: lesson, Mo_6: lesson, Mo_7: lesson, Mo_8: lesson,
    Di_0: lesson, Di_1: other, Di_2: other, Di_3: lesson,
    Di_4: lesson, Di_5: other,
  } };
  render(<TimetablePage />);
  for (const [first, row] of [[1, 2], [3, 4], [5, 6]]) {
    const cell = await screen.findByRole('button', { name: `Mo, ${first}. und ${first + 1}. Stunde: Deutsch` });
    expect(cell.style.gridRow).toBe(`${row} / span 2`);
    expect(cell.textContent).toBe('Deutsch');
  }
  for (const hour of [7, 8, 9]) {
    expect(screen.getByRole('button', { name: `Mo, ${hour}. Stunde: Deutsch` }).style.gridRow).toContain('span 1');
  }
  for (const [hour, name] of [[1, 'Deutsch'], [2, 'Sport'], [3, 'Sport'], [4, 'Deutsch'], [5, 'Deutsch'], [6, 'Sport']]) {
    expect(screen.getByRole('button', { name: `Di, ${hour}. Stunde: ${name}` }).style.gridRow).toContain('span 1');
  }
  expect(writes()).toHaveLength(0);
  await enterEdit();
  expect(screen.getByRole('button', { name: 'Mo, 4. Stunde: Deutsch' })).toBeTruthy();
  fireEvent.click(screen.getByText('Bearbeitung beenden'));
  expect(screen.getByRole('button', { name: 'Mo, 3. und 4. Stunde: Deutsch' })).toBeTruthy();
  expect(writes()).toHaveLength(0);
});

it.each([1, 3, 5])('offers explicit double entry starting at hour %i, without silently overwriting the next subject', async (hour) => {
  const start = hour - 1;
  const other = { ...lesson, name: 'Sport' };
  plans = { kid: { [`Mo_${start}`]: lesson, [`Mo_${start + 1}`]: other, Mo_8: other } };
  render(<TimetablePage />);
  await screen.findByRole('button', { name: `Mo, ${hour}. Stunde: Deutsch` });
  await enterEdit();
  fireEvent.click(screen.getByRole('button', { name: `Mo, ${hour}. Stunde: Deutsch` }));
  const checkbox = screen.getByRole('checkbox', { name: /Als Doppelstunde eintragen/ }) as HTMLInputElement;
  expect(checkbox.checked).toBe(false);
  fireEvent.click(checkbox);
  expect(screen.getByText(/wird auch „Sport“/)).toBeTruthy();
  fireEvent.click(screen.getByText('Speichern'));
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(JSON.parse(writes()[0][1]!.body as string)).toEqual({
    [`Mo_${start}`]: lesson, [`Mo_${start + 1}`]: lesson, Mo_8: other,
  });
});

it('allows editing and deleting individual halves of an existing double lesson', async () => {
  plans = { kid: { Mo_4: lesson, Mo_5: lesson } };
  render(<TimetablePage />);
  await screen.findByRole('button', { name: 'Mo, 5. und 6. Stunde: Deutsch' });
  await enterEdit();
  fireEvent.click(screen.getByRole('button', { name: 'Mo, 6. Stunde: Deutsch' }));
  expect(screen.queryByRole('checkbox', { name: /Als Doppelstunde/ })).toBeNull();
  fireEvent.click(screen.getByText('Stunde löschen'));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(writes()[0][1]!.body as string)).toEqual({ Mo_4: lesson });
});

it('only displays schoolchildren, without changing hidden timetables', async () => {
  members = [kid, { ...kid, id: 'preschool', name: 'Vorschulkind', is_schoolchild: false }];
  plans = { preschool: { Mo_0: lesson } };
  render(<TimetablePage />);
  await screen.findByRole('button', { name: /Kind$/ });
  expect(screen.queryByRole('button', { name: /Vorschulkind/ })).toBeNull();
  expect(screen.queryByText('Deutsch')).toBeNull();
  expect(writes()).toHaveLength(0);
});

it('shows a meaningful empty state when no child attends school', async () => {
  members = [{ ...kid, is_schoolchild: false }];
  render(<TimetablePage />);
  await screen.findByText(/keine Schulkinder/);
  expect((screen.getByText('Stundenplan bearbeiten') as HTMLButtonElement).disabled).toBe(true);
  expect(writes()).toHaveLength(0);
});

it('refreshes the timetable selection after a school start or status change', async () => {
  members = [{ ...kid, is_schoolchild: false }];
  render(<TimetablePage />);
  await screen.findByText(/keine Schulkinder/);
  members = [{ ...kid, is_schoolchild: true }];
  fireEvent.focus(window);
  await screen.findByRole('button', { name: /Kind$/ });
  await screen.findByText('Noch kein Stundenplan eingetragen.');
  expect(writes()).toHaveLength(0);
});
