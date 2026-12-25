'use client';
import { useEffect, useRef, useState } from 'react';
import {
  type Approval,
  type Device,
  type Latest,
  type Outcome,
  type Target,
  type TargetOrder,
  clock,
  msg,
  open,
  room,
  sameOrder,
  temp,
  why,
} from './format';

export const MIN_C = 18;
export const MAX_C = 23;
export const STEP_C = 0.5;
const HOURS = [1, 2, 3, 4];
// Loki restores the programme value itself at untilAt; the backend accepts an end at least ten
// minutes ahead and two minutes before the switch point. Five minutes leaves room for the PIN.
const MARGIN = 300000;
const clamp = (n: number) => Math.min(MAX_C, Math.max(MIN_C, Math.round(n / STEP_C) * STEP_C));
export const endFor = (now: number, hours: number) => Math.floor((now + hours * 3600000) / 60000) * 60000;
const fits = (now: number, hours: number, nextAt: string) =>
  hours === 0 || endFor(now, hours) <= Date.parse(nextAt) - MARGIN;
const length = (h: number) => (h === 1 ? '1 Stunde' : h + ' Stunden');

// The summary is rendered from the frozen order object, the very one that is sent.
export function summary(a: Target, hours: number) {
  return {
    room: room(a.deviceId),
    target: temp(a.targetC),
    from: temp(a.expectedTargetC),
    period: a.untilAt
      ? 'für ' + length(hours) + ' · bis ' + clock(a.untilAt) + ' Uhr'
      : 'bis zum Programmwechsel um ' + clock(a.expectedNextAt) + ' Uhr',
    after: a.untilAt
      ? 'Danach gilt wieder das Heizprogramm.'
      : 'Danach gilt das Heizprogramm mit ' + temp(a.expectedNextC) + '.',
  };
}

const STAGES = ['Angenommen', 'Wird an die Heizung übertragen', 'Das Thermostat stellt um', 'Vom Thermostat bestätigt'];
const stageOf = (s: string) => ['queued', 'offered', 'pending', 'confirmed'].indexOf(s);

type Frozen = { action: TargetOrder; approval: Approval; hours: number };
type Step = 'choose' | 'confirm' | 'done';

