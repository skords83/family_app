'use client';
import { useCallback, useEffect, useRef, useState } from 'react';

const base = (process.env.NEXT_PUBLIC_API_URL ?? '') + '/api/heating/';
const stamp = (v: string) =>
  new Date(v).toLocaleString('de-DE', { timeZone: 'Europe/Berlin', dateStyle: 'short', timeStyle: 'short' });
const berlin = (n: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date(n));
const label = (v: string) => v.split('-').reverse().join('.');
const temp = (n: number | null) => (n == null ? '–' : n.toLocaleString('de-DE') + ' °C');
const names: Record<string, string> = {
  kueche: 'Küche',
  essecke: 'Essecke',
  buecherecke: 'Bücherecke',
  buero: 'Büro',
  schlafzimmer: 'Schlafzimmer',
  samu: 'Samu',
  smilla: 'Smilla',
  sophine: 'Sophine',
  silja: 'Silja',
};
const room = (id: string) => names[id.slice(11)];
const messages: Record<string, string> = {
  disabled: 'Schreiben ausgeschaltet',
  busy: 'Bestätigung ausstehend',
  stale: 'Messwert veraltet',
  offline: 'Nicht erreichbar',
  fault_or_unknown: 'Gerätestatus prüfen',
  protected_or_unknown: 'Schutzfunktion oder unklarer Zustand',
  unknown_value: 'Sollwert fehlt',
  unverified: 'Gerät nicht freigegeben',
  next_unknown_or_close: 'Schaltpunkt zu nah oder unbekannt',
  manual_priority: 'Manuelle Wahl hat Vorrang',
  restore_unverified: 'Rücknahme nicht sicher',
  window_missed: 'Zeitfenster verpasst',
  no_transition_proof: 'Wechsel nicht nachgewiesen',
  schedule_unverified: 'Zeitprogramm prüfen',
  sync_stale: 'Kein aktueller Steuerkontakt',
  unknown_command: 'Unbekannter Auftrag im Journal',
  revision_conflict: 'Planversion prüfen',
  state_conflict: 'Sollwert oder Folgetermin geändert',
  journal_conflict: 'Widerspruch im Journal',
  expired_or_clock: 'Frist oder Uhrzeit prüfen',
  invalid: 'Ungültige Eingabe',
  already_set: 'Wert war bereits eingestellt',
  no_plan: 'Kein laufender oder geplanter Zeitraum',
  queued: 'In der App gespeichert',
  offered: 'An Loki angeboten · Empfang offen',
  pending: 'Rücklesen ausstehend',
  confirmed: 'Sollwert bestätigt',
  stored: 'Plan auf Loki gespeichert',
  rejected: 'Abgelehnt',
  uncertain: 'Ergebnis ungewiss',
  overridden: 'Anderer Sollwert erkannt',
  changed: 'Vorwerte geändert · neue Freigabe nötig',
  expired: 'Vor Übergabe abgelaufen',
  unresolved: 'Ausgang ungeklärt · Journal prüfen',
  manual: 'Manuell',
  vacation: 'Ferien',
  restore: 'Rücknahme',
  parent: 'Persönliche Eltern-PIN prüfen',
  wait: 'Eine Minute zwischen Aufträgen abwarten',
  persistence: 'Loki konnte den Auftrag nicht speichern · nicht ausgeführt',
};
const msg = (s: string) =>
  Object.prototype.hasOwnProperty.call(messages, s) ? messages[s] : 'Unbekannter Status · gesperrt';
type Plan = { startDate: string; endDate: string };
type Target = {
  type: 'setTarget';
  deviceId: string;
  targetC: number;
  expectedTargetC: number;
  expectedNextC: number;
  expectedNextAt: string;
  untilAt?: string;
};
type Restore = {
  type: 'restoreProgram';
  deviceId: string;
  expectedTargetC: number;
  expectedNextC: number;
  expectedNextAt: string;
};
type Action = ({ type: 'cancelVacation' } | ({ type: 'setVacation' } & Plan) | Target | Restore) & {
  expectedRevision: number;
};
const clock = (v: string) =>
  new Date(v).toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin', timeStyle: 'short' });
