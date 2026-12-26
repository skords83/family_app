'use client';
import { useEffect, useRef, useState } from 'react';
import { Info } from 'lucide-react';
import {
  type Approval,
  type Device,
  type Latest,
  type Outcome,
  type Rules,
  type Target,
  type TargetOrder,
  clock,
  msg,
  room,
  sameOrder,
  temp,
  why,
} from './format';

export const endFor = (now: number, hours: number) => Math.floor((now + hours * 3600000) / 60000) * 60000;
const length = (h: number) => (h === 1 ? '1 Stunde' : h + ' Stunden');

// The summary is rendered from the frozen order object, the very one that is sent.
export function summary(a: Target, hours: number) {
  return {
    room: room(a.deviceId),
    target: temp(a.targetC),
    from: temp(a.expectedTargetC),
    until: 'bis ' + clock(a.untilAt ?? a.expectedNextAt) + ' Uhr',
    period: a.untilAt
      ? 'für ' + length(hours) + ' · bis ' + clock(a.untilAt) + ' Uhr'
      : 'bis zum Programmwechsel um ' + clock(a.expectedNextAt) + ' Uhr',
    after: a.untilAt
      ? 'Danach gilt wieder das Heizprogramm.'
      : 'Danach gilt das Heizprogramm mit ' + temp(a.expectedNextC) + '.',
  };
}

