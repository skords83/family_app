'use strict';
// Loki gateway logic. Every payload is checked against the shared contract schema.
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { heatingSync, heatingAction } = require('@family/shared');
const { createGateway, readConfig, berlinAt, THERMOSTATS, IDS } = require('../core.js');

const AIN = Object.fromEntries(Object.entries(THERMOSTATS).map(([a, id]) => [id, a]));
const token = 'A'.repeat(43);
const base = {
  FAMILY_2B_ENABLED: 'true',
  FAMILY_2B_MODE: 'full',
  FAMILY_2B_WRITE: 'true',
  FAMILY_2B_ACTUATOR: 'simulated',
  FAMILY_2B_DEVICES: IDS.join(','),
  FAMILY_HEATING_CONTROL_TOKEN: token,
};
// Monday 2027-01-11, 07:50 Berlin (06:50 UTC).
const MONDAY = Date.parse('2027-01-11T06:50:00.000Z');
function fritz(targetC, nextAt, nextC, more = {}) {
  return {
    present: '1',
    hkr: {
      tsoll: String(targetC * 2),
      tist: '40',
      errorcode: '0',
      windowopenactiv: '0',
      boostactive: '0',
      holidayactive: '0',
      summeractive: '0',
      nextchange: { endperiod: String(Math.floor(nextAt / 1000)), tchange: String(nextC * 2) },
      ...more,
    },
  };
}
function setup(env = {}, start = MONDAY) {
  const clock = { t: start };
  const gw = createGateway({ env: (k) => ({ ...base, ...env })[k], now: () => clock.t, bootAt: start - 1000 });
  gw.load(null);
  return { gw, clock };
}
function observeAll(gw, targetC, nextAt, nextC) {
  const out = [];
  for (const id of IDS) out.push(...gw.observe(AIN[id], fritz(targetC, nextAt, nextC)).actuations);
  return out;
}
function body(gw) {
  const s = gw.payload(Date.now() > 0 ? undefined : 0);
  return s;
}
function sync(gw, clock) {
  const p = gw.payload(clock.t);
  const parsed = heatingSync.safeParse(p);
  assert.ok(parsed.success, JSON.stringify(parsed.error?.issues ?? null));
  return p;
}
function offer(gw, clock, action, extra = {}, valid = true) {
  assert.equal(heatingAction.safeParse(action).success, valid, 'action vs. shared schema');
  const c = {
    ...action,
    commandId: randomUUID(),
    issuedAt: new Date(clock.t - 1000).toISOString(),
    expiresAt: new Date(clock.t + 119000).toISOString(),
    ...extra,
  };
  return { c, out: gw.response(200, JSON.stringify({ schemaVersion: 1, gatewayId: 'loki', command: c })) };
}
const result = (gw, id) => gw.state().journal.find((r) => r.commandId === id);
const device = (p, id) => p.devices.find((d) => d.deviceId === id);

test('configuration is off by default and refuses contradictions', () => {
  const off = readConfig(() => undefined);
  assert.equal(off.enabled, false);
  assert.equal(off.mode, 'p0');
  assert.equal(off.write, false);
  assert.equal(off.actuator, 'simulated');
  assert.deepEqual(off.errors, []);
  const get = (o) => (k) => o[k];
  assert.ok(readConfig(get({ FAMILY_2B_WRITE: 'true' })).errors.length, 'write without full mode');
  assert.ok(readConfig(get({ FAMILY_2B_ENABLED: 'true' })).errors.includes('FAMILY_HEATING_CONTROL_TOKEN'));
  assert.ok(readConfig(get({ FAMILY_2B_MODE: 'write' })).errors.includes('FAMILY_2B_MODE'));
  assert.ok(readConfig(get({ FAMILY_2B_ACTUATOR: 'real' })).errors.includes('FAMILY_2B_ACTUATOR'));
  assert.ok(readConfig(get({ FAMILY_2B_DEVICES: 'thermostat_bad' })).errors.includes('FAMILY_2B_DEVICES'));
  assert.ok(readConfig(get({ FAMILY_2B_URL: 'https://example.org/x' })).errors.includes('FAMILY_2B_URL'));
  assert.ok(
    readConfig(get({ FAMILY_HEATING_CONTROL_TOKEN: token, FAMILY_TELEMETRY_TOKEN: token })).errors.length,
    'v2 token must differ from v1',
  );
  const { gw } = setup({ FAMILY_2B_MODE: 'bogus' });
  assert.equal(gw.syncDue(), false, 'no request with an invalid configuration');
  assert.equal(gw.status().fill, 'red');
});