type Device = {
  deviceId: string;
  observedAt: string | null;
  nextAt: string | null;
  nextC: number | null;
  targetC: number | null;
  blocked: string | null;
  vacationBlocked: string | null;
  last: string | null;
  lastAt: string | null;
  lastKind: string | null;
  ownedUntil: string | null;
};
type Approval = { key: string; proof: string; until: number };
type Data = {
  serverAt: string;
  receivedAt: string | null;
  approval: Approval | null;
  blocked: string | null;
  availableAt: string | null;
  snapshot: {
    sentAt: string;
    revision: number;
    plan: Plan | null;
    active: boolean;
    devices: Device[];
  } | null;
  latest: { action: Action; status: string; reason: string | null } | null;
};
const button = 'min-h-11 rounded-xl bg-teal-900 px-4 py-2 font-semibold text-white disabled:opacity-50';
const input = 'min-h-11 min-w-0 max-w-full rounded-xl border border-stone-300 bg-white p-2';
function why(d: Device, now: number) {
  if (d.blocked) return msg(d.blocked);
  if (d.last === 'pending') return msg('busy');
  if (!d.observedAt || now - Date.parse(d.observedAt) > 90000 || now < Date.parse(d.observedAt))
    return msg('stale');
  if (d.targetC === null) return msg('unknown_value');
  const gap = d.nextAt ? Date.parse(d.nextAt) - now : 0;
  if (d.nextC === null || gap <= 120000 || gap > 86400000) return msg('next_unknown_or_close');
  return '';
}
const period = (p: Plan) => label(p.startDate) + ' bis einschließlich ' + label(p.endDate);
function describe(a: Action) {
  if (a.type === 'setTarget')
    return room(a.deviceId) + ' · ' + temp(a.targetC) + (a.untilAt ? ' bis ' + clock(a.untilAt) + ' Uhr' : '');
  if (a.type === 'restoreProgram') return room(a.deviceId) + ' · zurück zum Programm';
  if (a.type === 'cancelVacation') return 'Ferien beenden';
  return 'Ferien · ' + period(a);
}
export function useControl(now: number) {
  const [data, set] = useState<Data>();
  const [failed, fail] = useState(false);
  const [notice, say] = useState('');
  const [sending, send] = useState(false);
  const [proposal, propose] = useState<{ action: Action; approval: Approval; plan: Plan | null }>();
  const request = useRef<AbortController | undefined>(undefined);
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
        set(undefined);
        propose(undefined);
        fail(false);
        return;
      }
      if (!r.ok) throw Error();
      const next = await r.json();
      if (request.current === current) {
        set(next);
        fail(false);
        if (!next.approval) propose(undefined);
      }
    } catch {
      if (request.current === current) fail(true);
    } finally {
      clearTimeout(timer);
    }
  }, []);
  useEffect(() => {
    void refresh();
    const t = setInterval(refresh, 15000);
    const wake = () => {
      if (document.hidden) propose(undefined);
      else void refresh();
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
  const snap = data?.snapshot;
  const offline =
    failed ||
    !snap ||
    !data?.receivedAt ||
    now - Date.parse(snap.sentAt) >= 60000 ||
    now - Date.parse(data.receivedAt) >= 60000;
  const block = offline
    ? msg('sync_stale')
    : data?.blocked
      ? msg(data.blocked)
      : data?.availableAt && Date.parse(data.availableAt) > now
        ? msg('wait')
        : '';
  const preview = (action: Action) => {
    if (data?.approval && snap && !block) {
      say('');
      propose({ action, approval: data.approval, plan: snap.plan });
    }
  };
  const review = proposal?.action;
  const changed =
    proposal &&
    (!snap ||
      proposal.approval.until <= now ||
      review?.expectedRevision !== snap.revision ||
      ((review?.type === 'setTarget' || review?.type === 'restoreProgram') &&
        !snap.devices.some(
          (d) =>
            d.deviceId === review.deviceId &&
            !why(d, now) &&
            d.targetC === review.expectedTargetC &&
            d.nextAt === review.expectedNextAt &&
            d.nextC === review.expectedNextC,
        )));
  async function submit(pin: string, action: Action) {
    if (!proposal || sending || block || changed) return;
    const { approval } = proposal;
    send(true);
    say('');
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
        body: JSON.stringify({ action, pin }),
      });
      if (r.status === 202)
        say('Auftrag gespeichert. Die Bestätigung von Loki erscheint unter „Letzter Auftrag“.');
      else if (r.status === 429) say('Zu viele Versuche. Bitte später erneut versuchen.');
      else if (r.status >= 500) throw Error();
      else {
        const info = await r.json().catch(() => ({}));
        say(info.error ? msg(info.error) : 'Freigabe abgelaufen. Bitte erneut prüfen.');
      }
    } catch {
      say('Antwort fehlt. Bitte den Auftragsstatus prüfen, bevor ihr erneut bestätigt.');
    } finally {
      send(false);
      propose(undefined);
      void refresh();
    }
  }
  function device(id: string) {
    const d = snap?.devices.find((x) => x.deviceId === id);
    if (!d || !snap) return null;
    const stop = why(d, now);
    return (
      <div className="text-sm space-y-1 mt-2 border-t border-stone-100 pt-2">
        <p>
          Nächster Wechsel · {d.nextAt ? stamp(d.nextAt) : '–'} · {temp(d.nextC)}
        </p>
        <p className="text-xs text-stone-600">
          Steuerstand {d.observedAt ? stamp(d.observedAt) : '–'} · Soll {temp(d.targetC)}
        </p>
        {d.last && (
          <p>
            {d.lastKind ? msg(d.lastKind) : 'Letzte Aktion'} · {msg(d.last)} {d.lastAt && stamp(d.lastAt)}
          </p>
        )}
        {d.ownedUntil && Date.parse(d.ownedUntil) > now && (
          <p className="text-teal-800">
            {offline ? 'Zuletzt gemeldet' : d.lastKind === 'manual' ? 'Manuell' : 'Ferienübernahme'} bis{' '}
            {stamp(d.ownedUntil)} · danach Programm
          </p>
        )}
        {stop && <p className="text-amber-900">{stop}</p>}
        {d.vacationBlocked && <p>Ferien · {msg(d.vacationBlocked)}</p>}
        {data?.approval && !block && !stop && (
          <button
            className="min-h-11 text-teal-900 font-bold"
            onClick={() =>
              preview({
                type: 'setTarget',
                deviceId: id,
                expectedRevision: snap.revision,
                expectedTargetC: d.targetC!,
                expectedNextC: d.nextC!,
                expectedNextAt: d.nextAt!,
                targetC: Math.min(23, Math.max(18, d.targetC!)),
              })
            }
          >
            Sollwert ändern
          </button>
        )}
        {data?.approval && !block && !stop && d.lastKind === 'manual' && d.last === 'confirmed' && (
          <button
            className="min-h-11 ml-4 text-teal-900 font-bold"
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
    );
  }
  const latest = data?.latest;
  const plan = snap?.plan;
  const today = berlin(now);
  const banner = data ? (
    <section className="rounded-2xl bg-white border border-stone-200 p-4 space-y-2 mb-4 text-sm">
      <div className="flex flex-wrap justify-between items-center gap-2">
        <h2 className="font-bold text-lg">Ferien zu Hause</h2>
        <span>{snap ? 'Steuerkontakt · ' + stamp(snap.sentAt) : 'Warte auf Loki'}</span>
      </div>
      {block && <p className="font-semibold text-amber-900">{block}</p>}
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
            : 'Kein Ferienplan auf Loki'}
        </p>
      )}
      <p>Nur Mo–Fr · Start zwischen 08:00 und vor 08:15 Uhr. Keine Nachholung. Abendverlängerung gesperrt.</p>
      {latest && (
        <p className="rounded-xl bg-stone-100 p-2">
          Letzter Auftrag · {describe(latest.action)} ·{' '}
          <b>
            {latest.action.type === 'cancelVacation' && latest.status === 'stored'
              ? 'Plan auf Loki beendet'
              : msg(latest.status)}
          </b>
          {latest.reason && ' · ' + msg(latest.reason)}
        </p>
      )}
      {latest?.action.type === 'cancelVacation' && latest.status !== 'stored' && plan && (
        <p>Bis zur Bestätigung kann der bisherige Plan auf Loki weiterlaufen.</p>
      )}
      {notice && <p role="status">{notice}</p>}
      {snap && data.approval && !block && (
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
          stop={block || (changed ? 'Vorschau abgelaufen oder Zustand geändert. Bitte neu öffnen.' : '')}
          busy={sending}
          cancel={() => propose(undefined)}
          submit={submit}
        />
      )}
    </section>
  ) : failed ? (
    <p role="alert">Steuerung nicht erreichbar. Messwerte bleiben separat verfügbar.</p>
  ) : null;
  return { device, banner };
}
// Whole hours from now that end at least two minutes before the switch point (backend rule).
function durations(now: number, nextAt: string) {
  const out: string[] = [];
  for (const h of [1, 2, 3, 4, 6]) {
    const v = Math.floor((now + h * 3600000) / 60000) * 60000;
    if (v <= Date.parse(nextAt) - 300000) out.push(new Date(v).toISOString());
  }
  return out;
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
  submit: (pin: string, action: Action) => void;
}) {
  const [a, edit] = useState(initial);
  const [ready, confirm] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const e = dialog.current!;
    e.showModal();
    return () => e.close();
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
      className="m-auto max-h-[90dvh] overflow-y-auto w-full max-w-lg rounded-2xl p-5 backdrop:bg-stone-900/50"
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (stop || busy || !valid) return;
          if (!ready) {
            confirm(true);
            return;
          }
          const field = e.currentTarget.elements.namedItem('pin') as HTMLInputElement;
          const pin = field.value;
          field.value = '';
          submit(pin, a);
        }}
      >
        <h2 className="text-xl font-bold">
          {ready
            ? 'Elternfreigabe'
            : a.type === 'setTarget' || a.type === 'restoreProgram'
              ? room(a.deviceId)
              : 'Ferien zu Hause'}
        </h2>
        {a.type === 'setTarget' ? (
          <>
            <label className="flex flex-wrap items-center gap-3">
              Sollwert von {temp(a.expectedTargetC)} auf
              <select
                className={input}
                disabled={ready}
                value={a.targetC}
                onChange={(e) => edit({ ...a, targetC: Number(e.target.value) })}
              >
                {Array.from({ length: 11 }, (_, i) => 18 + i / 2).map((v) => (
                  <option key={v} value={v}>
                    {temp(v)}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-wrap items-center gap-3">
              Dauer
              <select
                className={input}
                disabled={ready}
                value={a.untilAt ?? ''}
                onChange={(e) => edit({ ...a, untilAt: e.target.value || undefined })}
              >
                <option value="">bis zum Schaltpunkt {clock(a.expectedNextAt)} Uhr</option>
                {durations(now, a.expectedNextAt).map((v) => (
                  <option key={v} value={v}>
                    bis {clock(v)} Uhr
                  </option>
                ))}
              </select>
            </label>
            <p>
              {a.untilAt
                ? `Um ${clock(a.untilAt)} Uhr stellt Loki den Programmwert wieder her.`
                : `Bis zum nächsten Schaltpunkt um ${stamp(a.expectedNextAt)} Uhr.`}{' '}
              Danach laut Programm {temp(a.expectedNextC)}.
            </p>
            <p>Die manuelle Wahl hat Vorrang vor den Ferienzeiten.</p>
          </>
        ) : a.type === 'restoreProgram' ? (
          <p>
            Loki stellt den Sollwert von {temp(a.expectedTargetC)} zurück auf den Wert des Heizprogramms. Ab{' '}
            {stamp(a.expectedNextAt)} Uhr gilt ohnehin wieder das Programm.
          </p>
        ) : (
          <>
            {old && old.endDate >= today && (
              <p className="bg-amber-50 p-3 rounded-xl">
                Bisheriger Zeitraum · {period(old)}.{' '}
                {a.type === 'setVacation' ? (
                  <>
                    Nur der neue Zeitraum gilt.
                    {removed.length > 0 && (
                      <strong className="block">Entfallende Kalendertage · {removed.join(', ')}</strong>
                    )}
                  </>
                ) : (
                  'Der Plan endet nach Bestätigung durch Loki. Eine sichere Rücknahme einzelner Sollwerte ist nicht immer möglich.'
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
        {ready && (
          <>
            <p className="font-bold">{describe(a)}</p>
            <label className="grid gap-1">
              Persönliche Eltern-PIN
              <input
                autoComplete="off"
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
            {busy ? 'Speichern …' : ready ? 'Verbindlich bestätigen' : 'Vorschau prüfen'}
          </button>
          <button type="button" className={input} disabled={busy} onClick={cancel}>
            Abbrechen
          </button>
        </div>
      </form>
    </dialog>
  );
}
