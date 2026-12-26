#!/usr/bin/env node
'use strict';
// Real-time end-to-end run with a real Node-RED runtime (not part of the CI suite):
//   app HTTP -> backend + queue (PGlite) -> Node-RED with the generated flow -> the real FRITZ!
//   write node -> fake FRITZ!Box (HTTP, login + sethkrtsoll) -> getDevice read-back -> sync -> app.
// Includes a real Node-RED restart (state file, no repeated write), a hanging FRITZ!Box write
// (no restart, no repeat, other flows keep running, app shows "uncertain") and the NOTAUS button.
//
//   NODE_RED_DIR=<dir with node_modules/node-red> TEST_PGLITE=1 node loki/heating-gateway/test/nodered-e2e.cjs
// Build shared and backend first. Takes about four minutes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { randomUUID, randomBytes } = require('node:crypto');
const flow = require('../flow.cjs');
const { readFritzCredentials, deployBody } = require('../install.cjs');
const { challengeResponse } = require('../fritz-write.js');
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

  // The FRITZ! login is not in the environment: it is deployed into Node-RED's credential store
  // of the tab (as install.cjs --fritz-credentials-stdin does) and must survive the restart.
  const fritzLogin = { username: 'heizung', password: secret() };
  const md5 = (t) => require('node:crypto').createHash('md5').update(t).digest('hex');
  const expected = challengeResponse(md5, 'e2e0e2e0', fritzLogin.password);
  // Fake FRITZ!Box in this process: MD5 login (checks user and response), sethkrtsoll (mode
  // ok|hang), state for getDevice.
  const next = Math.floor((Date.now() + 4 * 3600000) / 1000);
  const box = { mode: 'ok', writes: 0, reads: 0, state: {}, logins: 0 };
  const fritz = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/__state') {
      box.reads++;
      return res.end(JSON.stringify(box.state));
    }
    if (u.pathname === '/login_sid.lua')
      return res.end(`<SessionInfo><SID>${u.searchParams.get('response') === expected && u.searchParams.get('username') === fritzLogin.username && ++box.logins ? 'e2e0e2e0e2e0e2e0' : '0000000000000000'}</SID><Challenge>e2e0e2e0</Challenge><BlockTime>0</BlockTime></SessionInfo>`);
    if (u.pathname === '/webservices/homeautoswitch.lua' && u.searchParams.get('switchcmd') === 'getdeviceinfos') {
      // The write node's own read-back after a write (same session, read-only).
      if (u.searchParams.get('sid') !== 'e2e0e2e0e2e0e2e0') return res.writeHead(403).end();
      box.readbacks = (box.readbacks ?? 0) + 1;
      const a = u.searchParams.get('ain');
      const tsoll = String((box.state[a] ?? 19) * 2);
      return res.end(
        `<?xml version="1.0"?><device identifier="${a.slice(0, 5)} ${a.slice(5)}" id="16" functionbitmask="320"><present>1</present><hkr><tist>40</tist><tsoll>${tsoll}</tsoll><errorcode>0</errorcode><windowopenactiv>0</windowopenactiv><boostactive>0</boostactive><nextchange><endperiod>${next}</endperiod><tchange>34</tchange></nextchange><summeractive>0</summeractive><holidayactive>0</holidayactive></hkr></device>`,
      );
    }
    if (u.pathname === '/webservices/homeautoswitch.lua' && u.searchParams.get('switchcmd') === 'sethkrtsoll') {
      if (u.searchParams.get('sid') !== 'e2e0e2e0e2e0e2e0') return res.writeHead(403).end();
      box.writes++;
      if (box.mode === 'hang') return;
      box.state[u.searchParams.get('ain')] = (Number(u.searchParams.get('param')) - 16) / 2 + 8;
      return res.end('\n');
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise((r) => fritz.listen(0, '127.0.0.1', r));
  const fritzUrl = 'http://127.0.0.1:' + fritz.address().port;

  // Node-RED user dir: Phase 2A tap fed from the fake box, the generated tab with the real write node.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nr2b-'));
  const stateDir = path.join(dir, 'family-heating-2b');
  const { tab, link } = flow.nodes({ actuator: true, stateDir, fritzUrl });
  const fake = {
    id: 'fa18dec26aff0001',
    type: 'function',
    z: flow.PHASE_2A_TAB,
    name: 'FAKE getDevice × 9',
    outputs: 1,
    libs: [{ var: 'http', module: 'http' }],
    func: `const ains = ${JSON.stringify(Object.keys(THERMOSTATS))};
http.get(${JSON.stringify(fritzUrl + '/__state')}, (res) => {
  let b = '';
  res.on('data', (d) => (b += d));
  res.on('end', () => {
    const s = JSON.parse(b);
    node.send([ains.map((a) => ({ ain: a, payload: { present: '1', hkr: { tsoll: String((s[a] ?? 19) * 2), errorcode: '0', nextchange: { endperiod: '${next}', tchange: '34' } } } }))]);
  });
}).on('error', () => {});
return null;`,
    wires: [[flow.PHASE_2A_GETDEVICE]],
  };
  const flows = [
    { id: flow.PHASE_2A_TAB, type: 'tab', label: 'Familien-App' },
    { id: 'fa18dec26aff0002', type: 'inject', z: flow.PHASE_2A_TAB, name: 'alle 3 s', props: [], repeat: '3', once: true, onceDelay: '1', wires: [[fake.id]] },
    fake,
    { id: flow.PHASE_2A_GETDEVICE, type: 'function', z: flow.PHASE_2A_TAB, name: 'FRITZ! getDevice × 9', func: "return {kind:'fritz',payload:msg.payload,ain:msg.ain}", outputs: 1, libs: [], wires: [[flow.LINK_OUT]] },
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
  const writes = async () => box.writes;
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
    const nr = `http://127.0.0.1:${port}`;
    const H = { 'Node-RED-API-Version': 'v2', 'content-type': 'application/json' };
    const live = await (await fetch(nr + '/flows', { headers: H })).json();
    const d = await fetch(nr + '/flows', {
      method: 'POST',
      headers: { ...H, 'Node-RED-Deployment-Type': 'nodes' },
      body: JSON.stringify(deployBody(live.rev, live.flows, readFritzCredentials(JSON.stringify(fritzLogin)))),
    });
    assert.equal(d.status, 200, await d.text());
    const has = await (await fetch(nr + '/credentials/tab/' + flow.TAB, { headers: H })).json();
    assert.deepEqual(has, { has_FAMILY_2B_FRITZ_USER: true, has_FAMILY_2B_FRITZ_PASSWORD: true });
    assert.ok(!JSON.stringify(await (await fetch(nr + '/flows', { headers: H })).json()).includes(fritzLogin.password), 'secret not in /flows');
    say('FRITZ!-Zugang im Zugangsdatenspeicher des Tabs');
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
    assert.equal(await writes(), 1, 'nothing written again after the restart');
    say('Neustart: Zustand aus Datei, kein erneuter Schreibvorgang');

    // FRITZ!Box accepts the write but never answers: Node-RED keeps running, the read flow keeps
    // going, the write is not repeated and the app ends with "uncertain".
    await sleep(Math.max(0, Date.parse(v.availableAt) - Date.now()) + 1000);
    v = await view();
    const pid = proc.pid;
    box.mode = 'hang';
    const k2 = dev(v, 'thermostat_kueche');
    await order({ type: 'setTarget', deviceId: 'thermostat_kueche', targetC: 23, expectedTargetC: k2.targetC, expectedNextAt: k2.nextAt, expectedNextC: k2.nextC });
    await until('Schreibversuch an die FRITZ!Box', () => box.writes === 2, 30000);
    const reads = box.reads;
    await sleep(15000);
    assert.ok(box.reads >= reads + 3, 'other FRITZ! flows keep running during the hanging write');
    assert.equal(proc.exitCode, null, 'Node-RED still running');
    assert.equal(proc.pid, pid);
    v = await until('Ergebnis "unsicher"', (v) => v.latest?.status === 'uncertain', 240000);
    assert.equal(box.writes, 2, 'exactly one write request, never repeated');
    assert.equal(proc.exitCode, null, 'no Node-RED restart');
    box.mode = 'ok';
    say('Hängender Schreibvorgang: kein Neustart, keine Wiederholung, App zeigt "unsicher"');

    v = await view();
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
    fritz.closeAllConnections();
    fritz.close();
    await local.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(releaseDir, { recursive: true, force: true });
  }
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