test('P0 sends a pure observation and never actuates', () => {
  const { gw, clock } = setup({ FAMILY_2B_MODE: 'p0', FAMILY_2B_WRITE: 'false' });
  const next = clock.t + 3600000;
  assert.deepEqual(observeAll(gw, 21.5, next, 17), []);
  const p = sync(gw, clock);
  assert.equal(p.revision, 0);
  assert.equal(p.writeEnabled, false);
  assert.deepEqual(p.results, []);
  assert.ok(p.devices.every((d) => d.last === null && d.ownedUntil === null && d.lastAt === null && d.lastKind === null));
  assert.equal(device(p, 'thermostat_kueche').targetC, 21.5);
  const { out } = offer(gw, clock, {
    type: 'setTarget',
    deviceId: 'thermostat_kueche',
    targetC: 22,
    expectedTargetC: 21.5,
    expectedNextAt: new Date(next).toISOString().replace(/\.\d{3}Z$/, '.000Z'),
    expectedNextC: 17,
    expectedRevision: 0,
  });
  assert.deepEqual(out.actuations, []);
  assert.deepEqual(gw.state().journal, [], 'P0 journals nothing');
});

test('set point change: one actuation, read-back confirmation, no repetition', () => {
  const { gw, clock } = setup();
  const next = Math.floor((clock.t + 3 * 3600000) / 1000) * 1000;
  observeAll(gw, 20, next, 17);
  const nextIso = new Date(next).toISOString();
  const action = {
    type: 'setTarget',
    deviceId: 'thermostat_samu',
    targetC: 22.5,
    expectedTargetC: 20,
    expectedNextAt: nextIso,
    expectedNextC: 17,
    expectedRevision: 0,
  };
  const { c, out } = offer(gw, clock, action);
  assert.equal(out.actuations.length, 1);
  assert.deepEqual(out.actuations[0], { simulated: true, deviceId: 'thermostat_samu', targetC: 22.5, kind: 'manual' });
  assert.equal(result(gw, c.commandId).status, 'pending');
  assert.equal(device(sync(gw, clock), 'thermostat_samu').last, 'pending');
  // Offered again before the app saw the pending result: never a second actuation.
  const again = gw.response(200, JSON.stringify({ schemaVersion: 1, gatewayId: 'loki', command: c }));
  assert.deepEqual(again.actuations, []);
  // The simulator answers like the device: the next read-back shows the new value.
  clock.t += 30000;
  gw.observe(AIN.thermostat_samu, fritz(20, next, 17));
  const p = sync(gw, clock);
  assert.equal(result(gw, c.commandId).status, 'confirmed');
  assert.ok(Date.parse(result(gw, c.commandId).at) > Date.parse(c.issuedAt));
  assert.equal(device(p, 'thermostat_samu').targetC, 22.5);
  assert.equal(device(p, 'thermostat_samu').lastKind, 'manual');
  assert.equal(device(p, 'thermostat_samu').ownedUntil, null, 'lasts until the switch point, FRITZ! ends it');
});

test('FRITZ! actuator messages carry the AIN; nothing without a local device release', () => {
  const { gw, clock } = setup({ FAMILY_2B_ACTUATOR: 'fritz', FAMILY_2B_DEVICES: 'thermostat_buero' });
  const next = Math.floor((clock.t + 3 * 3600000) / 1000) * 1000;
  observeAll(gw, 20, next, 17);
  const nextAt = new Date(next).toISOString();
  const act = (deviceId) => ({ type: 'setTarget', deviceId, targetC: 21, expectedTargetC: 20, expectedNextAt: nextAt, expectedNextC: 17, expectedRevision: 0 });
  const a = offer(gw, clock, act('thermostat_kueche'));
  assert.deepEqual(a.out.actuations, []);
  assert.deepEqual([result(gw, a.c.commandId).status, result(gw, a.c.commandId).reason], ['rejected', 'unverified']);
  const b = offer(gw, clock, act('thermostat_buero'));
  assert.deepEqual(b.out.actuations, [{ simulated: false, deviceId: 'thermostat_buero', ain: '099950291273', targetC: 21, kind: 'manual' }]);
  // Real device read-back: still the old value after the timeout means "uncertain".
  clock.t += 30000;
  gw.observe(AIN.thermostat_buero, fritz(20, next, 17));
  assert.equal(result(gw, b.c.commandId).status, 'pending');
  clock.t += 125000;
  gw.observe(AIN.thermostat_buero, fritz(20, next, 17));
  assert.equal(result(gw, b.c.commandId).status, 'uncertain');
  sync(gw, clock);
});

