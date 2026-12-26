'use strict';
// Isolated end-to-end chain without any real actuator:
// app (HTTP as the browser does it) -> backend -> persistent queue (PGlite) -> Loki gateway
// -> simulated FRITZ! actuator -> read-back -> sync -> app.
// Needs the backend build (tsc -p shared && tsc -p backend) and the PGlite test package.
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const backend = (p) => require(path.join(__dirname, '../../../backend', p));

const embedded = process.env.TEST_PGLITE === '1';
const { createGateway, THERMOSTATS, IDS } = require('../core.js');
const AIN = Object.fromEntries(Object.entries(THERMOSTATS).map(([a, id]) => [id, a]));
const secret = () => randomBytes(32).toString('base64url');

// Stand-in for the FRITZ!Box: a programme per thermostat and a set point that changes only
// when an actuator message arrives (or a "someone at the device" event in the test).
class FakeFritz {
  constructor(t) {
    this.d = {};
    for (const id of IDS) this.d[id] = { targetC: 19, nextAt: t + 4 * 3600000, nextC: 17, present: true };
    this.writes = [];
  }
  payload(id) {
    const x = this.d[id];
    if (!x.present) return { present: '0' };
    return {
      present: '1',
      hkr: {
        tsoll: String(x.targetC * 2),
        errorcode: '0',
        windowopenactiv: '0',
        boostactive: '0',
        holidayactive: '0',
        summeractive: '0',
        nextchange: { endperiod: String(Math.floor(x.nextAt / 1000)), tchange: String(x.nextC * 2) },
      },
    };
  }
  write(msg) {
    this.writes.push(msg);
    this.d[msg.deviceId].targetC = msg.targetC;
  }
}

