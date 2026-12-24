'use strict';
// Generated Node-RED nodes, the install plan and the function node code as Node-RED runs it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { heatingSync } = require('@family/shared');
const flow = require('../flow.cjs');
const { plan, ours } = require('../install.cjs');
const { THERMOSTATS, IDS } = require('../core.js');
const AIN = Object.fromEntries(Object.entries(THERMOSTATS).map(([a, id]) => [id, a]));

// Minimal stand-in for the live flows: the Phase 2A tab as installed, a foreign tab.
function liveFlows() {
  return [
    { id: 'f6f2187d.f17ca8', type: 'tab', label: 'Flow 1' },
    { id: 'aaaa000000000001', type: 'inject', z: 'f6f2187d.f17ca8', name: 'fremd', repeat: '30', wires: [['aaaa000000000002']] },
    { id: 'aaaa000000000002', type: 'fritz-thermostat', z: 'f6f2187d.f17ca8', action: 'getDevice', connection: flow.FRITZ_API, wires: [[]] },
    { id: flow.FRITZ_API, type: 'fritz-api', name: 'Fritzbox', host: 'http://fritz.box', strictSSL: false },
    { id: flow.PHASE_2A_TAB, type: 'tab', label: 'Familien-App' },
    { id: 'fa18dec26a000002', type: 'link in', z: flow.PHASE_2A_TAB, links: [], wires: [[flow.PHASE_2A_GETDEVICE]] },
    { id: flow.PHASE_2A_GETDEVICE, type: 'function', z: flow.PHASE_2A_TAB, name: 'FRITZ! getDevice × 9', func: "return {kind:'fritz',payload:msg.payload,ain:msg.ain}", outputs: 1, wires: [['fa18dec26a000008']] },
    { id: 'fa18dec26a000008', type: 'function', z: flow.PHASE_2A_TAB, name: 'Heizwerte prüfen und puffern', func: 'return null', wires: [[]] },
  ];
}

test('generated nodes: unique ids, valid wiring, no actuator unless asked', () => {
  for (const actuator of [false, true]) {
    const { tab, link } = flow.nodes({ actuator });
    const all = [link, ...tab];
    const ids = new Set(all.map((n) => n.id));
    assert.equal(ids.size, all.length);
    for (const n of all) for (const out of n.wires ?? []) for (const w of out) assert.ok(ids.has(w), n.id + ' -> ' + w);
    assert.ok(all.every((n) => n.type === 'tab' || n.z === flow.TAB || n.id === flow.LINK_OUT));
    assert.equal(all.filter((n) => n.type === 'fritz-thermostat').length, actuator ? 1 : 0);
    if (actuator) assert.equal(all.find((n) => n.type === 'fritz-thermostat').action, 'setTempTarget');
    assert.ok(!JSON.stringify(all).match(/[-_A-Za-z0-9]{43}/), 'no token in the flow');
  }
});

test('install plan: adds, updates and removes only our nodes and one wire', () => {
  const live = liveFlows();
  const added = plan(live, { remove: false, actuator: false });
  const foreign = (l) => l.filter((n) => !ours(n) && n.id !== flow.PHASE_2A_GETDEVICE);
  assert.deepEqual(foreign(added), foreign(live));
  assert.deepEqual(added.find((n) => n.id === flow.PHASE_2A_GETDEVICE).wires, [['fa18dec26a000008', flow.LINK_OUT]]);
  // Re-running is idempotent; switching variants only changes our tab.
  assert.deepEqual(plan(added, { remove: false, actuator: false }), added);
  const withActuator = plan(added, { remove: false, actuator: true });
  assert.deepEqual(foreign(withActuator), foreign(live));
  const removed = plan(withActuator, { remove: true });
  const sort = (l) => [...l].sort((a, b) => a.id.localeCompare(b.id));
  assert.deepEqual(sort(removed), sort(live), 'removal restores the original flows exactly');
});

// Run the function node code the way Node-RED does: libs and API objects as arguments.
function runtime(env, dir) {
  const { tab } = flow.nodes({ actuator: true });
  const gwNode = tab.find((n) => n.name === 'Gateway 2B');
  const guardNode = tab.find((n) => n.type === 'function' && n !== gwNode);
  const patch = (code) => code.split(flow.STATE_DIR).join(dir);
  const store = new Map();
  const log = [];
  const node = { status: (s) => (node.last = s), error: (e) => log.push(['error', e]), warn: (e) => log.push(['warn', e]) };
  const context = { get: (k) => store.get(k), set: (k, v) => store.set(k, v) };
  const envApi = { get: (k) => env[k] };
  new Function('node', 'context', 'env', 'fs', patch(gwNode.initialize))(node, context, envApi, fs);
  const handle = new Function('msg', 'node', 'context', 'env', 'fs', patch(gwNode.func));
  const guard = new Function('msg', 'node', 'env', guardNode.func);
  return { send: (msg) => handle(msg, node, context, envApi, fs), guard: (msg) => guard(msg, node, envApi), node, log, gw: () => store.get('gw') };
}