test('read-back of a third value reports "overridden"', () => {
  const { gw, clock } = setup({ FAMILY_2B_ACTUATOR: 'fritz' });
  const next = Math.floor((clock.t + 3 * 3600000) / 1000) * 1000;
  observeAll(gw, 20, next, 17);
  const { c } = offer(gw, clock, { type: 'setTarget', deviceId: 'thermostat_silja', targetC: 22, expectedTargetC: 20, expectedNextAt: new Date(next).toISOString(), expectedNextC: 17, expectedRevision: 0 });
  clock.t += 160000;
  gw.observe(AIN.thermostat_silja, fritz(19, next, 17));
  assert.equal(result(gw, c.commandId).status, 'overridden');
});

test('rejections: before start, expired, write off, conflicts, blocked device', () => {
  const { gw, clock } = setup();
  const next = Math.floor((clock.t + 3 * 3600000) / 1000) * 1000;
  observeAll(gw, 20, next, 17);
  const nextAt = new Date(next).toISOString();
  const act = { type: 'setTarget', deviceId: 'thermostat_kueche', targetC: 21, expectedTargetC: 20, expectedNextAt: nextAt, expectedNextC: 17, expectedRevision: 0 };
  const reason = (r) => [result(gw, r.c.commandId).status, result(gw, r.c.commandId).reason];
  assert.deepEqual(reason(offer(gw, clock, act, { issuedAt: new Date(clock.t - 5000).toISOString() })), ['rejected', 'expired_or_clock']);
  assert.deepEqual(reason(offer(gw, clock, act, { expiresAt: new Date(clock.t).toISOString() })), ['rejected', 'expired_or_clock']);
  assert.deepEqual(reason(offer(gw, clock, { ...act, expectedTargetC: 19 })), ['rejected', 'state_conflict']);
  assert.deepEqual(reason(offer(gw, clock, { ...act, expectedRevision: 3 })), ['rejected', 'revision_conflict']);
  assert.deepEqual(reason(offer(gw, clock, { ...act, untilAt: new Date(clock.t + 60000).toISOString() })), ['rejected', 'invalid']);
  assert.deepEqual(reason(offer(gw, clock, { ...act, deviceId: 'thermostat_smilla', targetC: 30 }, {}, false)), ['rejected', 'invalid']);
  gw.observe(AIN.thermostat_essecke, fritz(20, next, 17, { windowopenactiv: '1' }));
  assert.deepEqual(reason(offer(gw, clock, { ...act, deviceId: 'thermostat_essecke' })), ['rejected', 'protected_or_unknown']);
  gw.observe(AIN.thermostat_buero, { present: '0' });
  assert.deepEqual(reason(offer(gw, clock, { ...act, deviceId: 'thermostat_buero' })), ['rejected', 'offline']);
  clock.t += 95000;
  assert.deepEqual(reason(offer(gw, clock, { ...act, deviceId: 'thermostat_sophine' })), ['rejected', 'stale']);
  const halted = setup();
  observeAll(halted.gw, 20, next, 17);
  halted.gw.halt();
  const h = offer(halted.gw, halted.clock, act);
  assert.deepEqual(h.out.actuations, []);
  assert.equal(result(halted.gw, h.c.commandId).reason, 'disabled');
  assert.equal(halted.gw.payload(halted.clock.t).writeEnabled, false, 'emergency stop withdraws the write flag');
  sync(gw, clock);
});