// Technical steps, only behind the info symbol. A confirmation is the FRITZ!Box reading the new
// value back; the thermostat itself takes it over at its next radio contact.
const STAGES = [
  'Angenommen',
  'An die Heizungssteuerung übergeben',
  'An die FRITZ!Box gesendet',
  'Von der FRITZ!Box bestätigt',
];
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
  rules,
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
  rules: Rules;
  send: (action: TargetOrder, approval: Approval) => Promise<Outcome>;
  close: () => void;
}) {
  const clamp = (n: number) => Math.min(rules.maxC, Math.max(rules.minC, Math.round(n / rules.stepC) * rules.stepC));
  // Loki restores the programme value itself at untilAt; the backend accepts an end at least ten
  // minutes ahead and two minutes before the switch point. The margin leaves room to confirm.
  const fits = (at: number, hours: number, nextAt: string) =>
    hours === 0 || endFor(at, hours) <= Date.parse(nextAt) - rules.uiEndMarginMs;
  // Local form state. Background refreshes only change props, never these values.
  const [targetC, setTarget] = useState(() => clamp(device?.targetC ?? 21));
  const [hours, setHours] = useState(() => (device?.nextAt && fits(now, 1, device.nextAt) ? 1 : 0));
  const [step, setStep] = useState<Step>('choose');
  const [frozen, freeze] = useState<Frozen>();
  const [error, setError] = useState('');
  const [tracked, track] = useState<Latest>();
  const [info, showInfo] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const e = dialog.current!;
    if (!e.open) e.showModal?.();
    // Focus the heading, not a control: stray keys must not change any value.
    heading.current?.focus();
    return () => e.close?.();
  }, []);
  useEffect(() => {
    if (step === 'confirm') confirmButton.current?.focus();
  }, [step]);
  useEffect(() => {
    // Leaving the page returns from the confirmation to the choice; the values stay.
    const hide = () => {
      if (document.hidden) setStep((s) => (s === 'confirm' ? 'choose' : s));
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
  const stop = d ? why(d, now, rules) : 'Gerät meldet sich nicht';
  const nextAt = d?.nextAt ?? null;
  const options = nextAt ? rules.durationsH.filter((h) => fits(now, h, nextAt)) : [];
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
  const late = frozen?.action.untilAt
    ? Date.parse(frozen.action.untilAt) - now < rules.minDurationMs + 60000
    : false;
  const hold =
    step !== 'confirm'
      ? ''
      : block ||
        (drift
          ? 'Ausgangslage hat sich geändert' + (d ? ' (jetzt ' + temp(d.targetC) + ')' : '') + '. Bitte zurück und neu prüfen.'
          : stop || (late ? 'Endzeit zu nah. Bitte zurück und neu prüfen.' : ''));

  async function confirm() {
    if (!frozen || hold || sending || step !== 'confirm') return;
    // The content stays frozen. A fresher approval is used only if the old one ran out.
    const use =
      frozen.approval.until - now > 5000 ? frozen.approval : approval && approval.until - now > 5000 ? approval : null;
    if (!use) {
      setError('Freigabe abgelaufen. Bitte kurz warten und erneut bestätigen.');
      return;
    }
    setError('');
    const result = await send(frozen.action, use);
    if (result.kind === 'accepted') {
      track(result.latest);
      setStep('done');
    } else if (result.kind === 'unknown') {
      track(undefined);
      setStep('done');
    } else {
      setError(result.text);
      if (!result.retry) setStep('choose');
    }
  }

  const s = frozen && summary(frozen.action, frozen.hours);
  const stage = progress ? stageOf(progress.status) : -1;
  const failed = progress && stage < 0;
  // One short line for everyone; the technical steps are behind the info symbol.
  const line = !progress
    ? 'Antwort fehlt. Der Auftrag wird geprüft, bitte nicht erneut senden.'
    : failed
      ? msg(progress.status) + (progress.reason ? ' · ' + msg(progress.reason) : '')
      : stage < 3
        ? 'Wird eingestellt …'
        : progress.reason === 'already_set'
          ? 'War bereits so eingestellt.'
          : 'Eingestellt. Das Thermostat übernimmt den Wert in den nächsten Minuten.';
  const tone = !progress ? 'text-family-warning' : failed ? 'text-family-danger' : stage === 3 ? 'text-family-success' : 'text-family-text2';
  const step05 = temp(rules.stepC).replace(' °C', '');
  const big = 'grid size-16 shrink-0 place-items-center rounded-full border border-family-border-ui text-3xl font-bold disabled:opacity-30';
  const primary =
    'min-h-12 flex-1 rounded-xl bg-teal-900 px-5 py-2 text-lg font-semibold text-white disabled:opacity-50';
  const secondary = 'min-h-12 rounded-xl border border-family-border-ui bg-family-surface px-5 py-2 font-semibold';
  const shownC = s ? s.target : temp(targetC);
  return (
    <dialog
      ref={dialog}
      aria-labelledby="target-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!sending) close();
      }}
      className="m-auto w-[min(100vw-1rem,26rem)] max-h-[calc(100dvh-1rem)] overflow-y-auto rounded-2xl p-5 outline-none backdrop:bg-stone-900/50"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (step === 'choose') next();
          else if (step === 'confirm') void confirm();
        }}
        className="space-y-5"
      >
        <div className="flex items-start justify-between gap-3">
          <h2 id="target-title" ref={heading} tabIndex={-1} className="text-xl font-bold outline-none">
            {room(deviceId)}
          </h2>
          <button
            type="button"
            aria-label="Technische Details"
            aria-expanded={info}
            onClick={() => showInfo((v) => !v)}
            className="-m-2 grid size-11 place-items-center rounded-full text-family-text3"
          >
            <Info size={20} aria-hidden="true" />
          </button>
        </div>

        <div className="text-center" data-testid={step === 'choose' ? undefined : 'order-summary'}>
          <div className="flex items-center justify-center gap-4">
            {step === 'choose' && (
              <button
                type="button"
                className={big}
                aria-label={step05 + ' Grad kälter'}
                disabled={targetC <= rules.minC}
                onClick={() => setTarget((t) => clamp(t - rules.stepC))}
              >
                −
              </button>
            )}
            {step === 'choose' ? (
              <output
                aria-live="polite"
                aria-label="Gewählte Temperatur"
                data-testid="target-value"
                className="min-w-0 whitespace-nowrap text-6xl font-bold tabular-nums"
              >
                {shownC}
              </output>
            ) : (
              <p data-testid="target-value" className="min-w-0 whitespace-nowrap text-6xl font-bold tabular-nums">
                {shownC}
              </p>
            )}
            {step === 'choose' && (
              <button
                type="button"
                className={big}
                aria-label={step05 + ' Grad wärmer'}
                disabled={targetC >= rules.maxC}
                onClick={() => setTarget((t) => clamp(t + rules.stepC))}
              >
                +
              </button>
            )}
          </div>
          {step === 'choose' ? (
            <p className="mt-2 text-sm text-family-text2">Jetzt {temp(d?.targetC ?? null)}</p>
          ) : (
            s && (
              <>
                <p className="mt-2 text-lg font-semibold">{s.until}</p>
                <p className="text-sm text-family-text2">{s.after}</p>
              </>
            )
          )}
        </div>

        {step === 'choose' && (
          <div role="radiogroup" aria-label="Dauer" className="flex flex-wrap justify-center gap-2">
            {[...options, 0].map((h) => {
              const on = h === hours;
              return (
                <button
                  key={h}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  aria-label={(h ? length(h) : 'Bis Programmwechsel') + ' bis ' + (h ? clock(endFor(now, h)) : nextAt ? clock(nextAt) : '–') + ' Uhr'}
                  onClick={() => setHours(h)}
                  className={
                    'min-h-12 rounded-full border px-4 py-1 font-semibold ' +
                    (on ? 'border-teal-900 bg-teal-900 text-white' : 'border-family-border-ui bg-family-surface text-family-text')
                  }
                >
                  {h ? h + ' Std.' : 'bis ' + (nextAt ? clock(nextAt) : '–')}
                </button>
              );
            })}
          </div>
        )}
        {step === 'choose' && nextAt && (
          <p className="text-center text-sm text-family-text2">
            {durationOk
              ? (hours ? 'bis ' + clock(endFor(now, hours)) + ' Uhr' : 'bis zum Programmwechsel um ' + clock(nextAt) + ' Uhr') +
                ', danach Heizprogramm'
              : length(hours) + ' passt nicht mehr vor den Programmwechsel. Bitte Dauer wählen.'}
          </p>
        )}

        {step === 'done' && (
          <p role="status" aria-live="polite" className={'text-center text-lg font-semibold ' + tone}>
            {line}
          </p>
        )}

        {(error || hold || (step === 'choose' && (block || stop || !approval))) && (
          <p role="alert" className="rounded-xl bg-family-warm p-3 text-center text-family-warning">
            {error || hold || block || stop || 'Freigabe wird geladen …'}
          </p>
        )}

        {info && (
          <div data-details className="space-y-2 rounded-xl bg-family-surface2 p-3 text-xs text-family-text2">
            <ol className="space-y-0.5">
              {STAGES.map((label, i) => (
                <li key={label} aria-current={i === stage ? 'step' : undefined} className={i <= stage ? 'font-semibold' : ''}>
                  {i <= stage ? '✓' : '○'} {label}
                </li>
              ))}
            </ol>
            <p>
              „Bestätigt“ heißt: Die FRITZ!Box meldet den neuen Sollwert zurück. Das Thermostat übernimmt ihn beim
              nächsten Funkkontakt, meist innerhalb weniger Minuten.
            </p>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3">
              <dt>Status</dt>
              <dd>{progress ? progress.status + (progress.reason ? ' · ' + progress.reason : '') : step === 'done' ? 'keine Antwort' : '–'}</dd>
              <dt>Gerät</dt>
              <dd>{deviceId}</dd>
              <dt>Sollwert</dt>
              <dd>{frozen ? frozen.action.targetC : targetC}</dd>
              <dt>Ende</dt>
              <dd>{frozen ? (frozen.action.untilAt ?? 'Programmwechsel ' + frozen.action.expectedNextAt) : '–'}</dd>
              <dt>Ausgangswert</dt>
              <dd>
                {frozen ? frozen.action.expectedTargetC + ' · Revision ' + frozen.action.expectedRevision : (d?.targetC ?? '–')}
              </dd>
            </dl>
          </div>
        )}

        <div className="flex flex-wrap gap-3">
          {step === 'choose' && (
            <button className={primary} disabled={!canFreeze}>
              Weiter
            </button>
          )}
          {step === 'confirm' && (
            <>
              <button ref={confirmButton} className={primary} disabled={!!hold || sending} aria-busy={sending}>
                {sending ? 'Wird gesendet …' : 'Bestätigen'}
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
          <button
            type="button"
            className={step === 'done' ? primary : secondary}
            disabled={sending}
            onClick={close}
          >
            {step === 'done' ? 'Schließen' : 'Abbrechen'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
