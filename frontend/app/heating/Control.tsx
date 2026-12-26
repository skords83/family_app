'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import TargetDialog from './TargetDialog';
import {
  type Action,
  type Approval,
  type Device,
  type Latest,
  type Outcome,
  type Plan,
  type Rules,
  alarming,
  clock,
  msg,
  names,
  open,
  room,
  sameOrder,
  stamp,
  temp,
  why,
} from './format';

const base = (process.env.NEXT_PUBLIC_API_URL ?? '') + '/api/heating/';
const berlin = (n: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date(n));
const label = (v: string) => v.split('-').reverse().join('.');
const period = (p: Plan) => label(p.startDate) + ' bis einschließlich ' + label(p.endDate);
function describe(a: Action) {
  if (a.type === 'setTarget')
    return room(a.deviceId) + ' · ' + temp(a.targetC) + (a.untilAt ? ' bis ' + clock(a.untilAt) + ' Uhr' : '');
  if (a.type === 'restoreProgram') return room(a.deviceId) + ' · zurück zum Programm';
  if (a.type === 'cancelVacation') return 'Ferien beenden';
  return 'Ferien · ' + period(a);
}
type Data = {
  serverAt: string;
  receivedAt: string | null;
  approval: Approval | null;
  // Vacation plans need a parent's session or the kitchen display, plus the parent PIN.
  canPlan?: boolean;
  rules?: Rules;
  blocked: string | null;
  availableAt: string | null;
  snapshot: {
    sentAt: string;
    revision: number;
    plan: Plan | null;
    active: boolean;
    devices: Device[];
  } | null;
  latest: Latest | null;
};
const button = 'min-h-11 rounded-xl bg-teal-900 px-4 py-2 font-semibold text-white disabled:opacity-50';
const input = 'min-h-11 min-w-0 max-w-full rounded-xl border border-family-border-ui bg-family-surface p-2';
export const POLL_MS = 15000;
export const TRACK_MS = 3000;

// Posts one order. Room changes go without PIN; vacation plans carry the parent PIN, which is
// never logged or returned. Reasons are shown to the user.
async function post(action: Action, approval: Approval, pin?: string): Promise<Outcome> {
  try {
    const r = await fetch(base + 'commands', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': approval.key,
        'X-Approval-Until': String(approval.until),
        'X-Heating-CSRF': approval.proof,
      },
      body: JSON.stringify(pin === undefined ? { action } : { action, pin }),
    });
    if (r.status === 202) {
      const latest = await r.json().catch(() => null);
      return { kind: 'accepted', latest: latest?.status ? latest : { action, status: 'queued', reason: null } };
    }
    if (r.status >= 500) return { kind: 'unknown' };
    const info = await r.json().catch(() => ({}));
    const error: string | undefined = typeof info?.error === 'string' ? info.error : undefined;
    console.warn('[heating] Auftrag abgelehnt', { status: r.status, reason: error ?? null, type: action.type });
    if (r.status === 429 && error !== 'wait')
      return { kind: 'refused', status: 429, retry: false, text: 'Zu viele Versuche. Bitte später erneut versuchen.' };
    if (error === 'parent') return { kind: 'refused', status: r.status, retry: true, text: msg('parent') };
    return {
      kind: 'refused',
      status: r.status,
      retry: false,
      text: error ? msg(error) : 'Freigabe abgelaufen oder ungültig (' + r.status + '). Bitte erneut prüfen.',
    };
  } catch {
    return { kind: 'unknown' };
  }
}