test('restart: state survives, pending turns uncertain, old commands are refused', () => {
  const { gw, clock } = setup();
  const next = Math.floor((clock.t + 3 * 3600000) / 1000) * 1000;
  observeAll(gw, 20, next, 17);
  const act = { type: 'setTarget', deviceId: 'thermostat_kueche', targetC: 21, expectedTargetC: 20, expectedNextAt: new Date(next).toISOString(), expectedNextC: 17, expectedRevision: 0 };
  const { c } = offer(gw, clock, act);
  gw.response(200, JSON.stringify({ schemaVersion: 1, gatewayId: 'loki', command: null }));
  const saved = JSON.parse(gw.serialize());
  clock.t += 20000;
  const env = (k) => base[k];
  const again = createGateway({ env, now: () => clock.t, bootAt: clock.t });
  assert.ok(again.load(saved));
  assert.equal(again.state().journal.find((r) => r.commandId === c.commandId).status, 'uncertain');
  observeAll(again, 20, next, 17);
  // The same command offered after the restart is known: no second write.
  assert.deepEqual(again.response(200, JSON.stringify({ schemaVersion: 1, gatewayId: 'loki', command: c })).actuations, []);
  // A command issued before this process started is refused, even if unknown.
  const fresh = { ...act, commandId: randomUUID(), issuedAt: new Date(clock.t - 1000).toISOString(), expiresAt: new Date(clock.t + 100000).toISOString() };
  assert.deepEqual(again.response(200, JSON.stringify({ schemaVersion: 1, gatewayId: 'loki', command: fresh })).actuations, []);
  assert.equal(again.state().journal.find((r) => r.commandId === fresh.commandId).reason, 'expired_or_clock');
  // A damaged state file stops all requests: revision 0 must never replace a known history.
  const broken = createGateway({ env, now: () => clock.t });
  assert.equal(broken.load({ version: 1, revision: -1 }), false);
  assert.equal(broken.syncDue(), false);
  assert.equal(broken.status().fill, 'red');
});

test('timed change returns to the observed programme value; explicit return works', () => {
  const { gw, clock } = setup();
  const next = Math.floor((clock.t + 5 * 3600000) / 1000) * 1000;
  observeAll(gw, 19, next, 17);
  const nextAt = new Date(next).toISOString();
  const until = new Date(clock.t + 3600000).toISOString();
  const { c } = offer(gw, clock, { type: 'setTarget', deviceId: 'thermostat_essecke', targetC: 22, expectedTargetC: 19, expectedNextAt: nextAt, expectedNextC: 17, expectedRevision: 0, untilAt: until });
  clock.t += 30000;
  gw.observe(AIN.thermostat_essecke, fritz(19, next, 17));
  assert.equal(result(gw, c.commandId).status, 'confirmed');
  assert.equal(device(sync(gw, clock), 'thermostat_essecke').ownedUntil, until);
  // Keep the observations fresh until the end time.
  let restore = [];
  while (clock.t < Date.parse(until)) {
    clock.t += 30000;
    restore.push(...gw.observe(AIN.thermostat_essecke, fritz(19, next, 17)).actuations);
  }
  assert.deepEqual(restore, [{ simulated: true, deviceId: 'thermostat_essecke', targetC: 19, kind: 'restore' }]);
  clock.t += 30000;
  gw.observe(AIN.thermostat_essecke, fritz(19, next, 17));
  const p = sync(gw, clock);
  assert.equal(device(p, 'thermostat_essecke').targetC, 19);
  assert.equal(device(p, 'thermostat_essecke').lastKind, 'restore');
  assert.equal(device(p, 'thermostat_essecke').last, 'confirmed');
  assert.equal(device(p, 'thermostat_essecke').ownedUntil, null);

  // Explicit return to the programme (other devices were not observed meanwhile).
  observeAll(gw, 19, next, 17);
  const m = offer(gw, clock, { type: 'setTarget', deviceId: 'thermostat_smilla', targetC: 23, expectedTargetC: 19, expectedNextAt: nextAt, expectedNextC: 17, expectedRevision: 0 });
  clock.t += 30000;
  gw.observe(AIN.thermostat_smilla, fritz(19, next, 17));
  assert.equal(result(gw, m.c.commandId).status, 'confirmed');
  const r = offer(gw, clock, { type: 'restoreProgram', deviceId: 'thermostat_smilla', expectedTargetC: 23, expectedNextAt: nextAt, expectedNextC: 17, expectedRevision: 0 });
  assert.deepEqual(r.out.actuations, [{ simulated: true, deviceId: 'thermostat_smilla', targetC: 19, kind: 'restore' }]);
  clock.t += 30000;
  gw.observe(AIN.thermostat_smilla, fritz(19, next, 17));
  assert.equal(result(gw, r.c.commandId).status, 'confirmed');
  // Without a hold the gateway knows nothing to return to.
  const x = offer(gw, clock, { type: 'restoreProgram', deviceId: 'thermostat_sophine', expectedTargetC: 19, expectedNextAt: nextAt, expectedNextC: 17, expectedRevision: 0 });
  assert.equal(result(gw, x.c.commandId).reason, 'restore_unverified');
  sync(gw, clock);
});

