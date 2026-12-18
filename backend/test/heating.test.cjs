const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { randomBytes } = require('node:crypto');
const { pool } = require('../dist/db/pool');
const { heatingSchema } = require('../dist/db/heatingSchema');
const { validBatch } = require('../dist/lib/heating');
const { heatingRouter, allowHA } = require('../dist/routes/heating');
const { generateSiteSessionToken } = require('../dist/middleware/auth');
const time = new Date().toISOString();
const sensor = {
  deviceId: 'timmerflotte_buero',
  observedAt: time,
  temperatureC: 0,
  humidityPct: null,
  batteryPct: 0,
  reachable: false,
};
const thermostat = {
  deviceId: 'thermostat_buero',
  observedAt: time,
  reachable: true,
  batteryPct: 45,
  batteryLow: false,
  actualC: 0,
  targetC: 21.5,
  comfortC: null,
  setbackC: null,
  windowModeActive: false,
  boostActive: true,
  summerActive: null,
  holidayActive: null,
  adaptiveActive: null,
  adaptiveRunning: null,
  errorCode: 0,
};
const boiler = { deviceId: 'buderus_km100', observedAt: time, outdoorC: -4.3, healthCode: 0 };
const batch = { schemaVersion: 1, gatewayId: 'loki', sentAt: time, states: [sensor, thermostat, boiler] };
const later = (ms) => new Date(Date.parse(time) + ms).toISOString();
test('All 13 devices, empty heartbeat, strict fields, nulls and UTC boundaries', () => {
  const full = [
    ...[
      'buero',
      'kueche',
      'essecke',
      'buecherecke',
      'schlafzimmer',
      'samu',
      'smilla',
      'sophine',
      'silja',
    ].map((x) => ({ ...thermostat, deviceId: 'thermostat_' + x })),
    ...['buero', 'wohnzimmer', 'schlafzimmer'].map((x) => ({ ...sensor, deviceId: 'timmerflotte_' + x })),
    boiler,
  ];
  assert.ok(validBatch({ ...batch, states: full }));
  assert.ok(validBatch({ ...batch, states: [], sentAt: later(60000) }, Date.parse(time)));
  const { humidityPct, ...missing } = sensor;
  for (const invalid of [
    { familyId: 'other' },
    { gatewayId: 'other' },
    { sentAt: later(60001) },
    { sentAt: '2026-02-30T00:00:00.000Z' },
    { sentAt: time.replace(/\.\d+Z/, 'Z') },
    { states: [sensor, sensor] },
    { states: [missing] },
    { states: [...full, sensor] },
    ...[
      { deviceId: 'unknown' },
      { reachable: 0 },
      { humidityPct: 101 },
      { batteryPct: -1 },
      { observedAt: later(60001) },
      { extra: null },
      { temperatureC: '' },
    ].map((s) => ({ states: [{ ...sensor, ...s }] })),
    { states: [{ ...boiler, healthCode: 3 }] },
    { states: [{ ...thermostat, errorCode: 0.1 }] },
  ])
    assert.equal(validBatch({ ...batch, ...invalid }, Date.parse(time)), false);
});
test(
  'Heating API isolation, authentication, rate limit, atomic monotonic updates and rollback',
  { skip: process.env.TEST_PGLITE !== '1' },
  async (t) => {
    const db = new (require('@electric-sql/pglite').PGlite)();
    t.after(() => db.close());
    await db.exec(heatingSchema);
    await db.exec(heatingSchema);
    await db.exec(
      "INSERT INTO heating_gateways VALUES ('other','loki',now()); INSERT INTO heating_devices VALUES ('other','loki','x',now(),'{}');",
    );
    let broken = false,
      committed = false;
    t.mock.method(pool, 'query', (sql, args) => db.query(sql, args));
    t.mock.method(pool, 'connect', async () => ({
      release() {},
      async query(sql, args) {
        if (broken && sql.includes('INSERT INTO heating_devices')) throw Error('test');
        const result = await db.query(sql, args);
        if (sql === 'COMMIT') committed = true;
        return result;
      },
    }));
    process.env.JWT_SECRET = randomBytes(32).toString('hex');
    process.env.HEATING_SOURCE = 'loki';
    const token = (process.env.FAMILY_TELEMETRY_TOKEN = randomBytes(32).toString('base64url'));
    const cookie = 'family_session=' + generateSiteSessionToken('a');
    const server = express()
      .use('/h', heatingRouter())
      .use('/ha', allowHA, (_, r) => r.sendStatus(200))
      .listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    t.after(() => server.close());
    const url = 'http://127.0.0.1:' + server.address().port + '/h';
    const post = (body, key = token) =>
      fetch(url, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + key, 'Content-Type': 'application/json', cookie },
        body: JSON.stringify(body),
      });
    const read = async () => {
      const r = await fetch(url, { headers: { cookie } });
      assert.match(r.headers.get('cache-control'), /no-store/);
      return r.json();
    };
    assert.equal((await fetch(url, { method: 'POST', headers: { cookie } })).status, 401);
    assert.equal((await fetch(url, { headers: { authorization: 'Bearer ' + token } })).status, 401);
    for (const bad of [token + '=', token.slice(1), randomBytes(32).toString('base64url')])
      assert.equal((await post(batch, bad)).status, 401);
    assert.equal((await read()).sentAt, null);
    assert.equal((await post({ ...batch, states: [] })).status, 204);
    committed = false;
    const ok = await post(batch);
    assert.equal(ok.status, 204);
    assert.equal(await ok.text(), '');
    assert.ok(committed);
    assert.equal((await post(batch)).status, 204);
    const same = { ...sensor, humidityPct: 87 };
    await post({ ...batch, states: [same] });
    await post({ ...batch, sentAt: later(-200000), states: [{ ...same, observedAt: later(-200000) }] });
    const first = await read();
    assert.equal(first.sentAt, time);
    assert.equal(first.states.length, 3);
    assert.deepEqual(
      first.states.find((s) => s.deviceId === sensor.deviceId),
      sensor,
    );
    const next = {
      ...batch,
      sentAt: later(1000),
      states: [{ ...sensor, observedAt: later(1000), temperatureC: null }],
    };
    broken = true;
    assert.equal((await post(next)).status, 503);
    assert.equal((await read()).sentAt, time);
    broken = false;
    assert.equal((await post(next)).status, 204);
    const final = await read();
    assert.equal(final.states.length, 3);
    assert.equal(final.states.find((s) => s.deviceId === sensor.deviceId).temperatureC, null);
    assert.equal((await post({ ...batch, familyId: 'other' })).status, 422);
    assert.equal((await post({ ...batch, gatewayId: 'elsewhere' })).status, 403);
    assert.equal((await post({ text: 'a'.repeat(32768) })).status, 413);
    assert.equal((await post(batch)).status, 429);
    assert.equal((await fetch(url + 'a', { method: 'POST' })).status, 404);
    process.env.HEATING_SOURCE = 'homeassistant';
    assert.equal((await post(batch)).status, 503);
    assert.deepEqual(await read(), { source: 'homeassistant' });
    assert.equal((await fetch(url + 'a', { method: 'POST' })).status, 200);
  },
);
