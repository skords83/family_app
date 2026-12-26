// Full operator flow for a manual setpoint, against an in-memory stand-in for /api/heating.
// No request leaves the test; nothing reaches a backend, Loki or a thermostat.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useControl } from './Control';
import { summary } from './TargetDialog';
import { clock } from './format';

// The binding limits, exactly as the backend sends them (shared/constants/heatingRules.json).
const RULES = JSON.parse(readFileSync(resolve(__dirname, '../../../shared/constants/heatingRules.json'), 'utf8'));
const T0 = Date.parse('2026-12-25T18:50:40Z'); // 19:50:40 Berlin, 20 s before a minute change
const NEXT = '2026-12-25T22:00:00.000Z'; // programme switch 23:00 Berlin
type Status = 'queued' | 'offered' | 'pending' | 'confirmed' | 'rejected';
let server: {
  now: number;
  targetC: number;
  revision: number;
  key: number;
  latest: { action: Record<string, unknown>; status: Status; reason: string | null } | null;
  blocked: string | null;
  canPlan: boolean;
  rules: boolean;
  device: Record<string, unknown>;
  reply: { status: number; body?: unknown } | null;
  hold: Promise<void> | null;
};
let posts: { headers: Record<string, string>; body: { action: Record<string, unknown>; pin?: string } }[];
let warn: ReturnType<typeof vi.spyOn>;

function control() {
  return {
    serverAt: new Date(server.now).toISOString(),
    receivedAt: new Date(server.now - 4000).toISOString(),
    approval: { key: 'key-' + server.key, proof: 'proof-' + server.key, until: server.now + 120000 },
    blocked: server.blocked,
    canPlan: server.canPlan,
    ...(server.rules ? { rules: RULES } : {}),
    availableAt: null,
    snapshot: {
      sentAt: new Date(server.now - 4000).toISOString(),
      revision: server.revision,
      plan: null,
      active: true,
      devices: [
        {
          deviceId: 'thermostat_buero',
          observedAt: new Date(server.now - 8000).toISOString(),
          nextAt: NEXT,
          nextC: 17.5,
          targetC: server.targetC,
          blocked: null,
          vacationBlocked: null,
          last: server.latest?.status === 'pending' ? 'pending' : null,
          lastAt: null,
          lastKind: null,
          ownedUntil: null,
          ...server.device,
        },
      ],
    },
    latest: server.latest,
  };
}
const json = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

// jsdom has no modal dialogs; opening sets the attribute like a browser would.
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.setAttribute('open', '');
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.removeAttribute('open');
};
beforeEach(() => {
  server = {
    now: T0,
    targetC: 21,
    revision: 0,
    key: 1,
    latest: null,
    blocked: null,
    canPlan: true,
    rules: true,
    device: {},
    reply: null,
    hold: null,
  };
  posts = [];
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/api/heating/control')) return json(200, control());
      if (url.endsWith('/api/heating/commands')) {
        const body = JSON.parse(String(init!.body));
        posts.push({ headers: init!.headers as Record<string, string>, body });
        if (server.hold) await server.hold;
        if (server.reply) return json(server.reply.status, server.reply.body);
        server.latest = { action: { ...body.action, commandId: 'c1' }, status: 'queued', reason: null };
        return json(202, server.latest);
      }
      return json(404);
    }),
  );
});
afterEach(() => {
  cleanup();
  warn.mockRestore();
  vi.unstubAllGlobals();
});

let confirmed = 0;
function Harness({ now }: { now: number }) {
  const c = useControl(now, () => confirmed++);
  return (
    <>
      {c.banner}
      {c.device('thermostat_buero')}
      <div data-testid="details">{c.details('thermostat_buero')}</div>
      {c.dialog}
    </>
  );
}
async function mount() {
  confirmed = 0;
  const view = render(<Harness now={server.now} />);
  await screen.findByRole('button', { name: 'Ändern' });
  return view;
}
// A background refresh: the clock moves, the server issues a new approval key, the page re-polls.
async function tick(view: ReturnType<typeof render>, ms: number) {
  server.now += ms;
  server.key++;
  view.rerender(<Harness now={server.now} />);
  await act(async () => {
    window.dispatchEvent(new Event('online'));
  });
  await act(async () => {});
}
const dialog = () => screen.getByRole('dialog');
const shown = () => within(dialog()).getByTestId('target-value').textContent;
const radio = (name: RegExp) => within(dialog()).getByRole('radio', { name });
const press = async (name: string | RegExp) => {
  await act(async () => {
    fireEvent.click(within(dialog()).getByRole('button', { name }));
  });
};
async function choose215OneHour() {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Ändern' }));
  });
  expect(shown()).toBe('21 °C');
  expect(radio(/^1 Stunde/).getAttribute('aria-checked')).toBe('true');
  await press('0,5 Grad wärmer');
  expect(shown()).toBe('21,5 °C');
}
const pin = (v: string) => fireEvent.change(screen.getByLabelText('Persönliche Eltern-PIN'), { target: { value: v } });