test('vacation: plan, morning take-over after an observed drop, return at the group end', () => {
  const { gw, clock } = setup();
  // Programme: comfort 21.5 until 08:00, then 17 until 16:00 Berlin.
  const drop = berlinAt('2027-01-11', '08:00');
  const evening = berlinAt('2027-01-11', '16:00');
  observeAll(gw, 21.5, drop, 17);
  const plan = offer(gw, clock, { type: 'setVacation', startDate: '2027-01-11', endDate: '2027-01-15', expectedRevision: 0 });
  assert.equal(result(gw, plan.c.commandId).status, 'stored');
  let p = sync(gw, clock);
  assert.equal(p.revision, 1);
  assert.deepEqual(p.plan, { startDate: '2027-01-11', endDate: '2027-01-15' });
  assert.equal(p.active, true);
  // Every 30 s until 08:00:30, then the programme drops to 17 °C.
  const acts = [];
  while (clock.t < drop + 30000) {
    clock.t += 30000;
    const after = clock.t > drop;
    acts.push(...observeAll(gw, after ? 17 : 21.5, after ? evening : drop, after ? 21.5 : 17));
  }
  const ids = acts.map((a) => a.deviceId).sort();
  assert.deepEqual(ids, IDS.filter((id) => id !== 'thermostat_schlafzimmer').sort(), 'all but the bedroom');
  assert.ok(acts.every((a) => a.targetC === 21.5 && a.kind === 'vacation'));
  clock.t += 30000;
  observeAll(gw, 17, evening, 21.5);
  p = sync(gw, clock);
  assert.equal(device(p, 'thermostat_kueche').ownedUntil, new Date(berlinAt('2027-01-11', '13:00')).toISOString());
  assert.equal(device(p, 'thermostat_samu').ownedUntil, new Date(berlinAt('2027-01-11', '13:30')).toISOString());
  assert.equal(device(p, 'thermostat_buero').ownedUntil, new Date(berlinAt('2027-01-11', '15:00')).toISOString());
  assert.equal(device(p, 'thermostat_kueche').targetC, 21.5);
  assert.equal(device(p, 'thermostat_schlafzimmer').targetC, 17);
  // Return to 17 °C exactly at 13:00 for the living area.
  const back = [];
  while (clock.t < berlinAt('2027-01-11', '13:00') + 30000) {
    clock.t += 30000;
    back.push(...observeAll(gw, 17, evening, 21.5));
  }
  assert.deepEqual(back.map((a) => [a.deviceId, a.targetC, a.kind]).sort(), [
    ['thermostat_buecherecke', 17, 'restore'],
    ['thermostat_essecke', 17, 'restore'],
    ['thermostat_kueche', 17, 'restore'],
  ]);
  p = sync(gw, clock);
  assert.equal(device(p, 'thermostat_kueche').lastKind, 'restore');
  // Cancelling the plan returns the remaining holds at once.
  const cancel = offer(gw, clock, { type: 'cancelVacation', expectedRevision: 1 });
  assert.deepEqual([result(gw, cancel.c.commandId).status, result(gw, cancel.c.commandId).reason], ['stored', null]);
  clock.t += 30000;
  const rest = observeAll(gw, 17, evening, 21.5);
  assert.deepEqual(rest.map((a) => a.deviceId).sort(), ['thermostat_buero', 'thermostat_samu', 'thermostat_silja', 'thermostat_smilla', 'thermostat_sophine']);
  p = sync(gw, clock);
  assert.equal(p.revision, 2);
  assert.equal(p.plan, null);
});

