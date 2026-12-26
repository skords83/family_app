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
    { id: flow.PHASE_2A_REPLY, type: 'function', z: flow.PHASE_2A_TAB, name: 'Antwort und Wartezeit', func: flow.PHASE_2A_REPLY_OLD, outputs: 1, wires: [[]] },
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
    // The write path is our own node; the shared fritz-api connection (and its call queue used
    // by every other FRITZ! flow) is never used by this tab.
    assert.equal(all.filter((n) => n.type === 'fritz-thermostat').length, 0);
    assert.ok(all.every((n) => n.connection === undefined && !JSON.stringify(n).includes(flow.FRITZ_API)));
    assert.equal(all.filter((n) => n.name === 'FRITZ! Sollwert schreiben').length, actuator ? 1 : 0);
    assert.ok(!JSON.stringify(all).match(/[-_A-Za-z0-9]{43}/), 'no token in the flow');
  }
});

test('install plan: adds, updates and removes only our nodes and one wire', () => {
  const live = liveFlows();
  const added = plan(live, { remove: false, actuator: false });
  const foreign = (l) => l.filter((n) => !ours(n) && n.id !== flow.PHASE_2A_GETDEVICE && n.id !== flow.PHASE_2A_REPLY);
  assert.deepEqual(foreign(added), foreign(live));
  assert.deepEqual(added.find((n) => n.id === flow.PHASE_2A_GETDEVICE).wires, [['fa18dec26a000008', flow.LINK_OUT]]);
  const reply = (l) => l.find((n) => n.id === flow.PHASE_2A_REPLY);
  assert.deepEqual(reply(added), { ...reply(live), func: flow.PHASE_2A_REPLY_FUNC }, 'only the reply code changes');
  // Re-running is idempotent; switching variants only changes our tab.
  assert.deepEqual(plan(added, { remove: false, actuator: false }), added);
  const withActuator = plan(added, { remove: false, actuator: true });
  assert.deepEqual(foreign(withActuator), foreign(live));
  const removed = plan(withActuator, { remove: true });
  const sort = (l) => [...l].sort((a, b) => a.id.localeCompare(b.id));
  const fixed = live.map((n) => (n.id === flow.PHASE_2A_REPLY ? { ...n, func: flow.PHASE_2A_REPLY_FUNC } : n));
  assert.deepEqual(sort(removed), sort(fixed), 'removal restores the original flows, keeping the telemetry fix');
});

test('install plan: the telemetry reply node is patched only from a known version', () => {
  const withFunc = (func) => liveFlows().map((n) => (n.id === flow.PHASE_2A_REPLY ? { ...n, func } : n));
  assert.throws(() => plan(withFunc(flow.PHASE_2A_REPLY_OLD + ' '), { remove: false, actuator: false }), /Antwort und Wartezeit/);
  assert.throws(() => plan(liveFlows().filter((n) => n.id !== flow.PHASE_2A_REPLY), { remove: false, actuator: false }), /Antwort und Wartezeit/);
  const moved = liveFlows().map((n) => (n.id === flow.PHASE_2A_REPLY ? { ...n, z: 'f6f2187d.f17ca8' } : n));
  assert.throws(() => plan(moved, { remove: false, actuator: false }), /Antwort und Wartezeit/);
  const once = plan(withFunc(flow.PHASE_2A_REPLY_FUNC), { remove: false, actuator: false });
  assert.equal(once.find((n) => n.id === flow.PHASE_2A_REPLY).func, flow.PHASE_2A_REPLY_FUNC);
});