it('sets 21.5 °C for one hour and sends exactly the summary that was confirmed', async () => {
  const view = await mount();
  await choose215OneHour();
  await press('Weiter');
  const box = within(dialog()).getByTestId('order-summary');
  const end = clock(Math.floor((T0 + 3600000) / 60000) * 60000);
  expect(within(dialog()).getByRole('heading').textContent).toBe('Büro');
  expect(box.textContent).toContain('21,5 °C');
  expect(box.textContent).toContain('bis ' + end + ' Uhr');
  await press('Bestätigen');
  expect(posts).toHaveLength(1);
  const sent = posts[0].body.action;
  expect(sent).toEqual({
    type: 'setTarget',
    deviceId: 'thermostat_buero',
    expectedRevision: 0,
    expectedTargetC: 21,
    expectedNextC: 17.5,
    expectedNextAt: NEXT,
    targetC: 21.5,
    untilAt: '2026-12-25T19:50:00.000Z',
  });
  // The text the parent confirmed is derived from the very object that was sent.
  const s = summary(sent as never, 1);
  expect(box.textContent).toContain(s.target);
  expect(box.textContent).toContain(s.until);
  expect(posts[0].headers['Idempotency-Key']).toBe('key-1');
  expect(posts[0].body).toEqual({ action: sent }); // no PIN for a room change
  expect(within(dialog()).getByRole('status').textContent).toBe('Wird eingestellt …');
  view.unmount();
});

it('keeps the chosen values and the frozen order through background refreshes and a minute change', async () => {
  const view = await mount();
  await choose215OneHour();
  await act(async () => {
    fireEvent.click(radio(/^2 Stunden/));
  });
  for (let i = 0; i < 4; i++) await tick(view, 15000); // 60 s: new approvals, new minute
  expect(shown()).toBe('21,5 °C');
  expect(radio(/^2 Stunden/).getAttribute('aria-checked')).toBe('true');
  await press('Weiter');
  const frozenText = within(dialog()).getByTestId('order-summary').textContent;
  // The order was frozen at 19:51:40 → ends 21:51.
  expect(frozenText).toContain('bis 21:51 Uhr');
  for (let i = 0; i < 3; i++) await tick(view, 15000); // 45 s more inside the PIN step
  expect(within(dialog()).getByTestId('order-summary').textContent).toBe(frozenText);
  await press('Bestätigen');
  expect(posts).toHaveLength(1);
  expect(posts[0].body.action).toMatchObject({ targetC: 21.5, untilAt: '2026-12-25T20:51:00.000Z' });
  // The approval captured with the order was still valid (120 s), so it was used as-is.
  expect(posts[0].headers['Idempotency-Key']).toBe('key-5');
  view.unmount();
});

it('uses a fresh approval when the frozen one has run out, without changing the order', async () => {
  const view = await mount();
  await choose215OneHour();
  await press('Weiter');
  for (let i = 0; i < 9; i++) await tick(view, 15000); // 135 s in the PIN step
  await press('Bestätigen');
  expect(posts).toHaveLength(1);
  expect(posts[0].headers['Idempotency-Key']).toBe('key-10');
  expect(posts[0].body.action).toMatchObject({ targetC: 21.5, untilAt: '2026-12-25T19:50:00.000Z' });
  view.unmount();
});

it('sends once however often the confirm button is pressed', async () => {
  const view = await mount();
  await choose215OneHour();
  await press('Weiter');
  let release!: () => void;
  server.hold = new Promise((r) => (release = r));
  const button = within(dialog()).getByRole('button', { name: 'Bestätigen' });
  // Double tap and Enter before React re-renders.
  await act(async () => {
    fireEvent.click(button);
    fireEvent.click(button);
    fireEvent.submit(button.closest('form')!);
  });
  expect(within(dialog()).getByRole('button', { name: 'Wird gesendet …' })).toHaveProperty('disabled', true);
  await act(async () => {
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Wird gesendet …' }));
  });
  await act(async () => release());
  await act(async () => {});
  expect(posts).toHaveLength(1);
  // After acceptance there is nothing left to send again.
  expect(within(dialog()).queryByRole('button', { name: /Bestätigen/ })).toBeNull();
  view.unmount();
});