test('vacation: no catch-up, no proof, manual priority, weekends', () => {
  const late = setup({}, berlinAt('2027-01-12', '08:20'));
  const evening = berlinAt('2027-01-12', '16:00');
  observeAll(late.gw, 17, evening, 21.5);
  offer(late.gw, late.clock, { type: 'setVacation', startDate: '2027-01-12', endDate: '2027-01-12', expectedRevision: 0 });
  late.clock.t += 30000;
  assert.deepEqual(observeAll(late.gw, 17, evening, 21.5), []);
  assert.equal(device(sync(late.gw, late.clock), 'thermostat_kueche').vacationBlocked, 'window_missed');

  const noProof = setup({}, berlinAt('2027-01-12', '08:05'));
  observeAll(noProof.gw, 17, evening, 21.5);
  offer(noProof.gw, noProof.clock, { type: 'setVacation', startDate: '2027-01-12', endDate: '2027-01-12', expectedRevision: 0 });
  noProof.clock.t += 30000;
  assert.deepEqual(observeAll(noProof.gw, 17, evening, 21.5), []);
  assert.equal(device(sync(noProof.gw, noProof.clock), 'thermostat_kueche').vacationBlocked, 'no_transition_proof');

  const saturday = setup({}, berlinAt('2027-01-16', '07:58'));
  const drop = berlinAt('2027-01-16', '08:00');
  observeAll(saturday.gw, 21.5, drop, 17);
  offer(saturday.gw, saturday.clock, { type: 'setVacation', startDate: '2027-01-16', endDate: '2027-01-17', expectedRevision: 0 });
  const acts = [];
  while (saturday.clock.t < drop + 60000) {
    saturday.clock.t += 30000;
    acts.push(...observeAll(saturday.gw, 17, berlinAt('2027-01-16', '16:00'), 21.5));
  }
  assert.deepEqual(acts, [], 'weekends follow the programme');
});

const until = (ms) => new Date(Math.floor(ms / 60000) * 60000).toISOString();
const nextIso = (ms) => new Date(ms).toISOString();
function hold(gw, clock, { env = {}, targetC = 21.5, minutes = 60 } = {}) {
  const next = Math.floor((clock.t + 3 * 3600000) / 1000) * 1000;
  observeAll(gw, 21, next, 17);
  const { c, out } = offer(gw, clock, {
    type: 'setTarget',
    deviceId: 'thermostat_buero',
    targetC,
    expectedTargetC: 21,
    expectedNextAt: nextIso(next),
    expectedNextC: 17,
    expectedRevision: 0,
    untilAt: until(clock.t + minutes * 60000),
  });
  return { c, out, next };
}

test('real actuator: only a read-back started after the write confirms it', () => {
  const { gw, clock } = setup({ FAMILY_2B_ACTUATOR: 'fritz' });
  assert.equal(device(sync(gw, clock), 'thermostat_buero').blocked, 'no_data', 'not read yet: no fault');
  const { c, out, next } = hold(gw, clock);
  assert.equal(out.actuations.length, 1);
  assert.equal(out.actuations[0].simulated, false);
  const writeAt = clock.t;
  clock.t += 2000;
  // A regular status poll arriving after the write, possibly started before it: never a proof.
  gw.observe(AIN.thermostat_buero, fritz(21.5, next, 17));
  assert.equal(result(gw, c.commandId).status, 'pending');
  // A read-back whose query started before the write: no proof either.
  gw.observe(AIN.thermostat_buero, fritz(21.5, next, 17), writeAt - 1);
  assert.equal(result(gw, c.commandId).status, 'pending');
  // The write node's own read-back, started after the write.
  clock.t += 500;
  gw.observe(AIN.thermostat_buero, fritz(21.5, next, 17), writeAt + 600);
  assert.equal(result(gw, c.commandId).status, 'confirmed');
  // A late answer of a poll started before the write still shows 21 °C: not yet a foreign change.
  clock.t += 1000;
  gw.observe(AIN.thermostat_buero, fritz(21, next, 17));
  assert.ok(gw.state().devices.thermostat_buero.hold, 'one disagreeing reading is not enough');
  clock.t += 60000;
  gw.observe(AIN.thermostat_buero, fritz(21.5, next, 17));
  assert.equal(gw.state().devices.thermostat_buero.hold.mismatchAt, undefined, 'agrees again');
  assert.deepEqual(gw.state().events, []);
});