// The telemetry reply code as Node-RED runs it: a single 4xx (forward-auth during a backend
// restart, 26.12. 15:09) must not pause the telemetry for five minutes.
test('telemetry reply: quick retries after a 4xx, long pause only when it persists', () => {
  const store = new Map();
  const flowApi = { get: (k) => store.get(k), set: (k, v) => store.set(k, v) };
  const node = { status: () => {} };
  const run = new Function('msg', 'node', 'flow', flow.PHASE_2A_REPLY_FUNC);
  const delay = (statusCode) => {
    const before = Date.now();
    run({ statusCode }, node, flowApi);
    return Math.round((store.get('faNext') - before) / 1000);
  };
  assert.deepEqual([401, 401, 204].map(delay), [30, 60, 0], 'restart gap heals with the next tries');
  assert.deepEqual([401, 401, 401, 401, 401].map(delay), [30, 60, 120, 300, 300], 'a lasting rejection pauses');
  delay(204);
  assert.deepEqual([502, 502, 502, 502, 502].map(delay), [30, 60, 120, 240, 300], 'server errors unchanged');
  assert.equal(delay(204), 0);
  assert.equal(store.get('faErrors'), 0);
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
  // Every actuator message carries a deadline: the write path never sends it later.
  assert.ok(acts[0].notAfter > Date.now() && acts[0].notAfter <= Date.now() + 15000);
  assert.deepEqual(acts, [{ deviceId: 'thermostat_buero', ain: AIN.thermostat_buero, targetC: 21, kind: 'manual', notAfter: acts[0].notAfter }]);
  const disk = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
  assert.equal(disk.journal.find((r) => r.commandId === c.commandId).status, 'pending', 'journalled before the output');
  // The guard re-checks the configuration for every message.
  assert.deepEqual(rt.guard(acts[0]), { deviceId: 'thermostat_buero', ain: AIN.thermostat_buero, targetC: 21, notAfter: acts[0].notAfter });
  assert.equal(rt.guard({ ...acts[0], notAfter: undefined }), null, 'no deadline, no write');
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

// The FRITZ! write node as Node-RED runs it (libs as arguments), against a fake FRITZ!Box.
// A failed or hanging write must end in a status and a warning, never in an exception or an
// unhandled rejection, and the handler itself returns at once (Node-RED keeps processing).
test('write node: outcomes as status and log, failures contained, one request per command', async (t) => {
  const http = require('node:http');
  const https = require('node:https');
  const crypto = require('node:crypto');
  const escaped = [];
  const onRej = (e) => escaped.push(e);
  process.on('unhandledRejection', onRej);
  process.on('uncaughtException', onRej);
  t.after(() => {
    process.off('unhandledRejection', onRej);
    process.off('uncaughtException', onRej);
  });
  const box = { mode: 'ok', writes: 0 };
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/login_sid.lua')
      return res.end(`<SessionInfo><SID>${u.searchParams.get('response') ? 'aaaabbbbccccdddd' : '0000000000000000'}</SID><Challenge>a1b2c3d4</Challenge><BlockTime>0</BlockTime></SessionInfo>`);
    if (u.searchParams.get('switchcmd') === 'getdeviceinfos')
      return res.end(
        `<device identifier="09995 0291273"><present>1</present><hkr><tsoll>43</tsoll><errorcode>0</errorcode><windowopenactiv>0</windowopenactiv><boostactive>0</boostactive><nextchange><endperiod>1798326000</endperiod><tchange>35</tchange></nextchange><summeractive>0</summeractive><holidayactive>0</holidayactive></hkr></device>`,
      );
    box.writes++;
    if (box.mode === 'hang') return;
    if (box.mode === 'http500') res.statusCode = 500;
    res.end('\n');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const env = {
    FAMILY_2B_FRITZ_URL: 'http://127.0.0.1:' + server.address().port,
    FAMILY_2B_FRITZ_USER: 'heizung',
    FAMILY_2B_FRITZ_PASSWORD: 'pw',
  };
  const { tab } = flow.nodes({ actuator: true });
  const wn = tab.find((n) => n.name === 'FRITZ! Sollwert schreiben');
  assert.equal(wn.type, 'function');
  assert.deepEqual(wn.libs.map((l) => l.module).sort(), ['crypto', 'http', 'https']);
  const store = new Map();
  const log = [];
  const sent = [];
  const node = { status: (s) => log.push(['status', s]), error: (e) => log.push(['error', e]), warn: (e) => log.push(['warn', e]), log: (e) => log.push(['log', e]), send: (m) => sent.push(m) };
  const context = { get: (k) => store.get(k), set: (k, v) => store.set(k, v) };
  const envApi = { get: (k) => env[k] };
  new Function('node', 'context', 'env', 'http', 'https', 'crypto', wn.initialize)(node, context, envApi, http, https, crypto);
  const run = new Function('msg', 'node', 'context', 'env', 'http', 'https', 'crypto', wn.func);
  const send = (m) => run(m, node, context, envApi, http, https, crypto);
  const settle = async (n) => {
    for (let i = 0; i < 700 && log.filter(([k]) => k === 'log' || k === 'warn').length < n; i++) await new Promise((r) => setTimeout(r, 20));
  };
  const msg = (o = {}) => ({ deviceId: 'thermostat_buero', ain: AIN.thermostat_buero, targetC: 21.5, notAfter: Date.now() + 15000, ...o });

  assert.equal(send(msg()), null, 'returns at once');
  await settle(1);
  assert.match(log.find(([k]) => k === 'log')[1], /thermostat_buero 21\.5 °C: sent/);
  assert.equal(log.filter(([k]) => k === 'status').at(-1)[1].fill, 'green');
  // Its own read-back goes back to the gateway, with the start time of the query.
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0].topic, sent[0].ain, sent[0].payload.hkr.tsoll, typeof sent[0].askedAt], ['readback', AIN.thermostat_buero, '43', 'number']);
  assert.deepEqual(wn.wires, [[tab.find((n) => n.name === 'Gateway 2B').id]]);

  for (const mode of ['hang', 'http500']) {
    box.mode = mode;
    const before = box.writes;
    const warns = log.filter(([k]) => k === 'warn').length;
    assert.equal(send(msg()), null);
    await settle(log.filter(([k]) => k === 'log' || k === 'warn').length + 1);
    assert.equal(box.writes - before, 1, mode + ': exactly one write request');
    const w = log.filter(([k]) => k === 'warn');
    assert.equal(w.length, warns + 1, mode);
    assert.match(w.at(-1)[1], /unknown .*keine Wiederholung/);
    assert.equal(log.filter(([k]) => k === 'status').at(-1)[1].fill, 'red');
  }
  assert.ok(!JSON.stringify(log).includes('aaaabbbbccccdddd') && !JSON.stringify(log).includes('"pw"'), 'no secrets logged');

  // Broken runtime pieces: no exception, no rejection.
  const broken = new Function('msg', 'node', 'context', 'env', 'http', 'https', 'crypto', wn.func);
  assert.equal(broken(msg(), node, { get: () => undefined }, envApi, http, https, crypto), null, 'not initialised');
  assert.ok(log.some(([k, m]) => k === 'error' && /nicht bereit/.test(m)));
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(escaped, []);
});