it('shows one short status line, the steps only behind the info symbol, and refreshes the telemetry', async () => {
  const view = await mount();
  await choose215OneHour();
  await press('Weiter');
  await press('Bestätigen');
  const status = () => within(dialog()).getByRole('status');
  await press('Technische Details');
  const steps = () => dialog().querySelector('[data-details] [aria-current="step"]')!.textContent;
  for (const [s, label] of [
    ['offered', 'An die Heizungssteuerung übergeben'],
    ['pending', 'An die FRITZ!Box gesendet'],
  ] as const) {
    server.latest!.status = s;
    await tick(view, 3000);
    expect(status().textContent).toBe('Wird eingestellt …');
    expect(steps()).toContain(label);
  }
  expect(confirmed).toBe(0);
  server.latest!.status = 'confirmed';
  server.targetC = 21.5;
  await tick(view, 3000);
  // Confirmed means: the FRITZ!Box read the new value back. Nothing claims the thermostat did.
  expect(status().textContent).toBe('Eingestellt. Das Thermostat übernimmt den Wert in den nächsten Minuten.');
  expect(steps()).toContain('Von der FRITZ!Box bestätigt');
  expect(document.body.textContent).not.toMatch(/Vom Thermostat bestätigt/);
  expect(within(dialog()).getByTestId('order-summary').textContent).toContain('bis ' + clock('2026-12-25T19:50:00Z') + ' Uhr');
  expect(confirmed).toBe(1);
  await tick(view, 3000);
  expect(confirmed).toBe(1);
  view.unmount();
});

it('asks no PIN for a room change, but keeps the parent PIN for vacation plans', async () => {
  const view = await mount();
  await choose215OneHour();
  await press('Weiter');
  expect(within(dialog()).queryByLabelText('Persönliche Eltern-PIN')).toBeNull();
  await press('Abbrechen');
  // Vacation plan: preview, then the parent PIN; a wrong PIN is explained and never logged.
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Ferien planen' }));
  });
  const plan = () => screen.getAllByRole('dialog').at(-1)!;
  const [start, end] = within(plan()).getAllByDisplayValue('') as HTMLInputElement[];
  fireEvent.change(start, { target: { value: '2027-01-04' } });
  fireEvent.change(end, { target: { value: '2027-01-08' } });
  await act(async () => {
    fireEvent.click(within(plan()).getByRole('button', { name: 'Vorschau prüfen' }));
  });
  server.reply = { status: 403, body: { error: 'parent' } };
  pin('1111');
  await act(async () => {
    fireEvent.click(within(plan()).getByRole('button', { name: 'Verbindlich bestätigen' }));
  });
  expect(posts.at(-1)!.body).toMatchObject({ pin: '1111', action: { type: 'setVacation' } });
  expect(screen.getByText('PIN nicht korrekt oder keine Elternberechtigung')).toBeTruthy();
  expect(warn).toHaveBeenCalledWith('[heating] Auftrag abgelehnt', { status: 403, reason: 'parent', type: 'setVacation' });
  expect(JSON.stringify(warn.mock.calls)).not.toContain('1111');
  view.unmount();
});