export default function TargetDialog({
  deviceId,
  device,
  revision,
  approval,
  block,
  now,
  latest,
  sending,
  send,
  close,
}: {
  deviceId: string;
  device: Device | undefined;
  revision: number | undefined;
  approval: Approval | null;
  block: string;
  now: number;
  latest: Latest | null;
  sending: boolean;
  send: (pin: string, action: TargetOrder, approval: Approval) => Promise<Outcome>;
  close: () => void;
}) {
  // Local form state. Background refreshes only change props, never these values.
  const [targetC, setTarget] = useState(() => clamp(device?.targetC ?? 21));
  const [hours, setHours] = useState(() => (device?.nextAt && fits(now, 1, device.nextAt) ? 1 : 0));
  const [step, setStep] = useState<Step>('choose');
  const [frozen, freeze] = useState<Frozen>();
  const [error, setError] = useState('');
  const [tracked, track] = useState<Latest>();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const pin = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const e = dialog.current!;
    if (!e.open) e.showModal?.();
    // Focus the heading, not a control: stray keys must not change any value.
    heading.current?.focus();
    return () => e.close?.();
  }, []);
  useEffect(() => {
    if (step === 'confirm') pin.current?.focus();
  }, [step]);
  useEffect(() => {
    // Leaving the page drops a typed PIN, but keeps the chosen values.
    const hide = () => {
      if (!document.hidden) return;
      if (pin.current) pin.current.value = '';
      setStep((s) => (s === 'confirm' ? 'choose' : s));
    };
    document.addEventListener('visibilitychange', hide);
    return () => document.removeEventListener('visibilitychange', hide);
  }, []);

  // Newest server view of the order we sent.
  const progress =
    step === 'done' && frozen
      ? latest && sameOrder(latest.action, frozen.action)
        ? latest
        : tracked
      : undefined;
  const d = device;
  const stop = d ? why(d, now) : 'Gerät meldet sich nicht';
  const nextAt = d?.nextAt ?? null;
  const options = nextAt ? HOURS.filter((h) => fits(now, h, nextAt)) : [];
  const durationOk = nextAt !== null && fits(now, hours, nextAt);
  const canFreeze = !block && !stop && !!approval && revision !== undefined && durationOk;

  function next() {
    if (!canFreeze || !d || revision === undefined || !approval) return;
    const action: TargetOrder = {
      type: 'setTarget',
      deviceId,
      expectedRevision: revision,
      expectedTargetC: d.targetC!,
      expectedNextC: d.nextC!,
      expectedNextAt: d.nextAt!,
      targetC,
      ...(hours ? { untilAt: new Date(endFor(now, hours)).toISOString() } : {}),
    };
    setError('');
    freeze({ action, approval, hours });
    setStep('confirm');
  }
  // In the confirm step the order is frozen; only these checks may stop it.
  const drift =
    frozen &&
    (!d ||
      revision !== frozen.action.expectedRevision ||
      d.targetC !== frozen.action.expectedTargetC ||
      d.nextAt !== frozen.action.expectedNextAt ||
      d.nextC !== frozen.action.expectedNextC);
  const late = frozen?.action.untilAt ? Date.parse(frozen.action.untilAt) - now < 660000 : false;
  const hold =
    step !== 'confirm'
      ? ''
      : block ||
        (drift
          ? 'Ausgangslage hat sich geändert' + (d ? ' (jetzt ' + temp(d.targetC) + ')' : '') + '. Bitte zurück und neu prüfen.'
          : stop || (late ? 'Endzeit zu nah. Bitte zurück und neu prüfen.' : ''));

  async function confirm() {
    if (!frozen || hold || sending || step !== 'confirm') return;
    const field = pin.current;
    const value = field?.value ?? '';
    if (!/^\d{4,12}$/.test(value)) {
      setError('Bitte die persönliche Eltern-PIN eingeben (4–12 Ziffern).');
      return;
    }
    // The content stays frozen. A fresher approval is used only if the old one ran out.
    const use =
      frozen.approval.until - now > 5000 ? frozen.approval : approval && approval.until - now > 5000 ? approval : null;
    if (!use) {
      setError('Freigabe abgelaufen. Bitte kurz warten und erneut bestätigen.');
      return;
    }
    setError('');
    if (field) field.value = '';
    const result = await send(value, frozen.action, use);
    if (result.kind === 'accepted') {
      track(result.latest);
      setStep('done');
    } else if (result.kind === 'unknown') {
      track(undefined);
      setStep('done');
    } else {
      setError(result.text);
      if (!result.retry) setStep('choose');
      else pin.current?.focus();
    }
  }

  const s = frozen && summary(frozen.action, frozen.hours);
  const stage = progress ? stageOf(progress.status) : -1;
  const failed = progress && stage < 0;
  const big = 'min-h-16 min-w-16 rounded-2xl text-3xl font-bold';
  const primary =
    'min-h-12 rounded-xl bg-teal-900 px-5 py-2 text-lg font-semibold text-white disabled:opacity-50';
  const secondary = 'min-h-12 rounded-xl border border-stone-300 bg-white px-5 py-2 font-semibold';
  return (
    <dialog
      ref={dialog}
      aria-labelledby="target-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!sending) close();
      }}
      className="m-auto w-[min(100vw-1rem,44rem)] max-h-[calc(100dvh-1rem)] overflow-y-auto rounded-2xl p-4 outline-none sm:p-5 backdrop:bg-stone-900/50"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (step === 'choose') next();
          else if (step === 'confirm') void confirm();
        }}
        className="space-y-4"
      >
        <h2 id="target-title" ref={heading} tabIndex={-1} className="text-xl font-bold outline-none">
          {room(deviceId)} · {step === 'choose' ? 'Temperatur ändern' : step === 'confirm' ? 'Bitte prüfen' : 'Auftrag'}
        </h2>

        {step === 'choose' && (
          <>
            <p className="text-sm text-stone-700">
              Jetzt {temp(d?.targetC ?? null)}
              {nextAt && d?.nextC != null && <> · ab {clock(nextAt)} Uhr laut Programm {temp(d.nextC)}</>}
            </p>
            <div className="grid gap-4 sm:grid-cols-2 sm:items-start">
              <fieldset className="rounded-2xl bg-stone-50 p-3">
                <legend className="px-1 font-semibold">Solltemperatur</legend>
                <div className="flex items-center justify-between gap-3">
                  <button
                    type="button"
                    className={big + ' bg-sky-100 text-sky-950 disabled:opacity-40'}
                    aria-label="0,5 Grad kälter"
                    disabled={targetC <= MIN_C}
                    onClick={() => setTarget((t) => clamp(t - STEP_C))}
                  >
                    −
                  </button>
                  <output
                    aria-live="polite"
                    aria-label="Gewählte Temperatur"
                    data-testid="target-value"
                    className="min-w-0 flex-1 whitespace-nowrap text-center text-4xl font-bold tabular-nums xl:text-5xl"
                  >
                    {temp(targetC)}
                  </output>
                  <button
                    type="button"
                    className={big + ' bg-orange-100 text-orange-950 disabled:opacity-40'}
                    aria-label="0,5 Grad wärmer"
                    disabled={targetC >= MAX_C}
                    onClick={() => setTarget((t) => clamp(t + STEP_C))}
                  >
                    +
                  </button>
                </div>
                <p className="mt-2 text-center text-xs text-stone-600">
                  {temp(MIN_C)} bis {temp(MAX_C)} in Schritten von 0,5 °C
                </p>
              </fieldset>
              <fieldset className="rounded-2xl bg-stone-50 p-3">
                <legend className="px-1 font-semibold">Dauer</legend>
                <div role="radiogroup" aria-label="Dauer" className="grid grid-cols-2 gap-2">
                  {[...options, 0].map((h) => {
                    const on = h === hours;
                    return (
                      <button
                        key={h}
                        type="button"
                        role="radio"
                        aria-checked={on}
                        onClick={() => setHours(h)}
                        className={
                          'min-h-14 min-w-0 break-words rounded-xl border px-2 py-1 text-left leading-tight ' +
                          (on ? 'border-teal-900 bg-teal-900 text-white' : 'border-stone-300 bg-white')
                        }
                      >
                        <span className="block font-semibold">{h ? length(h) : 'Bis Programm\u00adwechsel'}</span>
                        <span className="block text-sm">
                          bis {h ? clock(endFor(now, h)) : nextAt ? clock(nextAt) : '–'} Uhr
                        </span>
                      </button>
                    );
                  })}
                </div>
                {!durationOk && nextAt && (
                  <p className="mt-2 text-sm text-amber-900">
                    {length(hours)} passt nicht mehr vor den Programmwechsel. Bitte Dauer wählen.
                  </p>
                )}
              </fieldset>
            </div>
          </>
        )}

        {step !== 'choose' && s && (
          <div className="rounded-2xl bg-teal-50 p-4" data-testid="order-summary">
            <p className="text-sm text-teal-950">{s.room}</p>
            <p className="text-4xl font-bold">{s.target}</p>
            <p className="text-lg font-semibold">{s.period}</p>
            <p className="text-sm text-stone-700">
              Bisher {s.from}. {s.after}
            </p>
          </div>
        )}

        {step === 'confirm' && (
          <label className="grid gap-1 font-semibold">
            Persönliche Eltern-PIN
            <input
              ref={pin}
              autoComplete="off"
              className="min-h-12 rounded-xl border border-stone-300 bg-white p-2 text-lg"
              name="pin"
              type="password"
              inputMode="numeric"
              pattern="[0-9]{4,12}"
              disabled={sending}
            />
          </label>
        )}

        {step === 'done' && (
          <div role="status" aria-live="polite" className="space-y-2">
            {failed ? (
              <p className="rounded-xl bg-red-50 p-3 font-semibold text-red-900">
                {msg(progress.status)}
                {progress.reason && ' · ' + msg(progress.reason)}
              </p>
            ) : progress ? (
              <ol className="space-y-1">
                {STAGES.map((label, i) => (
                  <li
                    key={label}
                    aria-current={i === stage ? 'step' : undefined}
                    className={i <= stage ? 'font-semibold text-teal-900' : 'text-stone-500'}
                  >
                    {i <= stage ? '✓' : '○'} {label}
                  </li>
                ))}
              </ol>
            ) : (
              <p className="rounded-xl bg-amber-50 p-3 text-amber-950">
                Antwort fehlt. Der Auftragsstatus wird geprüft, bitte nicht erneut senden.
              </p>
            )}
            {stage === 3 && s && (
              <p className="rounded-xl bg-teal-900 p-3 text-lg font-semibold text-white">
                {s.room} steht jetzt auf {s.target} {s.period.replace(/^für [^·]+· /, '')}.
              </p>
            )}
            {progress && open.includes(progress.status) && (
              <p className="text-sm text-stone-600">Die Anzeige aktualisiert sich automatisch.</p>
            )}
            {frozen && (
              <details className="text-xs text-stone-600">
                <summary className="cursor-pointer py-1">Technische Details</summary>
                <dl className="grid grid-cols-[auto_1fr] gap-x-3">
                  <dt>Status</dt>
                  <dd>{progress ? progress.status + (progress.reason ? ' · ' + progress.reason : '') : 'keine Antwort'}</dd>
                  <dt>Gerät</dt>
                  <dd>{frozen.action.deviceId}</dd>
                  <dt>Sollwert</dt>
                  <dd>{frozen.action.targetC}</dd>
                  <dt>Ende</dt>
                  <dd>{frozen.action.untilAt ?? 'Programmwechsel ' + frozen.action.expectedNextAt}</dd>
                  <dt>Ausgangswert</dt>
                  <dd>{frozen.action.expectedTargetC} · Revision {frozen.action.expectedRevision}</dd>
                </dl>
              </details>
            )}
          </div>
        )}

        {(error || hold || (step === 'choose' && (block || stop || !approval))) && (
          <p role="alert" className="rounded-xl bg-amber-100 p-3 text-amber-950">
            {error || hold || block || stop || 'Freigabe wird geladen …'}
          </p>
        )}

        <div className="flex flex-wrap gap-3">
          {step === 'choose' && (
            <button className={primary} disabled={!canFreeze}>
              Weiter
            </button>
          )}
          {step === 'confirm' && (
            <>
              <button className={primary} disabled={!!hold || sending} aria-busy={sending}>
                {sending ? 'Wird gesendet …' : 'Verbindlich bestätigen'}
              </button>
              <button
                type="button"
                className={secondary}
                disabled={sending}
                onClick={() => {
                  setError('');
                  setStep('choose');
                }}
              >
                Zurück
              </button>
            </>
          )}
          <button type="button" className={secondary} disabled={sending} onClick={close}>
            {step === 'done' ? 'Schließen' : 'Abbrechen'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