export function useControl(now: number, onConfirmed?: () => void) {
  const [data, set] = useState<Data>();
  const [failed, fail] = useState(false);
  const [notice, say] = useState('');
  const [sending, setSending] = useState(false);
  const [editing, edit] = useState<string>();
  const [proposal, propose] = useState<{ action: Action; plan: Plan | null }>();
  const [watch, setWatch] = useState<Action>();
  const request = useRef<AbortController | undefined>(undefined);
  // Synchronous guard: a second click before React re-renders must not post again.
  const inflight = useRef(false);
  const settled = useRef<string>('');
  const confirmed = useRef(onConfirmed);
  confirmed.current = onConfirmed;
  const refresh = useCallback(async () => {
    if (document.hidden) return;
    request.current?.abort();
    const current = (request.current = new AbortController());
    const timer = setTimeout(() => current.abort(), 10000);
    try {
      const r = await fetch(base + 'control', {
        cache: 'no-store',
        signal: current.signal,
        redirect: 'error',
      });
      if (request.current !== current) return;
      if ([401, 403, 204].includes(r.status)) {
        // Session or feature gone: nothing may stay open.
        set(undefined);
        propose(undefined);
        edit(undefined);
        fail(false);
        return;
      }
      if (!r.ok) throw Error();
      const next = await r.json();
      if (request.current === current) {
        set(next);
        fail(false);
      }
    } catch {
      if (request.current === current) fail(true);
    } finally {
      clearTimeout(timer);
    }
  }, []);
  useEffect(() => {
    void refresh();
    const t = setInterval(refresh, POLL_MS);
    const wake = () => {
      if (!document.hidden) void refresh();
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    return () => {
      clearInterval(t);
      request.current?.abort();
      request.current = undefined;
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
    };
  }, [refresh]);
  const latest = data?.latest ?? null;
  const tracking = !!watch && (!latest || !sameOrder(latest.action, watch) || open.includes(latest.status));
  // While our own order is under way, follow it closely; the regular cadence resumes afterwards.
  useEffect(() => {
    if (!tracking) return;
    const t = setTimeout(refresh, TRACK_MS);
    return () => clearTimeout(t);
  }, [tracking, data, refresh]);
  useEffect(() => {
    if (!watch || !latest || !sameOrder(latest.action, watch) || latest.status !== 'confirmed') return;
    const id = JSON.stringify(latest.action);
    if (settled.current === id) return;
    settled.current = id;
    confirmed.current?.();
  }, [watch, latest]);

  const snap = data?.snapshot;
  const rules = data?.rules;
  const offline =
    failed ||
    !snap ||
    !data?.receivedAt ||
    now - Date.parse(snap.sentAt) >= 60000 ||
    now - Date.parse(data.receivedAt) >= 60000;
  const block = offline
    ? msg('sync_stale')
    : !rules
      ? msg('updating')
      : data?.blocked
      ? msg(data.blocked)
      : data?.availableAt && Date.parse(data.availableAt) > now
        ? msg('wait')
        : '';
  const send = useCallback(
    async (action: Action, approval: Approval, pin?: string): Promise<Outcome> => {
      if (inflight.current) return { kind: 'refused', status: 0, retry: true, text: 'Auftrag wird bereits gesendet.' };
      inflight.current = true;
      setSending(true);
      try {
        const result = await post(action, approval, pin);
        if (result.kind !== 'refused') setWatch(action);
        return result;
      } finally {
        inflight.current = false;
        setSending(false);
        void refresh();
      }
    },
    [refresh],
  );
  const preview = (action: Action) => {
    if (data?.approval && snap && !block) {
      say('');
      propose({ action, plan: snap.plan });
    }
  };
  const review = proposal?.action;
  const changed =
    proposal &&
    (!snap ||
      review?.expectedRevision !== snap.revision ||
      (review?.type === 'restoreProgram' &&
        !snap.devices.some(
          (d) =>
            d.deviceId === review.deviceId &&
            !!rules &&
            !why(d, now, rules) &&
            d.targetC === review.expectedTargetC &&
            d.nextAt === review.expectedNextAt &&
            d.nextC === review.expectedNextC,
        )));
  async function submit(action: Action, pin?: string) {
    const approval = data?.approval;
    if (!proposal || !approval || block || changed) return;
    const result = await send(action, approval, pin);
    if (result.kind === 'refused' && result.status === 0) return;
    say(
      result.kind === 'accepted'
        ? action.type === 'restoreProgram'
          ? 'Wird eingestellt …'
          : 'Angenommen. Die Bestätigung erscheint unter „Letzte Änderung“.'
        : result.kind === 'refused'
          ? result.text
          : 'Antwort fehlt. Bitte den Auftragsstatus prüfen, bevor ihr erneut bestätigt.',
    );
    propose(undefined);
  }
  // Compact controls of one room tile: an active takeover with its end, a running change, why a
  // change is not possible, and the two everyday buttons. Everything technical is in details().
  function device(id: string) {
    const d = snap?.devices.find((x) => x.deviceId === id);
    if (!d || !snap || !rules) return block ? <p className="mt-2 text-sm text-family-text2">{block}</p> : null;
    const stop = why(d, now, rules);
    const mine =
      latest && (latest.action.type === 'setTarget' || latest.action.type === 'restoreProgram') && latest.action.deviceId === id
        ? latest
        : null;
    const running = !!mine && open.includes(mine.status);
    const owned = d.ownedUntil && Date.parse(d.ownedUntil) > now;
    const reason = block || stop;
    const can = !!data?.approval && !block && !stop;
    return (
      <div className="mt-2 space-y-2">
        {running ? (
          <p className="text-sm font-semibold text-family-success" role="status">
            {mine.action.type === 'setTarget'
              ? temp((mine.action as { targetC: number }).targetC) + ' · Wird eingestellt …'
              : 'Zurück zum Programm · Wird eingestellt …'}
          </p>
        ) : owned ? (
          <p className="text-sm font-semibold text-family-success">
            {d.lastKind === 'vacation' ? 'Ferien' : 'Eigene Einstellung'} bis {clock(d.ownedUntil!)} Uhr
            {offline ? ' (zuletzt gemeldet)' : ', danach Programm'}
          </p>
        ) : d.last === 'overridden' || d.last === 'uncertain' ? (
          <p className="text-sm text-family-warning">{msg(d.last)}</p>
        ) : null}
        {reason && !running && (
          <p className={'text-sm ' + (!block && alarming(d.blocked ?? (stop === msg('stale') ? 'stale' : '')) ? 'text-family-warning' : 'text-family-text2')}>
            {reason}
          </p>
        )}
        {can && !running && (
          <div className="flex flex-wrap gap-2">
            <button
              className="min-h-12 flex-1 rounded-xl bg-teal-900 px-4 font-semibold text-white"
              onClick={() => {
                say('');
                edit(id);
              }}
            >
              Ändern
            </button>
            {d.lastKind === 'manual' && d.last === 'confirmed' && (
              <button
                className="min-h-12 flex-1 rounded-xl border border-family-border-ui bg-family-surface px-4 font-semibold text-family-success"
                onClick={() =>
                  preview({
                    type: 'restoreProgram',
                    deviceId: id,
                    expectedRevision: snap.revision,
                    expectedTargetC: d.targetC!,
                    expectedNextC: d.nextC!,
                    expectedNextAt: d.nextAt!,
                  })
                }
              >
                Zurück zum Programm
              </button>
            )}
          </div>
        )}
      </div>
    );
  }
  // Technical lines of one room, shown only behind the tile's info symbol.
  function details(id: string) {
    const d = snap?.devices.find((x) => x.deviceId === id);
    if (!d || !snap) return null;
    return (
      <>
        <p>
          Nächster Wechsel · {d.nextAt ? stamp(d.nextAt) : '–'} · {temp(d.nextC)}
        </p>
        {d.last && (
          <p>
            {d.lastKind ? msg(d.lastKind) : 'Letzte Aktion'} · {msg(d.last)} {d.lastAt && stamp(d.lastAt)}
          </p>
        )}
        {d.vacationBlocked && <p>Ferien · {msg(d.vacationBlocked)}</p>}
        <p>
          Steuerstand {d.observedAt ? stamp(d.observedAt) : '–'} · Soll {temp(d.targetC)} · Revision {snap.revision}
        </p>
        <p>
          Letzter Status {d.last ?? '–'}
          {d.lastKind && ' (' + d.lastKind + ')'} · Sperre {d.blocked ?? '–'}
        </p>
      </>
    );
  }
  const plan = snap?.plan;
  const today = berlin(now);
  const dialog = editing && rules ? (
    <TargetDialog
      key={editing}
      deviceId={editing}
      device={snap?.devices.find((x) => x.deviceId === editing)}
      revision={snap?.revision}
      approval={data?.approval ?? null}
      block={block}
      now={now}
      latest={latest}
      sending={sending}
      rules={rules}
      send={(action, approval) => send(action, approval)}
      close={() => edit(undefined)}
    />
  ) : null;
  const banner = data ? (
    <section className="rounded-2xl bg-family-surface border border-family-border p-4 space-y-2 mb-4 text-sm">
      <div className="flex flex-wrap justify-between items-center gap-2">
        <h2 className="font-bold text-lg">Ferien zu Hause</h2>
        <span>{snap ? 'Heizungssteuerung · Stand ' + stamp(snap.sentAt) : 'Warte auf die Heizungssteuerung'}</span>
      </div>
      {block && <p className="font-semibold text-family-warning">{block}</p>}
      {snap && (
        <p>
          {plan
            ? (today > plan.endDate
                ? 'Abgelaufen'
                : today < plan.startDate
                  ? 'Geplant'
                  : offline
                    ? 'Zuletzt geplant'
                    : 'Im Ferienzeitraum') +
              ' · ' +
              period(plan)
            : 'Kein Ferienplan'}
        </p>
      )}
      <p>Nur Mo–Fr · Start zwischen 08:00 und vor 08:15 Uhr. Keine Nachholung. Abendverlängerung gesperrt.</p>
      {latest && (
        <p className="rounded-xl bg-family-surface2 p-2">
          Letzte Änderung · {describe(latest.action)} ·{' '}
          <b>
            {latest.action.type === 'cancelVacation' && latest.status === 'stored'
              ? 'Ferienplan beendet'
              : msg(latest.status)}
          </b>
          {latest.reason && ' · ' + msg(latest.reason)}
        </p>
      )}
      {latest?.action.type === 'cancelVacation' && latest.status !== 'stored' && plan && (
        <p>Bis zur Bestätigung kann der bisherige Plan weiterlaufen.</p>
      )}
      {notice && <p role="status">{notice}</p>}
      {snap && data.approval && data.canPlan && !block && (
        <div className="flex flex-wrap gap-2">
          <button
            className={button}
            onClick={() =>
              preview({ type: 'setVacation', expectedRevision: snap.revision, startDate: '', endDate: '' })
            }
          >
            {plan && plan.endDate >= today ? 'Plan ersetzen' : 'Ferien planen'}
          </button>
          {plan && plan.endDate >= today && (
            <button
              className={input}
              onClick={() => preview({ type: 'cancelVacation', expectedRevision: snap.revision })}
            >
              Plan beenden
            </button>
          )}
        </div>
      )}
      {proposal && (
        <Review
          initial={proposal.action}
          old={proposal.plan}
          now={now}
          stop={
            block ||
            (changed
              ? 'Zustand geändert. Bitte neu öffnen.'
              : !data.approval
                ? 'Freigabe wird geladen …'
                : '')
          }
          busy={sending}
          cancel={() => propose(undefined)}
          submit={submit}
        />
      )}
    </section>
  ) : failed ? (
    <p role="alert">Steuerung nicht erreichbar. Messwerte bleiben separat verfügbar.</p>
  ) : null;
  return { device, details, banner, dialog, block };
}
function Review({
  initial,
  old,
  now,
  stop,
  busy,
  cancel,
  submit,
}: {
  initial: Action;
  old: Plan | null;
  now: number;
  stop: string;
  busy: boolean;
  cancel: () => void;
  submit: (action: Action, pin?: string) => void;
}) {
  const [a, edit] = useState(initial);
  const [ready, confirm] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const e = dialog.current!;
    if (!e.open) e.showModal?.();
    heading.current?.focus();
    return () => e.close?.();
  }, []);
  const today = berlin(now);
  const valid =
    a.type !== 'setVacation' ||
    (a.startDate >= today &&
      a.endDate >= a.startDate &&
      Date.parse(a.endDate) - Date.parse(a.startDate) < 90 * 86400000);
  // Compare civil calendar days without adding hours in the local time zone.
  const removed: string[] = [];
  if (old && valid && a.type === 'setVacation') {
    for (let d = Date.parse(old.startDate); d <= Date.parse(old.endDate); d += 86400000) {
      const key = new Date(d).toISOString().slice(0, 10);
      if (key >= today && (key < a.startDate || key > a.endDate)) removed.push(label(key));
    }
  }
  return (
    <dialog
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) cancel();
      }}
      className="m-auto max-h-[calc(100dvh-1rem)] overflow-y-auto w-[min(100vw-1rem,32rem)] rounded-2xl p-5 backdrop:bg-stone-900/50"
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (stop || busy || !valid) return;
          // Returning to the programme: this dialog is the confirmation, no PIN.
          if (a.type === 'restoreProgram') return submit(a);
          if (!ready) {
            confirm(true);
            return;
          }
          const field = e.currentTarget.elements.namedItem('pin') as HTMLInputElement;
          const pin = field.value;
          field.value = '';
          submit(a, pin);
        }}
      >
        <h2 ref={heading} tabIndex={-1} className="text-xl font-bold outline-none">
          {a.type === 'restoreProgram' ? room(a.deviceId) : ready ? 'Elternfreigabe' : 'Ferien zu Hause'}
        </h2>
        {a.type === 'restoreProgram' ? (
          <p>
            Der Raum kehrt von {temp(a.expectedTargetC)} zum Heizprogramm zurück. Ab {stamp(a.expectedNextAt)} Uhr
            gilt ohnehin wieder das Programm.
          </p>
        ) : a.type === 'setTarget' ? null : (
          <>
            {old && old.endDate >= today && (
              <p className="bg-family-warm p-3 rounded-xl">
                Bisheriger Zeitraum · {period(old)}.{' '}
                {a.type === 'setVacation' ? (
                  <>
                    Nur der neue Zeitraum gilt.
                    {removed.length > 0 && (
                      <strong className="block">Entfallende Kalendertage · {removed.join(', ')}</strong>
                    )}
                  </>
                ) : (
                  'Der Plan endet, sobald die Heizung das bestätigt. Einzelne Räume lassen sich nicht immer sicher zurückstellen.'
                )}
              </p>
            )}
            {a.type === 'setVacation' && (
              <>
                <div className="flex flex-wrap gap-3">
                  {(['startDate', 'endDate'] as const).map((k) => (
                    <label key={k} className="grid gap-1">
                      {k === 'startDate' ? 'Beginn' : 'Letzter Tag inklusive'}
                      <input
                        type="date"
                        disabled={ready}
                        required
                        className={input}
                        min={k === 'startDate' ? today : a.startDate || today}
                        value={a[k]}
                        onChange={(e) => edit({ ...a, [k]: e.target.value })}
                      />
                    </label>
                  ))}
                </div>
                <p>
                  Maximal 90 Kalendertage · Berliner Zeit. Mo–Fr nur mit nachgewiesenem Übergang von 08:00 bis
                  vor 08:15 Uhr. Später frühestens am nächsten geeigneten Morgen.
                </p>
                <ul className="text-sm">
                  {Object.entries(names).map(([k, n]) => (
                    <li className="flex flex-wrap justify-between border-b py-1" key={k}>
                      <span>{n}</span>
                      <b>
                        {k === 'schlafzimmer'
                          ? 'Keine Zusatzzeit'
                          : '21 °C · 08:00–' +
                            (k === 'buero'
                              ? '15:00'
                              : ['kueche', 'essecke', 'buecherecke'].includes(k)
                                ? '13:00'
                                : '13:30')}
                      </b>
                    </li>
                  ))}
                </ul>
                <p>
                  Am Wochenende unverändert. Wohnbereich werktags bis 22:00 Uhr, am Wochenende bis 22:30 Uhr.
                  Keine Abendverlängerung.
                </p>
              </>
            )}
          </>
        )}
        {ready && a.type !== 'restoreProgram' && (
          <>
            <p className="font-bold">{describe(a)}</p>
            <label className="grid gap-1">
              Persönliche Eltern-PIN
              <input
                autoComplete="off"
                autoFocus
                className={input}
                name="pin"
                type="password"
                inputMode="numeric"
                pattern="[0-9]{4,12}"
                required
              />
            </label>
          </>
        )}
        {stop && <p role="alert">{stop}</p>}
        <div className="flex flex-wrap gap-3">
          <button className={button} disabled={!!stop || busy || !valid}>
            {busy
              ? 'Wird gesendet …'
              : a.type === 'restoreProgram'
                ? 'Zurück zum Programm'
                : ready
                  ? 'Verbindlich bestätigen'
                  : 'Vorschau prüfen'}
          </button>
          <button type="button" className={input} disabled={busy} onClick={cancel}>
            Abbrechen
          </button>
        </div>
      </form>
    </dialog>
  );
}
