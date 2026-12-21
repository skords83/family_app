// P0 is the Compose default. Full reconciliation remains possible during a later
// R2 write freeze, which is deliberately distinct from first-time observation.
export const p0 = () => process.env.HEATING_CONTROL_P0 !== 'false';
export const writing = () => !p0() && process.env.HEATING_CONTROL_WRITE === 'true';
export const validMode = () =>
  ['true', 'false'].includes(process.env.HEATING_CONTROL_P0 ?? 'true') &&
  (!p0() || process.env.HEATING_CONTROL_WRITE === 'false');