test('real actuator without a fitting read-back ends uncertain, never confirmed by status polls', () => {
  const { gw, clock } = setup({ FAMILY_2B_ACTUATOR: 'fritz' });
  const { c, next } = hold(gw, clock);
  for (let i = 0; i < 4; i++) {
    clock.t += 40000;
    gw.observe(AIN.thermostat_buero, fritz(21.5, next, 17));
  }
  assert.equal(result(gw, c.commandId).status, 'uncertain');
  assert.equal(gw.state().devices.thermostat_buero.hold, null, 'never confirmed: nothing to restore');
});

test('system events: automatic return, foreign change, programme switch, unverifiable return', () => {
  // Automatic return at the end time, confirmed by read-back: one event for the original order.
  let { gw, clock } = setup({ FAMILY_2B_ACTUATOR: 'fritz' });
  let { c, next } = hold(gw, clock, { minutes: 20 });
  clock.t += 1000;
  gw.observe(AIN.thermostat_buero, fritz(21.5, next, 17), clock.t - 500);
  assert.equal(result(gw, c.commandId).status, 'confirmed');
  clock.t += 20 * 60000;
  const restore = gw.observe(AIN.thermostat_buero, fritz(21.5, next, 17)).actuations;
  assert.deepEqual(restore.map((a) => [a.kind, a.targetC]), [['restore', 21]]);
  clock.t += 1000;
  gw.observe(AIN.thermostat_buero, fritz(21, next, 17), clock.t - 500);
  const p = sync(gw, clock);
  assert.deepEqual(
    p.events.map((e) => [e.type, e.commandId, e.deviceId, e.kind, e.targetC, e.programC]),
    [['restored', c.commandId, 'thermostat_buero', 'manual', 21.5, 21]],
  );
  assert.equal(p.results.length, 1, 'no new order for the return');
  assert.equal(result(gw, c.commandId).status, 'confirmed', 'the order itself stays confirmed');
  // The return read back with a different value: restore_uncertain.
  ({ gw, clock } = setup({ FAMILY_2B_ACTUATOR: 'fritz' }));
  ({ c, next } = hold(gw, clock, { minutes: 20 }));
  clock.t += 1000;
  gw.observe(AIN.thermostat_buero, fritz(21.5, next, 17), clock.t - 500);
  clock.t += 20 * 60000;
  gw.observe(AIN.thermostat_buero, fritz(21.5, next, 17));
  gw.tick();
  clock.t += 160000;
  gw.observe(AIN.thermostat_buero, fritz(21.5, next, 17));
  gw.tick();
  assert.deepEqual(sync(gw, clock).events.map((e) => [e.type, e.commandId]), [['restore_uncertain', c.commandId]]);
  // Someone turns the thermostat: two readings disagree, the hold ends as overridden.
  ({ gw, clock } = setup({ FAMILY_2B_ACTUATOR: 'fritz' }));
  ({ c, next } = hold(gw, clock));
  clock.t += 1000;
  gw.observe(AIN.thermostat_buero, fritz(21.5, next, 17), clock.t - 500);
  clock.t += 60000;
  gw.observe(AIN.thermostat_buero, fritz(19, next, 17));
  clock.t += 60000;
  gw.observe(AIN.thermostat_buero, fritz(19, next, 17));
  let s = sync(gw, clock);
  assert.deepEqual(s.events.map((e) => [e.type, e.commandId, e.targetC]), [['overridden', c.commandId, 21.5]]);
  assert.equal(device(s, 'thermostat_buero').last, 'overridden');
  // The programme moves on before the end time: the hold is dropped as program_took_over.
  ({ gw, clock } = setup({ FAMILY_2B_ACTUATOR: 'fritz' }));
  ({ c, next } = hold(gw, clock));
  clock.t += 1000;
  gw.observe(AIN.thermostat_buero, fritz(21.5, next, 17), clock.t - 500);
  clock.t += 60000;
  gw.observe(AIN.thermostat_buero, fritz(17, next + 86400000, 21));
  s = sync(gw, clock);
  assert.deepEqual(s.events.map((e) => [e.type, e.commandId]), [['program_took_over', c.commandId]]);
  // Due, but the reading no longer matches the hold: not restored, reported.
  ({ gw, clock } = setup({ FAMILY_2B_ACTUATOR: 'fritz' }));
  ({ c, next } = hold(gw, clock, { minutes: 20 }));
  clock.t += 1000;
  gw.observe(AIN.thermostat_buero, fritz(21.5, next, 17), clock.t - 500);
  clock.t += 20 * 60000;
  gw.observe(AIN.thermostat_buero, fritz(22, next, 17));
  assert.deepEqual(gw.tick().actuations, []);
  s = sync(gw, clock);
  assert.deepEqual(s.events.map((e) => e.type), ['restore_unverified']);
  // Events are part of the persisted state, kept 26 h, and never sent in P0.
  const saved = JSON.parse(gw.serialize());
  assert.equal(saved.events.length, 1);
  clock.t += 27 * 3600000;
  gw.tick();
  assert.deepEqual(gw.state().events, []);
  const old = setup({ FAMILY_2B_MODE: 'p0', FAMILY_2B_WRITE: 'false' });
  assert.equal(sync(old.gw, old.clock).events, undefined);
  const legacy = createGateway({ env: (k) => base[k], now: () => MONDAY });
  const { events, ...before } = saved;
  assert.ok(legacy.load(before), 'state files from before system events still load');
  assert.deepEqual(legacy.state().events, []);
});

