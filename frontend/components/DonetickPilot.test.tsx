import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DonetickPilot } from './DonetickPilot';
import type { BoardTask } from '@/hooks/useDonetickBoard';

vi.mock('./TaskFeedback', () => ({ TaskFeedback: () => null }));

type Task = {
  id: number;
  title: string;
  owner: string;
  pending: boolean;
  available: boolean;
  blocked: boolean;
  version: number;
  date: string;
  due: string;
  start?: string | null;
  approval?: boolean;
};
let tasks: Task[];
let reportToday: string;
let posts: unknown[];
let nfc: boolean;

function brotdose(over: Partial<Task> = {}): Task {
  return {
    id: 7,
    title: 'Brotdose ausräumen',
    owner: 'Kind',
    pending: false,
    available: true,
    blocked: false,
    version: 3,
    date: '2026-12-23',
    start: '13:00',
    due: '15:00',
    approval: true,
    ...over,
  };
}
const board = (over: Partial<BoardTask> = {}): BoardTask => ({
  id: 'dt-7',
  title: 'Brotdose ausräumen',
  assigned_to: 'u1',
  date: '2026-12-23',
  due_time: '15:00',
  available_from: '13:00',
  approval: true,
  pending: false,
  completed_at: null,
  points: 0,
  ...over,
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  // 12:59 in Berlin.
  vi.setSystemTime(new Date('2026-12-23T11:59:10Z'));
  tasks = [brotdose()];
  reportToday = '2026-12-23';
  posts = [];
  nfc = true;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        posts.push(body);
        if (body.action === 'do') tasks = tasks.map((t) => (t.id === body.id ? { ...t, pending: true, available: false } : t));
        return new Response('{}', { status: 200 });
      }
      if (!nfc) return new Response(null, { status: 204 });
      return Response.json({ today: reportToday, tasks, paired: true, grant: 'g', ttl: 600_000 });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const region = (name: string) => screen.queryByRole('region', { name });
async function flush() {
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
}
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await flush();
}

it('moves a task from later to now to over as the window opens and closes, without reload', async () => {
  nfc = false;
  render(<DonetickPilot daily profile="u1" rows={[board()]} />);
  await flush();
  expect(within(region('Kommt später')!).getByText('· ab 13:00')).toBeTruthy();
  expect(region('Jetzt erledigen')).toBeNull();
  await advance(60_000);
  expect(within(region('Jetzt erledigen')!).getByText('Brotdose ausräumen')).toBeTruthy();
  expect(screen.getByText('Figur auflegen')).toBeTruthy();
  expect(region('Kommt später')).toBeNull();
  // 15:01
  await advance(2 * 3_600_000 + 60_000);
  // A closed window that cannot be caught up lands in the neutral, folded "Zeit vorbei".
  expect(region('Noch nachholen')).toBeNull();
  expect(within(region('Zeit vorbei')!).getByLabelText('1 Aufgaben')).toBeTruthy();
  expect(region('Jetzt erledigen')).toBeNull();
});

it('day change regroups before the next report arrives', async () => {
  vi.setSystemTime(new Date('2026-12-23T22:59:30Z'));
  tasks = [brotdose({ title: 'Geige üben', start: null, due: '23:59', available: true })];
  render(<DonetickPilot daily profile="u1" rows={[]} />);
  await flush();
  expect(within(region('Jetzt erledigen')!).getByText('Geige üben')).toBeTruthy();
  await advance(31_000);
  expect(within(region('Noch nachholen')!).getByText('Nachholen · von gestern')).toBeTruthy();
});