it('offers vacation planning only where the server allows it (parent or kitchen display)', async () => {
  server.canPlan = false;
  const view = await mount();
  expect(screen.queryByRole('button', { name: 'Ferien planen' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Ändern' })).toBeTruthy();
  view.unmount();
});

it('returns to the programme after one conscious confirmation, without PIN', async () => {
  server.device = { last: 'confirmed', lastKind: 'manual', ownedUntil: '2026-12-25T19:50:00.000Z', targetC: 21.5 };
  server.targetC = 21.5;
  const view = await mount();
  expect(screen.getByText(/Eigene Einstellung bis .* Uhr, danach Programm/)).toBeTruthy();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Zurück zum Programm' }));
  });
  const d = screen.getByRole('dialog');
  expect(within(d).queryByLabelText('Persönliche Eltern-PIN')).toBeNull();
  await act(async () => {
    fireEvent.click(within(d).getByRole('button', { name: 'Zurück zum Programm' }));
  });
  expect(posts).toHaveLength(1);
  expect(posts[0].body).toEqual({
    action: { type: 'restoreProgram', deviceId: 'thermostat_buero', expectedRevision: 0, expectedTargetC: 21.5, expectedNextC: 17.5, expectedNextAt: NEXT },
  });
  view.unmount();
});

it('tells why a room cannot be changed, and does not call a fresh restart a fault', async () => {
  server.device = { blocked: 'fault_or_unknown', observedAt: null, targetC: null };
  let view = await render(<Harness now={server.now} />);
  await screen.findByText('Wird gerade abgefragt …');
  expect(screen.queryByText(/Störung/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Ändern' })).toBeNull();
  view.unmount();
  server.device = {};
  server.blocked = 'disabled';
  view = render(<Harness now={server.now} />);
  expect((await screen.findAllByText('Die Heizungssteuerung ist ausgeschaltet')).length).toBeGreaterThan(1);
  expect(screen.queryByRole('button', { name: 'Ändern' })).toBeNull();
  view.unmount();
  // An older backend without the shared rules: nothing is offered.
  server.blocked = null;
  server.rules = false;
  view = render(<Harness now={server.now} />);
  expect((await screen.findAllByText('Die Heizungssteuerung wird gerade aktualisiert')).length).toBeGreaterThan(0);
  expect(screen.queryByRole('button', { name: 'Ändern' })).toBeNull();
  view.unmount();
});

it('blocks the confirmation when the setpoint changed underneath, and explains a refusal', async () => {
  const view = await mount();
  await choose215OneHour();
  await press('Weiter');
  server.targetC = 20;
  await tick(view, 15000);
  expect(within(dialog()).getByRole('alert').textContent).toContain('Ausgangslage hat sich geändert (jetzt 20 °C)');
  expect(within(dialog()).getByRole('button', { name: 'Bestätigen' })).toHaveProperty('disabled', true);
  await press('Zurück');
  await press('Weiter');
  server.reply = { status: 409, body: { error: 'state_conflict' } };
  await press('Bestätigen');
  expect(within(dialog()).getByRole('alert').textContent).toContain('Die Einstellung hat sich inzwischen geändert');
  expect(within(dialog()).getByRole('button', { name: 'Weiter' })).toBeTruthy();
  view.unmount();
});

it('reports a missing answer without inviting a second order', async () => {
  const view = await mount();
  await choose215OneHour();
  await press('Weiter');
  server.reply = { status: 502 };
  await press('Bestätigen');
  expect(within(dialog()).getByRole('status').textContent).toContain('bitte nicht erneut senden');
  expect(within(dialog()).queryByRole('button', { name: /Bestätigen/ })).toBeNull();
  view.unmount();
});

it('limits the range, focuses no value control, and offers only durations before the switch', async () => {
  server.targetC = 22.5;
  server.now = Date.parse('2026-12-25T20:20:00Z'); // 21:20, switch at 23:00
  const view = await mount();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Ändern' }));
  });
  expect(document.activeElement?.tagName).toBe('H2');
  await press('0,5 Grad wärmer');
  expect(shown()).toBe('23 °C');
  expect(within(dialog()).getByRole('button', { name: '0,5 Grad wärmer' })).toHaveProperty('disabled', true);
  const names = within(dialog())
    .getAllByRole('radio')
    .map((r) => r.getAttribute('aria-label'));
  expect(names).toEqual(['1 Stunde bis 22:20 Uhr', 'Bis Programmwechsel bis 23:00 Uhr']);
  for (let i = 0; i < 10; i++) await press('0,5 Grad kälter');
  expect(shown()).toBe('18 °C');
  expect(within(dialog()).getByRole('button', { name: '0,5 Grad kälter' })).toHaveProperty('disabled', true);
  view.unmount();
});

// Words that mean nothing to the family. Codes may appear only inside "Technische Details".
const jargon = /Loki|Gateway|Rücklesung|rückgelesen|Journal|Revision|setTarget|thermostat_|queued|pending|offered/i;
function visibleText(root: HTMLElement) {
  const copy = root.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('details, [data-details], [data-testid="details"]').forEach((d) => d.remove());
  return copy.textContent ?? '';
}
it('speaks plain language in every step and keeps codes in the detail view', async () => {
  const view = await mount();
  const seen: string[] = [visibleText(document.body)];
  await choose215OneHour();
  seen.push(visibleText(document.body));
  await press('Weiter');
  seen.push(visibleText(document.body));
  await press('Bestätigen');
  for (const s of ['queued', 'offered', 'pending', 'confirmed'] as const) {
    server.latest!.status = s;
    await tick(view, 3000);
    seen.push(visibleText(document.body));
  }
  for (const text of seen) expect(text).not.toMatch(jargon);
  await press('Technische Details');
  const details = dialog().querySelector('[data-details]')!;
  expect(details.textContent).toContain('confirmed');
  expect(details.textContent).toContain('thermostat_buero');
  view.unmount();
});

it('explains refusals in plain language', async () => {
  const view = await mount();
  for (const [status, error] of [
    [409, 'busy'],
    [409, 'state_conflict'],
    [409, 'next_unknown_or_close'],
    [429, 'wait'],
    [403, 'disabled'],
    [409, 'some_new_code'],
  ] as const) {
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Ändern' }));
    });
    await press('Weiter');
    server.reply = { status, body: { error } };
    await press('Bestätigen');
    const text = within(dialog()).getByRole('alert').textContent!;
    expect(text).not.toMatch(jargon);
    expect(text).not.toContain(error);
    await press('Abbrechen');
  }
  view.unmount();
});

