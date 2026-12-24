#!/usr/bin/env node
'use strict';
// Real-time end-to-end run with a real Node-RED runtime (not part of the CI suite):
//   app HTTP -> backend + queue (PGlite) -> Node-RED with the generated flow -> fake FRITZ!
//   in place of the actuator node -> getDevice read-back -> sync -> app.
// Includes a real Node-RED restart (state file, no repeated write) and the NOTAUS button.
//
//   NODE_RED_DIR=<dir with node_modules/node-red> TEST_PGLITE=1 node loki/heating-gateway/test/nodered-e2e.cjs
// Build shared and backend first. Takes about four minutes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID, randomBytes } = require('node:crypto');
const flow = require('../flow.cjs');
const { THERMOSTATS, IDS } = require('../core.js');
const backend = (p) => require(path.join(__dirname, '../../../backend', p));
const secret = () => randomBytes(32).toString('base64url');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (m) => console.log(new Date().toISOString().slice(11, 19), m);

async function main() {
  const red = path.join(process.env.NODE_RED_DIR || '', 'node_modules/node-red/red.js');
  assert.ok(fs.existsSync(red), 'NODE_RED_DIR must contain node_modules/node-red');
  // Backend with the persistent queue in PGlite.
  const { pool } = backend('dist/db/pool');
  const local = new (backend('test/database.cjs').PGlite)();
  const query = async (sql, args) => {
    const r = await local.query(sql, args);
    return { ...r, rowCount: r.rows.length };
  };
  pool.connect = async () => ({ query, release() {} });
  pool.query = query;
  await local.exec(backend('dist/db/heatingSchema').heatingSchema + backend('dist/db/controlSchema').controlSchema);
  await query('CREATE TABLE users(id uuid PRIMARY KEY,role text,pin text)');
  const parent = randomUUID();
  await query("INSERT INTO users VALUES($1,'parent',$2)", [parent, await backend('dist/lib/auth').hashPin('4387')]);
  const token = secret();
  // Operator release on Sleipnir (family-heating): the file says "released".
  const releaseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-'));
  const releaseFile = path.join(releaseDir, 'heating-mode');
  fs.writeFileSync(releaseFile, 'released\n');
  Object.assign(process.env, {
    JWT_SECRET: secret(),
    HEATING_SOURCE: 'loki',
    HEATING_CONTROL_ENABLED: 'true',
    HEATING_CONTROL_P0: 'false',
    HEATING_CONTROL_WRITE: 'true',
    HEATING_CONTROL_RELEASE: 'approved',
    HEATING_RELEASE_FILE: releaseFile,
    FAMILY_TELEMETRY_TOKEN: secret(),
    FAMILY_HEATING_CONTROL_TOKEN: token,
  });
  const express = require(require.resolve('express', { paths: [path.join(__dirname, '../../../backend')] }));
  const server = express().use('/api', backend('dist/routes/heatingControl').controlRouter()).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const api = 'http://127.0.0.1:' + server.address().port + '/api/';
  const cookie = 'family_session=' + backend('dist/middleware/auth').generateSiteSessionToken(parent);

  // Node-RED user dir: Phase 2A tap, the generated tab, a fake FRITZ! in place of the actuator.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nr2b-'));
  const stateDir = path.join(dir, 'family-heating-2b');
  const { tab, link } = flow.nodes({ actuator: true, stateDir });
  const ain = Object.fromEntries(Object.entries(THERMOSTATS).map(([a, id]) => [id, a]));
  const actuator = tab.find((n) => n.type === 'fritz-thermostat');
  Object.assign(actuator, {
    type: 'function',
    name: 'FAKE FRITZ! setTempTarget',
    func: "const s = global.get('fake') || {}; s[msg.ain] = msg.payload; global.set('fake', s); global.set('writes', (global.get('writes') || 0) + 1); return null;",
    outputs: 0,
    libs: [],
    wires: [],
  });
  const next = Math.floor((Date.now() + 4 * 3600000) / 1000);
  const fake = {
    id: 'fa18dec26aff0001',
    type: 'function',
    z: flow.PHASE_2A_TAB,
    name: 'FAKE getDevice × 9',
    outputs: 1,
    libs: [],
    func: `const s = global.get('fake') || {};
const ains = ${JSON.stringify(Object.keys(THERMOSTATS))};
return [ains.map((a) => ({ ain: a, payload: { present: '1', hkr: { tsoll: String((s[a] ?? 19) * 2), errorcode: '0', nextchange: { endperiod: '${next}', tchange: '34' } } } }))];`,
    wires: [[flow.PHASE_2A_GETDEVICE]],
  };
  const flows = [
    { id: flow.PHASE_2A_TAB, type: 'tab', label: 'Familien-App' },
    { id: 'fa18dec26aff0002', type: 'inject', z: flow.PHASE_2A_TAB, name: 'alle 3 s', props: [], repeat: '3', once: true, onceDelay: '1', wires: [[fake.id]] },
    fake,
    { id: flow.PHASE_2A_GETDEVICE, type: 'function', z: flow.PHASE_2A_TAB, name: 'FRITZ! getDevice × 9', func: "return {kind:'fritz',payload:msg.payload,ain:msg.ain}", outputs: 1, libs: [], wires: [[flow.LINK_OUT]] },
    {
      id: 'fa18dec26aff0003',
      type: 'http in',
      z: flow.PHASE_2A_TAB,
      url: '/fake/writes',
      method: 'get',
      wires: [['fa18dec26aff0004']],
    },
    { id: 'fa18dec26aff0004', type: 'function', z: flow.PHASE_2A_TAB, func: "msg.payload = { writes: global.get('writes') || 0 }; return msg;", outputs: 1, libs: [], wires: [['fa18dec26aff0005']] },
    { id: 'fa18dec26aff0005', type: 'http response', z: flow.PHASE_2A_TAB, wires: [] },
    link,
    ...tab,
  ];
  fs.writeFileSync(path.join(dir, 'flows.json'), JSON.stringify(flows));
  const port = 20000 + Math.floor(Math.random() * 20000);
  fs.writeFileSync(
    path.join(dir, 'settings.js'),
    `module.exports = { uiPort: ${port}, uiHost: '127.0.0.1', flowFile: 'flows.json', credentialSecret: false, functionExternalModules: true, logging: { console: { level: 'warn' } }, contextStorage: { default: { module: 'memory' } } };`,
  );
  const env = {
    ...process.env,
    FAMILY_2B_ENABLED: 'true',
    FAMILY_2B_MODE: 'full',
    FAMILY_2B_WRITE: 'true',
    FAMILY_2B_ACTUATOR: 'fritz',
    FAMILY_2B_DEVICES: IDS.join(','),
    FAMILY_2B_URL: api + 'smarthome/v2/heating/sync',
    FAMILY_HEATING_CONTROL_TOKEN: token,
  };
  for (const k of Object.keys(env)) if (k.startsWith('HEATING_') || k === 'JWT_SECRET' || k === 'FAMILY_TELEMETRY_TOKEN') delete env[k];
  let proc;
  const start = async () => {
    proc = spawn(process.execPath, [red, '-u', dir, '-s', path.join(dir, 'settings.js')], { env, stdio: ['ignore', 'inherit', 'inherit'] });
    for (let i = 0; i < 60; i++) {
      try {
        if ((await fetch(`http://127.0.0.1:${port}/flows`)).ok) return;
      } catch {}
      await sleep(500);
    }
    throw Error('Node-RED did not start');
  };
  const stop = async () => {
    proc.kill('SIGTERM');
    await new Promise((r) => proc.once('exit', r));
  };
  const writes = async () => (await (await fetch(`http://127.0.0.1:${port}/fake/writes`)).json()).writes;
  const view = async () => (await fetch(api + 'heating/control', { headers: { cookie } })).json();
  const dev = (v, id) => v.snapshot.devices.find((d) => d.deviceId === id);
  async function until(what, check, ms = 90000) {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(1000)) {
      const v = await view();
      if (check(v)) return v;
    }
    throw Error('Timeout: ' + what);
  }
  async function order(action) {
    const v = await view();
    const a = v.approval;
    const r = await fetch(api + 'heating/commands', {
      method: 'POST',
      headers: { cookie, origin: 'https://family.skords.de', 'content-type': 'application/json', 'idempotency-key': a.key, 'x-approval-until': String(a.until), 'x-heating-csrf': a.proof },
      body: JSON.stringify({ action: { ...action, expectedRevision: v.snapshot.revision }, pin: '4387' }),
    });
    assert.equal(r.status, 202, await r.text());
  }
  try {
    await start();
    say('Node-RED läuft');
    let v = await until('Statussync mit Schreibfreigabe', (v) => v.snapshot?.writeEnabled && v.approval && !v.blocked);
    say('Status: 9 Thermostate, Schreiben freigegeben');
    const k = dev(v, 'thermostat_kueche');
    await order({ type: 'setTarget', deviceId: 'thermostat_kueche', targetC: 22, expectedTargetC: k.targetC, expectedNextAt: k.nextAt, expectedNextC: k.nextC });
    v = await until('Bestätigung', (v) => v.latest?.status === 'confirmed');
    assert.equal(dev(v, 'thermostat_kueche').targetC, 22);
    assert.equal(await writes(), 1);
    say('Sollwert 22 °C bestätigt, genau ein Schreibvorgang');

    await stop();
    say('Node-RED gestoppt');
    await sleep(3000);
    await start();
    v = await until('Statussync nach Neustart', (v) => v.snapshot && Date.now() - Date.parse(v.receivedAt) < 10000 && v.snapshot.writeEnabled);
    assert.equal(dev(v, 'thermostat_kueche').last, 'confirmed', 'device history survived the restart');
    assert.equal(await writes(), 0, 'fake counter resets with the process, nothing written again');
    say('Neustart: Zustand aus Datei, kein erneuter Schreibvorgang');

    await sleep(Math.max(0, Date.parse(v.availableAt) - Date.now()) + 1000);
    await order({ type: 'setVacation', startDate: '2027-02-01', endDate: '2027-02-05' });
    v = await until('Ferienplan', (v) => v.latest?.status === 'stored' && v.snapshot.revision === 1);
    say('Ferienplan gespeichert, Revision 1');

    const notaus = tab.find((n) => n.name === 'NOTAUS').id;
    assert.equal((await fetch(`http://127.0.0.1:${port}/inject/${notaus}`, { method: 'POST' })).status, 200);
    v = await until('NOTAUS sichtbar in der App', (v) => v.snapshot.writeEnabled === false && v.blocked === 'disabled', 30000);
    say('NOTAUS: App sperrt die Bedienung ("Schreiben ausgeschaltet")');
    await stop();
    await start();
    v = await until('Statussync nach zweitem Neustart', (v) => Date.now() - Date.parse(v.receivedAt) < 10000);
    assert.equal(v.snapshot.writeEnabled, false, 'NOTAUS survives the restart');
    assert.equal(v.snapshot.revision, 1, 'revision survives the restart');
    say('NOTAUS und Revision überstehen den Neustart');
    console.log('NODE-RED E2E OK');
  } finally {
    if (proc && proc.exitCode === null) await stop();
    server.close();
    await local.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(releaseDir, { recursive: true, force: true });
  }
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
