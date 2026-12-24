import { readFileSync } from 'node:fs';

// P0 is the Compose default. Full reconciliation remains possible during a later
// R2 write freeze, which is deliberately distinct from first-time observation.
export const p0 = () => process.env.HEATING_CONTROL_P0 !== 'false';

// Operator decision, independent of any deployment: the root-owned file
// /etc/family/heating-mode on Sleipnir, mounted read-only into the container
// (deploy/sleipnir/family-heating). Writing needs the content "released" in addition to the
// Compose flags. `family-heating lock` rewrites it and stops new commands within seconds,
// before any container is recreated. Missing, unreadable or any other content means locked.
let cached = { at: 0, path: '', released: false };
export function releasedByOperator(now = Date.now()) {
  const path = process.env.HEATING_RELEASE_FILE ?? '';
  if (!path.startsWith('/')) return false;
  if (cached.path === path && now - cached.at < 2000 && now >= cached.at) return cached.released;
  let released = false;
  try {
    released = readFileSync(path, 'utf8').trim() === 'released';
  } catch {
    released = false;
  }
  cached = { at: now, path, released };
  return released;
}
export const writing = () =>
  !p0() &&
  process.env.HEATING_CONTROL_WRITE === 'true' &&
  process.env.HEATING_CONTROL_RELEASE === 'approved' &&
  releasedByOperator();
export const validMode = () =>
  ['true', 'false'].includes(process.env.HEATING_CONTROL_P0 ?? 'true') &&
  (!p0() || process.env.HEATING_CONTROL_WRITE === 'false');

// Validate the complete deployment mode before listening or scheduling jobs.
// A stopped or read-only gateway must never become writable just by leaving P0.
export function validateHeatingMode(env: NodeJS.ProcessEnv) {
  const { HEATING_CONTROL_ENABLED: enabled, HEATING_CONTROL_P0: observe,
    HEATING_CONTROL_WRITE: write, HEATING_CONTROL_RELEASE: release,
    FAMILY_TELEMETRY_TOKEN: first, FAMILY_HEATING_CONTROL_TOKEN: second } = env;
  const token = (x?: string) => !!x && /^[-_a-zA-Z0-9]{43}$/.test(x);
  if (env.HEATING_SOURCE === 'loki' && !token(first)) throw Error('Invalid v1 configuration');
  if (![enabled, observe, write].every(v => v === 'true' || v === 'false'))
    throw Error('Explicit heating flags required');
  if (enabled === 'true' && (env.HEATING_SOURCE !== 'loki' || !token(second) || first === second))
    throw Error('Independent v2 token required');
  if (enabled === 'false' && (observe !== 'true' || write !== 'false'))
    throw Error('Disabled control requires P0');
  if (write === 'true') {
    if (observe !== 'false' || release !== 'approved')
      throw Error('Heating write release missing or inconsistent');
    if (!(env.HEATING_RELEASE_FILE ?? '').startsWith('/'))
      throw Error('HEATING_RELEASE_FILE required for an approved release');
  } else if (release && release !== 'disabled') {
    throw Error('Remove stale heating release');
  }
}
