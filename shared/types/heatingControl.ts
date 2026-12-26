import { z } from 'zod';
import rules from '../constants/heatingRules.json';

// The one binding source for the limits of manual heating changes. The backend validates with
// it, sends it to the app (GET /heating/control) and the Loki gateway embeds the same file.
export const heatingRules = Object.freeze({ ...rules, durationsH: Object.freeze([...rules.durationsH]) });

export const thermostatIds = [
  'buero',
  'kueche',
  'essecke',
  'buecherecke',
  'schlafzimmer',
  'samu',
  'smilla',
  'sophine',
  'silja',
].map((s) => 'thermostat_' + s);
const id = z.string().refine((v) => thermostatIds.includes(v));
const iso = z
  .string()
  .regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/)
  .refine((v) => Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v);
const day = z
  .string()
  .regex(/^\d{4}-\d\d-\d\d$/)
  .refine((v) => Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v);
export const commandKey = z.string().regex(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
const revision = z.number().int().nonnegative().safe();
const degrees = z.number().min(4).max(28).multipleOf(0.5);
const reason = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,63}$/)
  .nullable();
const dates = { startDate: day, endDate: day };
const plan = z.object(dates).strict();
const device = z
  .object({
    deviceId: id,
    observedAt: iso.nullable(),
    targetC: degrees.nullable(),
    nextAt: iso.nullable(),
    nextC: degrees.nullable(),
    blocked: reason,
    vacationBlocked: reason,
    last: z.enum(['pending', 'confirmed', 'overridden', 'uncertain']).nullable(),
    lastAt: iso.nullable(),
    lastKind: z.enum(['manual', 'vacation', 'restore']).nullable(),
    ownedUntil: iso.nullable(),
  })
  .strict();
// System events of the gateway: automatic returns and dropped holds, tied to the order that
// started the hold (null for vacation holds). They never become orders of their own.
const event = z
  .object({
    id: z.string().regex(/^[a-z_]{1,32}:thermostat_[a-z]{1,16}:\d{13}$/),
    at: iso,
    deviceId: id,
    commandId: commandKey.nullable(),
    kind: z.enum(['manual', 'vacation']),
    type: z.enum(['restored', 'restore_uncertain', 'restore_unverified', 'program_took_over', 'overridden']),
    targetC: degrees.nullable(),
    programC: degrees.nullable(),
  })
  .strict();
const result = z
  .object({
    commandId: commandKey,
    at: iso,
    status: z.enum(['stored', 'pending', 'confirmed', 'rejected', 'overridden', 'uncertain']),
    reason,
  })
  .strict();
export const heatingSync = z
  .object({
    schemaVersion: z.literal(1),
    gatewayId: z.literal('loki'),
    sentAt: iso,
    revision,
    plan: plan.nullable(),
    active: z.boolean(),
    eveningExtension: z.literal(false),
    writeEnabled: z.boolean(),
    devices: z.array(device).length(9),
    results: z.array(result).max(2048),
    events: z.array(event).max(64).optional(),
  })
  .strict()
  .refine(
    (s) =>
      new Set(s.devices.map((d) => d.deviceId)).size === 9 &&
      new Set(s.results.map((r) => r.commandId)).size === s.results.length &&
      new Set((s.events ?? []).map((e) => e.id)).size === (s.events ?? []).length,
  );
export const heatingAction = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('setTarget'),
      deviceId: id,
      targetC: z.number().min(heatingRules.minC).max(heatingRules.maxC).multipleOf(heatingRules.stepC),
      expectedTargetC: degrees,
      expectedNextAt: iso,
      expectedNextC: degrees,
      expectedRevision: revision,
      // Optional end of the change before the next switch point. Loki returns to the
      // programme value at this time. Without it the change lasts until the switch point.
      untilAt: iso.optional(),
    })
    .strict(),
  // Return a manual change to the programme value Loki observed before it.
  z
    .object({
      type: z.literal('restoreProgram'),
      deviceId: id,
      expectedTargetC: degrees,
      expectedNextAt: iso,
      expectedNextC: degrees,
      expectedRevision: revision,
    })
    .strict(),
  z.object({ type: z.literal('setVacation'), ...dates, expectedRevision: revision }).strict(),
  z.object({ type: z.literal('cancelVacation'), expectedRevision: revision }).strict(),
]);
export type HeatingSync = z.infer<typeof heatingSync>;
export type HeatingAction = z.infer<typeof heatingAction>;
export type HeatingResult = z.infer<typeof result>;
export type HeatingEvent = z.infer<typeof event>;
export type HeatingRules = typeof heatingRules;
