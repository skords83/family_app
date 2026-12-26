// Shared wording, types and formatting for the heating control views.
export const stamp = (v: string) =>
  new Date(v).toLocaleString('de-DE', { timeZone: 'Europe/Berlin', dateStyle: 'short', timeStyle: 'short' });
export const clock = (v: string | number) =>
  new Date(v).toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin', timeStyle: 'short' });
export const temp = (n: number | null) => (n == null ? '–' : n.toLocaleString('de-DE') + ' °C');
export const names: Record<string, string> = {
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
export const room = (id: string) => names[id.slice(11)] ?? id;
// Everyday wording. Internal codes stay available behind the info symbol.
const messages: Record<string, string> = {
  disabled: 'Die Heizungssteuerung ist ausgeschaltet',
  no_data: 'Wird gerade abgefragt …',
  updating: 'Die Heizungssteuerung wird gerade aktualisiert',
  member: 'Nur für angemeldete Familienmitglieder',
  busy: 'Eine Änderung läuft noch · bitte kurz warten',
  stale: 'Das Thermostat meldet sich gerade nicht',
  offline: 'Das Thermostat ist nicht erreichbar',
  fault_or_unknown: 'Das Thermostat meldet eine Störung',
  protected_or_unknown: 'Das Thermostat ist gerade geschützt, zum Beispiel wegen eines offenen Fensters',
  unknown_value: 'Die eingestellte Temperatur ist gerade unbekannt',
  unverified: 'Für diesen Raum noch nicht freigegeben',
  next_unknown_or_close: 'Das Heizprogramm wechselt gleich · danach ist wieder eine Änderung möglich',
  manual_priority: 'Eine eigene Einstellung hat gerade Vorrang',
  restore_unverified: 'Zurück zum Heizprogramm ist gerade nicht möglich',
  window_missed: 'Startzeit verpasst',
  no_transition_proof: 'Der Wechsel wurde nicht bestätigt',
  schedule_unverified: 'Das Heizprogramm ist unklar · bitte prüfen lassen',
  sync_stale: 'Die Heizungssteuerung ist gerade nicht erreichbar',
  unknown_command: 'Unbekannte Änderung gefunden · bitte prüfen lassen',
  revision_conflict: 'Der Ferienplan wurde inzwischen geändert',
  state_conflict: 'Die Einstellung hat sich inzwischen geändert',
  journal_conflict: 'Unklarer Zustand · bitte prüfen lassen',
  expired_or_clock: 'Die Zeit ist abgelaufen',
  invalid: 'Diese Eingabe ist nicht möglich',
  already_set: 'War bereits so eingestellt',
  no_plan: 'Kein Ferienplan vorhanden',
  queued: 'Wird eingestellt …',
  offered: 'Wird eingestellt …',
  pending: 'Wird eingestellt …',
  confirmed: 'Erledigt',
  stored: 'Ferienplan gespeichert',
  rejected: 'Nicht ausgeführt',
  uncertain: 'Ergebnis unklar · bitte prüfen',
  overridden: 'Inzwischen wurde an der Heizung etwas anderes eingestellt',
  changed: 'Nicht ausgeführt · die Ausgangslage hat sich geändert',
  expired: 'Nicht ausgeführt · die Zeit ist abgelaufen',
  unresolved: 'Ergebnis unklar · bitte prüfen, bevor ihr es erneut versucht',
  manual: 'Eigene Einstellung',
  vacation: 'Ferien',
  restore: 'Zurück zum Programm',
  parent: 'PIN nicht korrekt oder keine Elternberechtigung',
  idempotency_conflict: 'Diese Änderung wurde bereits gesendet',
  wait: 'Bitte eine Minute bis zur nächsten Änderung warten',
  persistence: 'Konnte nicht gespeichert werden · nicht ausgeführt',
};
export const msg = (s: string) =>
  Object.prototype.hasOwnProperty.call(messages, s) ? messages[s] : 'Unbekannter Zustand · Änderungen gesperrt';
export type Plan = { startDate: string; endDate: string };
export type Target = {
  type: 'setTarget';
  deviceId: string;
  targetC: number;
  expectedTargetC: number;
  expectedNextC: number;
  expectedNextAt: string;
  untilAt?: string;
};
export type Restore = {
  type: 'restoreProgram';
  deviceId: string;
  expectedTargetC: number;
  expectedNextC: number;
  expectedNextAt: string;
};
export type Action = ({ type: 'cancelVacation' } | ({ type: 'setVacation' } & Plan) | Target | Restore) & {
  expectedRevision: number;
};
export type TargetOrder = Target & { expectedRevision: number };
export type Device = {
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
export type Approval = { key: string; proof: string; until: number };
// Limits for manual changes, sent by the backend from the one shared source
// (shared/constants/heatingRules.json), the same file the Loki gateway uses.
export type Rules = {
  minC: number;
  maxC: number;
  stepC: number;
  minDurationMs: number;
  switchMarginMs: number;
  maxSwitchAheadMs: number;
  freshMs: number;
  approvalMs: number;
  commandTtlMs: number;
  actionGapMs: number;
  durationsH: number[];
  uiEndMarginMs: number;
  uiSwitchGuardMs: number;
};
export type Latest = { action: Action; status: string; reason: string | null };
// Why a device cannot take a manual setpoint right now ('' = it can).
export function why(d: Device, now: number, r: Rules) {
  // Right after a gateway restart nothing has been read yet: that is not a fault.
  if (d.blocked === 'fault_or_unknown' && !d.observedAt) return msg('no_data');
  if (d.blocked) return msg(d.blocked);
  if (d.last === 'pending') return msg('busy');
  if (!d.observedAt || now - Date.parse(d.observedAt) > r.freshMs || now < Date.parse(d.observedAt))
    return msg('stale');
  if (d.targetC === null) return msg('unknown_value');
  const gap = d.nextAt ? Date.parse(d.nextAt) - now : 0;
  if (d.nextC === null || gap <= r.switchMarginMs || gap > r.maxSwitchAheadMs) return msg('next_unknown_or_close');
  // Stricter than the server: a change that would end within minutes only races the programme.
  if (gap < r.uiSwitchGuardMs)
    return 'Das Heizprogramm wechselt um ' + clock(d.nextAt!) + ' Uhr auf ' + temp(d.nextC) + ' · danach ist wieder eine Änderung möglich';
  return '';
}
// Problems worth a colour; everything else is plain information.
export const alarming = (reason: string) => ['offline', 'fault_or_unknown', 'stale', 'unknown_value'].includes(reason);
// Same order as far as the user is concerned (the server adds ids and timestamps).
export function sameOrder(a: Action, b: Action) {
  const keys = ['type', 'deviceId', 'targetC', 'untilAt', 'expectedTargetC', 'expectedNextAt', 'expectedRevision'];
  const pick = (x: Action) => keys.map((k) => (x as Record<string, unknown>)[k] ?? null);
  return JSON.stringify(pick(a)) === JSON.stringify(pick(b));
}
export const open = ['queued', 'offered', 'pending'];
export type Outcome =
  | { kind: 'accepted'; latest: Latest }
  | { kind: 'refused'; text: string; status: number; retry: boolean }
  | { kind: 'unknown' };
