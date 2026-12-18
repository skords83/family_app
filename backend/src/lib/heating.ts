import { pool } from '../db/pool';

// Each deployment hosts one family. Never derive either key from the HTTP request.
const scope = ['local', 'loki'];
const thermostats = [
  'buero',
  'kueche',
  'essecke',
  'buecherecke',
  'schlafzimmer',
  'samu',
  'smilla',
  'sophine',
  'silja',
];
const climates = ['buero', 'wohnzimmer', 'schlafzimmer'];
const ids = new Set([
  ...thermostats.map((x) => 'thermostat_' + x),
  ...climates.map((x) => 'timmerflotte_' + x),
  'buderus_km100',
]);
type Fields = Record<string, unknown>;
const object = (v: unknown): v is Fields => !!v && typeof v === 'object' && !Array.isArray(v);
const flag = (v: unknown) => typeof v === 'boolean';
const range = (min: number, max: number) => (v: unknown) => typeof v === 'number' && v >= min && v <= max;
const pct = range(0, 100),
  target = range(4, 28),
  actual = range(-50, 60);
const thermostat = {
  reachable: flag,
  batteryPct: pct,
  batteryLow: flag,
  actualC: actual,
  targetC: target,
  comfortC: target,
  setbackC: target,
  windowModeActive: flag,
  boostActive: flag,
  summerActive: flag,
  holidayActive: flag,
  adaptiveActive: flag,
  adaptiveRunning: flag,
  errorCode: (v: unknown) => Number.isInteger(v) && range(0, 65535)(v),
};
const climate = { reachable: flag, temperatureC: actual, humidityPct: pct, batteryPct: pct };
const boiler = { outdoorC: range(-60, 65), healthCode: (v: unknown) => v === 0 || v === 1 || v === 2 };
function time(v: unknown, now: number) {
  if (typeof v !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v) || v.startsWith('0000'))
    return false;
  const ms = Date.parse(v);
  return Number.isFinite(ms) && ms <= now + 60000 && new Date(ms).toISOString() === v;
}
type Batch = { sentAt: string; states: (Fields & { deviceId: string; observedAt: string })[] };
export function validBatch(b: unknown, now = Date.now()): b is Batch {
  if (
    !object(b) ||
    Object.keys(b).length !== 4 ||
    b.schemaVersion !== 1 ||
    b.gatewayId !== scope[1] ||
    !time(b.sentAt, now) ||
    !Array.isArray(b.states) ||
    b.states.length > ids.size
  )
    return false;
  const seen = new Set<string>();
  for (const state of b.states) {
    if (
      !object(state) ||
      typeof state.deviceId !== 'string' ||
      !ids.has(state.deviceId) ||
      seen.has(state.deviceId) ||
      !time(state.observedAt, now)
    )
      return false;
    seen.add(state.deviceId);
    const fields: Record<string, (v: unknown) => boolean> = state.deviceId.startsWith('thermostat_')
      ? thermostat
      : state.deviceId.startsWith('timmerflotte_')
        ? climate
        : boiler;
    if (Object.keys(state).length !== Object.keys(fields).length + 2) return false;
    for (const [key, check] of Object.entries(fields)) {
      if (!Object.prototype.hasOwnProperty.call(state, key) || (state[key] !== null && !check(state[key])))
        return false;
    }
  }
  return true;
}
export async function saveHeating(batch: Batch) {
  const db = await pool.connect();
  let discard = false;
  try {
    await db.query('BEGIN');
    await db.query(
      `INSERT INTO heating_gateways(family_id,gateway_id,sent_at) VALUES($1,$2,$3)
    ON CONFLICT(family_id,gateway_id) DO UPDATE SET sent_at=excluded.sent_at
    WHERE excluded.sent_at>heating_gateways.sent_at`,
      [...scope, batch.sentAt],
    );
    if (batch.states.length)
      await db.query(
        `INSERT INTO heating_devices(family_id,gateway_id,device_id,observed_at,state)
    SELECT $1,$2,item->>'deviceId',(item->>'observedAt')::timestamptz,item FROM jsonb_array_elements($3::jsonb) item
    ON CONFLICT(family_id,gateway_id,device_id) DO UPDATE SET observed_at=excluded.observed_at,state=excluded.state
    WHERE excluded.observed_at>heating_devices.observed_at`,
        [...scope, JSON.stringify(batch.states)],
      );
    await db.query('COMMIT');
  } catch (e) {
    try {
      await db.query('ROLLBACK');
    } catch {
      discard = true;
    }
    throw e;
  } finally {
    db.release(discard);
  }
}
export async function readHeating() {
  const { rows } = await pool.query(
    `SELECT g.sent_at, d.state FROM heating_gateways g
   LEFT JOIN heating_devices d USING(family_id,gateway_id)
   WHERE g.family_id=$1 AND g.gateway_id=$2`,
    scope,
  );
  return {
    source: 'loki',
    serverAt: new Date().toISOString(),
    sentAt: rows[0]?.sent_at ?? null,
    states: rows.map((r) => r.state).filter(Boolean),
  };
}