test('limits come from the shared rules file, also inside the generated Node-RED code', () => {
  const rules = require('../../../shared/constants/heatingRules.json');
  const { RULES } = require('../core.js');
  assert.deepEqual(RULES, rules);
  const { heatingRules } = require('@family/shared');
  assert.deepEqual({ ...heatingRules, durationsH: [...heatingRules.durationsH] }, rules);
  const flow = require('../flow.cjs');
  const init = flow.nodes().tab.find((n) => n.name === 'Gateway 2B').initialize;
  assert.ok(init.includes('const HEATING_RULES = Object.freeze(' + JSON.stringify(rules) + ');'));
  // The embedded copy is what the gateway uses when it runs inside Node-RED.
  const { gw, clock } = setup();
  const next = Math.floor((clock.t + 3 * 3600000) / 1000) * 1000;
  observeAll(gw, 21, next, 17);
  const ask = (targetC) =>
    offer(gw, clock, { type: 'setTarget', deviceId: 'thermostat_samu', targetC, expectedTargetC: 21, expectedNextAt: nextIso(next), expectedNextC: 17, expectedRevision: 0 }, {}, targetC >= rules.minC && targetC <= rules.maxC).c;
  assert.equal(result(gw, ask(rules.maxC + 0.5).commandId).reason, 'invalid');
});

// 26.12. 15:09: while the backend restarts, Traefik drops its sync router and the request lands
// on the login-protected frontend router, whose forward-auth answers 401. One such answer must not
// stop the sync for five minutes; only a rejection that persists earns the long pause.
test('sync: a single 4xx during a backend restart is retried quickly, a persistent one pauses', () => {
  const { gw, clock } = setup();
  observeAll(gw, 21, null, null);
  const due = () => gw.syncDue(clock.t);
  const fail = (code) => {
    assert.ok(gw.tick().sync, 'sync expected at ' + new Date(clock.t).toISOString());
    gw.response(code, '{"error":"Authentifizierung erforderlich"}');
  };
  const waitUntilDue = () => {
    const start = clock.t;
    while (!due()) clock.t += 1000;
    return (clock.t - start) / 1000;
  };
  fail(401);
  assert.ok(waitUntilDue() <= 15, 'first 401 retried within 15 s');
  fail(401);
  assert.ok(waitUntilDue() <= 30, 'second 401 retried within 30 s');
  assert.ok(gw.tick().sync);
  gw.response(200, JSON.stringify({ schemaVersion: 1, gatewayId: 'loki', command: null }));
  assert.ok(waitUntilDue() <= 30, 'regular cadence after recovery');
  // A token that is really wrong: three quick attempts, then the long pause.
  fail(401);
  waitUntilDue();
  fail(401);
  waitUntilDue();
  fail(401);
  assert.ok(waitUntilDue() <= 60, 'third 401 still retried within 60 s');
  fail(401);
  assert.equal(waitUntilDue(), 300, 'fourth consecutive 401 pauses 300 s');
});