it('stops offering a change shortly before a regular programme switch', async () => {
  server.now = Date.parse(NEXT) - 9 * 60000; // 22:51 Berlin
  const view = render(<Harness now={server.now} />);
  await screen.findByText(/Das Heizprogramm wechselt um 23:00 Uhr auf 17,5 °C/);
  expect(screen.queryByRole('button', { name: 'Ändern' })).toBeNull();
  view.unmount();
});

it('offers only "until the switch" close to it, and holds a frozen order when the switch gets too close', async () => {
  server.now = Date.parse(NEXT) - 13 * 60000; // 22:47 Berlin
  const view = await mount();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Ändern' }));
  });
  const names = within(dialog())
    .getAllByRole('radio')
    .map((r) => r.getAttribute('aria-label'));
  expect(names).toEqual(['Bis Programmwechsel bis 23:00 Uhr']);
  expect(radio(/Bis Programm/).getAttribute('aria-checked')).toBe('true');
  await press('0,5 Grad wärmer');
  await press('Weiter');
  expect(within(dialog()).getByTestId('order-summary').textContent).toContain('bis 23:00 Uhr');
  await tick(view, 4 * 60000); // 22:51
  expect(within(dialog()).getByRole('alert').textContent).toContain('wechselt um 23:00 Uhr');
  expect(within(dialog()).getByRole('button', { name: 'Bestätigen' })).toHaveProperty('disabled', true);
  fireEvent.submit(within(dialog()).getByRole('button', { name: 'Bestätigen' }).closest('form')!);
  await act(async () => {});
  expect(posts).toHaveLength(0);
  view.unmount();
});

it('drops a duration that no longer fits before the switch while the form is open', async () => {
  server.now = Date.parse(NEXT) - 70 * 60000; // 21:50 Berlin: 1 h fits until 22:50
  const view = await mount();
  await choose215OneHour();
  await tick(view, 10 * 60000); // 22:00: one hour would now end 23:00
  expect(shown()).toBe('21,5 °C');
  expect(within(dialog()).getByText(/passt nicht mehr vor den Programmwechsel/)).toBeTruthy();
  expect(within(dialog()).getByRole('button', { name: 'Weiter' })).toHaveProperty('disabled', true);
  await act(async () => {
    fireEvent.click(radio(/Bis Programm/));
  });
  expect(within(dialog()).getByRole('button', { name: 'Weiter' })).toHaveProperty('disabled', false);
  view.unmount();
});

it('after a reload while an order is under way it shows the progress and offers no second order', async () => {
  server.latest = {
    action: { type: 'setTarget', deviceId: 'thermostat_buero', targetC: 21.5, expectedRevision: 0 },
    status: 'offered',
    reason: null,
  };
  server.blocked = 'busy';
  const view = render(<Harness now={server.now} />);
  await screen.findByText('21,5 °C · Wird eingestellt …');
  expect(screen.queryByRole('button', { name: 'Ändern' })).toBeNull();
  expect(screen.getAllByText(/Eine Änderung läuft noch/).length).toBeGreaterThan(0);
  view.unmount();
});