it('completing a task with NFC grant moves it to "Geschafft", a parent rejection brings it back', async () => {
  render(<DonetickPilot daily profile="u1" rows={[board()]} />);
  await advance(60_000);
  fireEvent.click(screen.getByRole('button', { name: 'Brotdose ausräumen als erledigt markieren' }));
  await flush();
  expect(posts).toEqual([{ action: 'do', id: 7, version: 3, grant: 'g' }]);
  expect(within(region('Geschafft')!).getByText('Wartet auf Eltern')).toBeTruthy();
  expect(region('Jetzt erledigen')).toBeNull();
  // Parent returns the task; the next background read picks it up.
  tasks = [brotdose({ version: 4 })];
  await advance(9_000);
  expect(within(region('Jetzt erledigen')!).getByRole('button', { name: /als erledigt/ })).toBeTruthy();
  expect(region('Geschafft')).toBeNull();
});

it('a task never appears twice even if the board already reports it as done', async () => {
  tasks = [brotdose({ pending: true, available: false })];
  render(
    <DonetickPilot daily profile="u1" rows={[board({ completed_at: '2026-12-23T12:10:00Z', points: 2 })]} />,
  );
  await advance(60_000);
  expect(screen.getAllByText('Brotdose ausräumen')).toHaveLength(1);
  expect(within(region('Geschafft')!).getByText('Wartet auf Eltern')).toBeTruthy();
});

it('a fully completed day is celebrated', async () => {
  tasks = [];
  render(<DonetickPilot daily profile="u1" rows={[board({ completed_at: '2026-12-23T12:10:00Z', points: 2 })]} />);
  await flush();
  expect(screen.getByText('Alles geschafft für heute!')).toBeTruthy();
  expect(within(region('Geschafft')!).getByText('+2 Pkt.')).toBeTruthy();
});

it('unlocks an already opened profile after scan, including browsers without randomUUID', async () => {
  vi.setSystemTime(new Date('2026-12-23T13:00:00Z'));
  vi.stubGlobal('crypto', {});
  nfc = false;
  const { rerender } = render(<DonetickPilot daily profile="u1" rows={[board()]} scanRevision={0} />);
  await flush();
  expect(screen.getByText('Figur auflegen')).toBeTruthy();
  nfc = true;
  rerender(<DonetickPilot daily profile="u1" rows={[board()]} scanRevision={1} />);
  await flush();
  expect(screen.getByRole('button', { name: /als erledigt markieren/ })).toBeTruthy();
  expect(posts).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: /als erledigt markieren/ }));
  await flush();
  expect(posts).toEqual([{ action: 'do', id: 7, version: 3, grant: 'g' }]);
});

it('a renewed scan replaces a slow older read even if the transport ignores abort', async () => {
  vi.setSystemTime(new Date('2026-12-23T13:00:00Z'));
  let resolveOld!: (r: Response) => void;
  const pending = new Promise<Response>(resolve => { resolveOld = resolve; });
  const request = vi.fn()
    .mockReturnValueOnce(pending)
    .mockResolvedValueOnce(Response.json({ today: reportToday, tasks, paired: true, grant:'fresh', ttl:30_000 }))
    .mockResolvedValue(new Response(null, {status:204}));
  vi.stubGlobal('fetch', request);
  const { rerender } = render(<DonetickPilot daily profile="u1" rows={[board()]} scanRevision={0} />);
  await flush();
  rerender(<DonetickPilot daily profile="u1" rows={[board()]} scanRevision={1} />);
  await flush();
  expect(screen.getByRole('button', { name: /als erledigt markieren/ })).toBeTruthy();
  resolveOld(Response.json({error:'NFC-Freigabe fehlt'}, {status:403}));
  await flush();
  expect(screen.getByRole('button', { name: /als erledigt markieren/ })).toBeTruthy();
  expect(request.mock.calls.filter(([,init]) => init?.method === 'POST')).toHaveLength(0);
});

it('never enables a task if a response does not contain a valid grant', async () => {
  vi.setSystemTime(new Date('2026-12-23T13:00:00Z'));
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({today:reportToday, tasks, paired:true, ttl:30_000})));
  render(<DonetickPilot daily profile="u1" rows={[board()]} />);
  await flush();
  expect(screen.getByText('Figur auflegen')).toBeTruthy();
  expect(screen.queryByRole('button', { name:/als erledigt markieren/ })).toBeNull();
});