test('actuator tab: FRITZ! login from the Node-RED credential store, address from the existing connection', () => {
  const env = (o) => flow.nodes(o).tab.find((n) => n.type === 'tab').env;
  assert.deepEqual(env({ actuator: false }), []);
  assert.deepEqual(env({ actuator: true, fritzUrl: 'http://10.99.1.1' }), [
    { name: 'FAMILY_2B_FRITZ_URL', type: 'str', value: 'http://10.99.1.1' },
    { name: 'FAMILY_2B_FRITZ_USER', type: 'cred' },
    { name: 'FAMILY_2B_FRITZ_PASSWORD', type: 'cred' },
  ]);
  // The address is taken from the existing "Fritzbox" connection by the installer.
  const planned = plan(liveFlows(), { remove: false, actuator: true });
  assert.equal(planned.find((n) => n.id === flow.TAB).env[0].value, 'http://fritz.box');
  for (const host of ['fritz.box', 'http://u:p@fritz.box', 'http://fritz.box/x', '', undefined]) {
    const live = liveFlows().map((n) => (n.id === flow.FRITZ_API ? { ...n, host } : n));
    assert.throws(() => plan(live, { remove: false, actuator: true }), /Adresse/);
  }
  // Without the actuator the address is not needed and not checked.
  const noHost = liveFlows().map((n) => (n.id === flow.FRITZ_API ? { ...n, host: '' } : n));
  assert.deepEqual(plan(noHost, { remove: false, actuator: false }).find((n) => n.id === flow.TAB).env, []);
});

test('installer: FRITZ! login read from stdin, sent only in the deploy body, never echoed', () => {
  const { readFritzCredentials, deployBody } = require('../install.cjs');
  const pw = 'Geheim-' + 'x'.repeat(20);
  const creds = readFritzCredentials(JSON.stringify({ username: 'nodered', password: pw }));
  assert.deepEqual(creds, { FAMILY_2B_FRITZ_USER: 'nodered', FAMILY_2B_FRITZ_PASSWORD: pw });
  for (const bad of ['', 'nicht json ' + pw, JSON.stringify({ username: 'nodered' }), JSON.stringify({ username: '', password: pw }), JSON.stringify({ username: 'a', password: pw, x: 1 }), JSON.stringify([pw])]) {
    let err;
    try {
      readFritzCredentials(bad);
    } catch (e) {
      err = e;
    }
    assert.ok(err, 'rejected: ' + bad.length);
    assert.ok(!String(err.message).includes(pw) && !String(err.stack).includes(pw), 'no secret in the error');
  }
  const next = plan(liveFlows(), { remove: false, actuator: true });
  const before = JSON.stringify(next);
  const body = deployBody('rev1', next, creds);
  assert.equal(JSON.stringify(next), before, 'plan stays free of secrets');
  assert.equal(body.rev, 'rev1');
  assert.deepEqual(body.flows.find((n) => n.id === flow.TAB).credentials, creds);
  assert.equal(body.flows.filter((n) => n.credentials).length, 1);
  assert.equal(deployBody('rev1', next, null).flows.filter((n) => n.credentials).length, 0);
});