test('function node: status sync, write-ahead persistence, guard in front of FRITZ!', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gw2b-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = {
    FAMILY_2B_ENABLED: 'true',
    FAMILY_2B_MODE: 'full',
    FAMILY_2B_WRITE: 'true',
    FAMILY_2B_ACTUATOR: 'fritz',
    FAMILY_2B_DEVICES: 'thermostat_buero',
    FAMILY_HEATING_CONTROL_TOKEN: 'B'.repeat(43),
  };
  let rt = runtime(env, dir);
  assert.ok(fs.existsSync(path.join(dir, 'state.json')), 'state file written on start');
  assert.equal(fs.statSync(path.join(dir, 'state.json')).mode & 0o777, 0o600);
  const next = Math.floor((Date.now() + 3 * 3600000) / 1000) * 1000;
  const fritz = (c) => ({ present: '1', hkr: { tsoll: String(c * 2), errorcode: '0', nextchange: { endperiod: String(next / 1000), tchange: '34' } } });
  for (const id of IDS) rt.send({ kind: 'fritz', ain: AIN[id], payload: fritz(20) });
  const [http] = rt.send({ topic: 'tick' });
  assert.equal(http.url, 'https://family.skords.de/api/smarthome/v2/heating/sync');
  assert.equal(http.method, 'POST');
  assert.equal(http.followRedirects, false);
  assert.equal(http.headers.Authorization, 'Bearer ' + 'B'.repeat(43));
  assert.ok(heatingSync.safeParse(JSON.parse(http.payload)).success);
  const c = {
    type: 'setTarget',
    deviceId: 'thermostat_buero',
    targetC: 21,
    expectedTargetC: 20,
    expectedNextAt: new Date(next).toISOString(),
    expectedNextC: 17,
    expectedRevision: 0,
    commandId: '5b0f3a52-8f3c-4f8e-9b4e-7d7b1e0c2a11',
    issuedAt: new Date(Date.now()).toISOString(),
    expiresAt: new Date(Date.now() + 110000).toISOString(),
  };
  const [, acts] = rt.send({ topic: 'sync', statusCode: 200, payload: JSON.stringify({ schemaVersion: 1, gatewayId: 'loki', command: c }) });
  assert.deepEqual(acts, [{ deviceId: 'thermostat_buero', ain: AIN.thermostat_buero, targetC: 21, kind: 'manual' }]);
  const disk = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
  assert.equal(disk.journal.find((r) => r.commandId === c.commandId).status, 'pending', 'journalled before the output');
  // The guard re-checks the configuration for every message.
  assert.deepEqual(rt.guard(acts[0]), { ain: AIN.thermostat_buero, topic: AIN.thermostat_buero, payload: 21 });
  assert.equal(rt.guard({ ...acts[0], ain: AIN.thermostat_kueche }), null, 'AIN must match the device');
  assert.equal(rt.guard({ ...acts[0], deviceId: 'thermostat_kueche', ain: AIN.thermostat_kueche }), null, 'device not released');
  assert.equal(rt.guard({ ...acts[0], targetC: 40 }), null);
  env.FAMILY_2B_ACTUATOR = 'simulated';
  assert.equal(rt.guard(acts[0]), null, 'simulated mode never reaches FRITZ!');
  env.FAMILY_2B_ACTUATOR = 'fritz';

  // Restart (redeploy, container restart): same command offered again, no second output.
  rt = runtime(env, dir);
  for (const id of IDS) rt.send({ kind: 'fritz', ain: AIN[id], payload: fritz(20) });
  const [, again] = rt.send({ topic: 'sync', statusCode: 200, payload: JSON.stringify({ schemaVersion: 1, gatewayId: 'loki', command: c }) });
  assert.equal(again, null);
  assert.equal(rt.gw().state().journal.find((r) => r.commandId === c.commandId).status, 'uncertain');

  // Emergency stop button: persisted, survives the next restart.
  rt.send({ topic: 'halt' });
  rt = runtime(env, dir);
  assert.equal(rt.gw().state().halted, true);
  assert.equal(JSON.parse(rt.gw().startSync().body).writeEnabled, false);

  // Unwritable state directory: no actuator output at all.
  fs.chmodSync(dir, 0o500);
  rt.send({ topic: 'resume' });
  for (const id of IDS) rt.send({ kind: 'fritz', ain: AIN[id], payload: fritz(20) });
  const c2 = { ...c, commandId: '5b0f3a52-8f3c-4f8e-9b4e-7d7b1e0c2a12', issuedAt: new Date(Date.now() + 1000).toISOString() };
  const [, none] = rt.send({ topic: 'sync', statusCode: 200, payload: JSON.stringify({ schemaVersion: 1, gatewayId: 'loki', command: c2 }) });
  if (process.getuid && process.getuid() !== 0) {
    assert.equal(none, null);
    assert.ok(rt.log.some(([k, m]) => k === 'error' && /nicht gespeichert/.test(m)));
  }
  fs.chmodSync(dir, 0o700);
});

test('damaged state file: no request is ever sent', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gw2b-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'state.json'), '{"version":1,');
  const rt = runtime({ FAMILY_2B_ENABLED: 'true', FAMILY_2B_MODE: 'full', FAMILY_HEATING_CONTROL_TOKEN: 'B'.repeat(43) }, dir);
  const [http] = rt.send({ topic: 'tick' });
  assert.equal(http, null);
  assert.equal(rt.node.last.fill, 'red');
  assert.equal(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'), '{"version":1,', 'damaged file left for inspection');
});