test('end-to-end command chain with simulated actuator', { skip: !embedded }, async (t) => {
  const { pool } = backend('dist/db/pool');
  const { controlSchema } = backend('dist/db/controlSchema');
  const { heatingSchema } = backend('dist/db/heatingSchema');
  const { controlRouter } = backend('dist/routes/heatingControl');
  const { generateSiteSessionToken } = backend('dist/middleware/auth');
  const { hashPin } = backend('dist/lib/auth');
  const express = require(require.resolve('express', { paths: [path.join(__dirname, '../../../backend')] }));
  const local = new (backend('test/database.cjs').PGlite)();
  t.after(() => local.close());
  t.after(() => fs.rmSync(releaseDir, { recursive: true, force: true }));
  const query = async (sql, args) => {
    const r = await local.query(sql, args);
    return { ...r, rowCount: r.rows.length };
  };
  t.mock.method(pool, 'connect', async () => ({ query, release() {} }));
  t.mock.method(pool, 'query', query);
  await local.exec(heatingSchema + controlSchema);
  await query('CREATE TABLE users(id uuid PRIMARY KEY,role text,pin text)');
  const parent = randomUUID();
  await query("INSERT INTO users VALUES($1,'parent',$2)", [parent, await hashPin('4387')]);

  let now = Date.parse('2027-01-12T09:00:00.000Z'); // Tuesday 10:00 Berlin
  t.mock.method(Date, 'now', () => now);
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
    ADMIN_PIN: '5830',
  });
  const server = express().use('/api', controlRouter()).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  t.after(() => server.close());
  const api = 'http://127.0.0.1:' + server.address().port + '/api/';
  const cookie = 'family_session=' + generateSiteSessionToken(parent);

  const env = {
    FAMILY_2B_ENABLED: 'true',
    FAMILY_2B_MODE: 'full',
    FAMILY_2B_WRITE: 'true',
    FAMILY_2B_ACTUATOR: 'fritz', // messages go to the FakeFritz below, never to hardware
    FAMILY_2B_DEVICES: IDS.join(','),
    FAMILY_2B_URL: api + 'smarthome/v2/heating/sync',
    FAMILY_HEATING_CONTROL_TOKEN: token,
  };
  const fritz = new FakeFritz(now);
  let disk = null; // the persisted state file
  let gw;
  let network = true;
  const boot = () => {
    gw = createGateway({ env: (k) => env[k], now: () => now, bootAt: now });
    assert.ok(gw.load(disk));
    disk = JSON.parse(gw.serialize());
  };
  boot();
  // What the Node-RED wrapper does: persist before any actuator output.
  // The write node reads the device back itself after each write (fritz-write.js), with the
  // start time of that query; it arrives with the next tick.
  const reads = [];
  let lostReads = false; // the process ends before the write node reads back
  const carry = (out) => {
    if (gw.takeDirty()) disk = JSON.parse(gw.serialize());
    for (const a of out.actuations ?? []) {
      fritz.write(a);
      reads.push(a.deviceId);
    }
  };
  const syncs = [];
  async function exchange() {
    const out = gw.tick();
    carry(out);
    if (!out.sync) return;
    let res;
    if (!network) res = gw.response(0, null);
    else {
      const r = await fetch(out.sync.url, { method: 'POST', headers: out.sync.headers, body: out.sync.body, redirect: 'error' });
      syncs.push(r.status);
      res = gw.response(r.status, await r.text());
    }
    if (res.syncSoon) gw.syncSoon();
    carry(res);
  }
  // Advance time in 5 s ticks (the flow's timer); FRITZ! data arrives every 30 s.
  async function run(ms) {
    for (let end = now + ms; now < end; ) {
      now += 5000;
      for (const id of reads.splice(0)) if (!lostReads) carry(gw.observe(AIN[id], fritz.payload(id), now - 1000));
      if (now % 30000 < 5000) for (const id of IDS) carry(gw.observe(AIN[id], fritz.payload(id)));
      await exchange();
    }
  }
  const view = async () => {
    const r = await fetch(api + 'heating/control', { headers: { cookie } });
    assert.equal(r.status, 200);
    return r.json();
  };
  async function order(action, pin = '4387', reuse) {
    const v = reuse?.view ?? (await view());
    const a = v.approval;
    const r = await fetch(api + 'heating/commands', {
      method: 'POST',
      headers: {
        cookie,
        origin: 'https://family.skords.de',
        'content-type': 'application/json',
        'idempotency-key': a.key,
        'x-approval-until': String(a.until),
        'x-heating-csrf': a.proof,
      },
      body: JSON.stringify({ action, pin }),
    });
    return { status: r.status, body: await r.json().catch(() => null), view: v };
  }
  const dev = (v, id) => v.snapshot.devices.find((d) => d.deviceId === id);
  const setTarget = (v, id, targetC, extra = {}) => {
    const d = dev(v, id);
    return { type: 'setTarget', deviceId: id, targetC, expectedTargetC: d.targetC, expectedNextAt: d.nextAt, expectedNextC: d.nextC, expectedRevision: v.snapshot.revision, ...extra };
  };

  // 1. Status: all nine thermostats, write path open, approval offered to a parent.
  await run(60000);
  let v = await view();
  assert.equal(v.snapshot.devices.length, 9);
  assert.equal(v.snapshot.writeEnabled, true);
  assert.equal(v.blocked, null);
  assert.ok(v.approval);
  assert.ok(syncs.every((s) => s === 200), 'no rate limit or contract error: ' + syncs.join(','));

  // 2. Set point change, confirmed by read-back. A retry with the same key is the same order.
  const first = await order(setTarget(v, 'thermostat_kueche', 21.5));
  assert.equal(first.status, 202, JSON.stringify(first.body));
  assert.equal(first.body.status, 'queued');
  const retry = await order(setTarget(v, 'thermostat_kueche', 21.5), '4387', first);
  assert.equal(retry.status, 202);
  await run(90000);
  v = await view();
  assert.equal(v.latest.status, 'confirmed');
  assert.equal(dev(v, 'thermostat_kueche').targetC, 21.5);
  assert.equal(dev(v, 'thermostat_kueche').last, 'confirmed');
  assert.deepEqual(fritz.writes.map((w) => [w.ain, w.targetC]), [[AIN.thermostat_kueche, 21.5]], 'exactly one write');

  // 3. Wrong PIN, child-like misuse and the one-minute spacing are refused by the app.
  await run(60000);
  v = await view();
  // A vacation plan still needs the parent PIN; a room change does not (the PIN is ignored).
  const wrongPin = { type: 'setVacation', startDate: '2027-02-01', endDate: '2027-02-05', expectedRevision: v.snapshot.revision };
  assert.equal((await order(wrongPin, '0000')).status, 403);
  const short = await order(setTarget(v, 'thermostat_essecke', 22, { untilAt: new Date(now + 5 * 60000).toISOString() }));
  assert.deepEqual([short.status, short.body], [409, { error: 'invalid' }], 'end time under ten minutes');
  const late = await order(setTarget(v, 'thermostat_essecke', 22, { untilAt: dev(v, 'thermostat_essecke').nextAt }));
  assert.deepEqual([late.status, late.body], [409, { error: 'invalid' }], 'end time at the switch point');
  const d = dev(v, 'thermostat_essecke');
  const noHold = await order({ type: 'restoreProgram', deviceId: 'thermostat_essecke', expectedTargetC: d.targetC, expectedNextAt: d.nextAt, expectedNextC: d.nextC, expectedRevision: v.snapshot.revision });
  assert.deepEqual([noHold.status, noHold.body], [409, { error: 'restore_unverified' }], 'nothing to return to');

  // 4. Explicit return to the programme value observed before the change.
  const back = await order({ type: 'restoreProgram', deviceId: 'thermostat_kueche', expectedTargetC: 21.5, expectedNextAt: dev(v, 'thermostat_kueche').nextAt, expectedNextC: 17, expectedRevision: v.snapshot.revision });
  assert.equal(back.status, 202, JSON.stringify(back.body));
  await run(90000);
  v = await view();
  assert.equal(v.latest.status, 'confirmed');
  assert.equal(dev(v, 'thermostat_kueche').targetC, 19);
  assert.equal(dev(v, 'thermostat_kueche').lastKind, 'restore');

  // 5. Time-limited change: back to the programme value at the end time, by Loki itself.
  await run(30000);
  v = await view();
  const until = new Date(now + 20 * 60000).toISOString();
  assert.equal((await order(setTarget(v, 'thermostat_buero', 22, { untilAt: until }))).status, 202);
  await run(90000);
  v = await view();
  assert.equal(dev(v, 'thermostat_buero').targetC, 22);
  assert.equal(dev(v, 'thermostat_buero').ownedUntil, until);
  await run(20 * 60000);
  v = await view();
  assert.equal(dev(v, 'thermostat_buero').targetC, 19);
  assert.equal(dev(v, 'thermostat_buero').lastKind, 'restore');
  assert.equal(dev(v, 'thermostat_buero').ownedUntil, null);

  // 6. Connection loss after delivery: Loki wrote, the app cannot hear about it. The order
  //    becomes "unresolved" and blocks; the late but valid receipt resolves it.
  v = await view();
  const lost = await order(setTarget(v, 'thermostat_samu', 20.5));
  assert.equal(lost.status, 202);
  await run(10000); // offered and executed
  assert.equal(fritz.writes.at(-1).ain, AIN.thermostat_samu);
  network = false;
  await run(240000);
  v = await view();
  assert.equal(v.latest.status, 'unresolved');
  assert.equal(v.blocked, 'sync_stale');
  network = true;
  await run(60000);
  v = await view();
  assert.equal(v.latest.status, 'confirmed', 'late receipt resolves the order');
  assert.equal(dev(v, 'thermostat_samu').targetC, 20.5);

  // 7. Loki restart while a write is open: the order is reported "uncertain", never repeated.
  await run(60000);
  v = await view();
  assert.equal((await order(setTarget(v, 'thermostat_smilla', 21))).status, 202);
  fritz.d.thermostat_smilla.present = true;
  const writes = fritz.writes.length;
  lostReads = true;
  await run(10000);
  assert.equal(fritz.writes.length, writes + 1);
  fritz.d.thermostat_smilla.targetC = 19; // the write did not reach the device
  boot(); // new process, state from disk
  lostReads = false;
  await run(60000);
  v = await view();
  assert.equal(v.latest.status, 'uncertain');
  assert.equal(fritz.writes.length, writes + 1, 'no second write after the restart');

  // 8. Device off the radio: the app refuses before anything is queued.
  fritz.d.thermostat_sophine.present = false;
  await run(60000);
  v = await view();
  assert.equal(dev(v, 'thermostat_sophine').blocked, 'offline');
  assert.equal((await order(setTarget(v, 'thermostat_silja', 21))).status, 202, 'other devices unaffected');
  await run(60000);

  // 9. Vacation plan stored on Loki with a new revision.
  await run(60000);
  v = await view();
  const plan = await order({ type: 'setVacation', startDate: '2027-01-13', endDate: '2027-01-15', expectedRevision: v.snapshot.revision });
  assert.equal(plan.status, 202, JSON.stringify(plan.body));
  await run(30000);
  v = await view();
  assert.equal(v.latest.status, 'stored');
  assert.equal(v.snapshot.revision, 1);
  assert.deepEqual(v.snapshot.plan, { startDate: '2027-01-13', endDate: '2027-01-15' });

  // 10. Emergency stop on Loki: write flag withdrawn, the app offers no approval any more.
  gw.halt();
  await run(30000);
  v = await view();
  assert.equal(v.snapshot.writeEnabled, false);
  assert.equal(v.blocked, 'disabled');
  const before = fritz.writes.length;
  await run(60000);
  assert.equal(fritz.writes.length, before);
  gw.resume();
  await run(30000);

  // 11. Emergency stop in the app: HEATING_CONTROL_WRITE=false. Status stays, orders stop.
  process.env.HEATING_CONTROL_WRITE = 'false';
  await run(30000);
  v = await view();
  assert.equal(v.approval, null);
  assert.equal(v.blocked, 'disabled');
  assert.ok(v.snapshot.devices.length === 9 && Date.parse(v.receivedAt) > now - 30000, 'status sync continues');
  process.env.HEATING_CONTROL_WRITE = 'true';

  // 12. Emergency stop on Sleipnir (family-heating lock): the operator file changes,
  //     the running backend stops offering within seconds, without a restart.
  fs.writeFileSync(releaseFile, 'locked\n');
  await run(15000);
  v = await view();
  assert.equal(v.approval, null);
  assert.equal(v.blocked, 'disabled');
  fs.writeFileSync(releaseFile, 'released\n');
  await run(15000);
  assert.ok((await view()).approval, 'released again');

  // 13. A wrong token is refused; Loki backs off instead of hammering. The first answers are
  //     retried quickly (a single 401 can come from forward-auth during a backend restart);
  //     from the fourth 401 in a row Loki pauses 300 s.
  env.FAMILY_HEATING_CONTROL_TOKEN = secret();
  boot();
  const n = syncs.length;
  await run(180000);
  assert.ok(syncs.slice(n).every((s) => s === 401));
  assert.ok(syncs.length - n >= 3 && syncs.length - n <= 4, 'quick retries, then back-off after 401: ' + (syncs.length - n));
  const m = syncs.length;
  await run(200000);
  assert.equal(syncs.length, m, 'long pause after a persistent 401');
});
