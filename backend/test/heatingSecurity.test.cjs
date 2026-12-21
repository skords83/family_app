'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { randomBytes, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { configureHttp, proxyPolicy } = require('../dist/lib/httpPolicy');
const { thermostatIds } = require('@family/shared');
const { controlRouter } = require('../dist/routes/heatingControl');
const { pool } = require('../dist/db/pool');
const { controlSchema } = require('../dist/db/controlSchema');
const { generateSiteSessionToken } = require('../dist/middleware/auth');
const { authRouter } = require('../dist/routes/auth');
const secret = () => randomBytes(32).toString('base64url');
async function open(t, app) {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return 'http://127.0.0.1:' + server.address().port;
}
test('Only immediate configured Traefik peer can supply forwarding metadata', async (t) => {
  assert.throws(() => proxyPolicy('10.0.0.0/8'));
  assert.throws(() => proxyPolicy('1'));
  assert.equal(proxyPolicy('10.1.1.7')('::ffff:10.1.1.7', 0), true);
  assert.equal(proxyPolicy('10.1.1.7')('10.1.1.7', 1), false);
  for (const trusted of [true, false]) {
    const app = express();
    configureHttp(app, trusted ? '127.0.0.1' : '192.0.2.11');
    app.get('/ip', (req, res) => res.json({ ip: req.ip, forward: req.get('x-forwarded-uri') ?? null }));
    app.use('/api/auth', authRouter);
    const base = await open(t, app);
    const headers = {
      'X-Forwarded-For': '192.0.2.113, 192.0.2.114',
      'X-Forwarded-Uri': '/private',
      'X-Forwarded-Host': 'invalid.example',
      'X-Forwarded-Proto': 'http',
    };
    const r = await fetch(base + '/ip', { headers });
    assert.deepEqual(
      await r.json(),
      trusted ? { ip: '192.0.2.114', forward: '/private' } : { ip: '127.0.0.1', forward: null },
    );
    const a = await fetch(base + '/api/auth/verify', { headers, redirect: 'manual' });
    assert.equal(a.status, trusted ? 302 : 403);
    assert.equal(a.headers.get('location'), trusted ? 'https://family.skords.de/login' : null);
  }
});
test('P0 admission, immutable history, bounded parser and null command', async (t) => {
  if (process.env.TEST_PGLITE !== '1') return t.skip('requires TEST_PGLITE=1');
  const db = new (require('@electric-sql/pglite').PGlite)();
  t.after(() => db.close());
  await db.exec(controlSchema + 'CREATE TABLE users(id uuid PRIMARY KEY,role text);');
  const actor = randomUUID();
  await db.query("INSERT INTO users VALUES ($1,'parent')", [actor]);
  t.mock.method(pool, 'connect', async () => ({ query: db.query.bind(db), release() {} }));
  t.mock.method(pool, 'query', db.query.bind(db));
  const token = secret(),
    v1 = secret();
  Object.assign(process.env, {
    HEATING_CONTROL_ENABLED: 'true',
    HEATING_CONTROL_P0: 'true',
    HEATING_CONTROL_WRITE: 'false',
    HEATING_SOURCE: 'loki',
    JWT_SECRET: secret(),
    FAMILY_TELEMETRY_TOKEN: v1,
    FAMILY_HEATING_CONTROL_TOKEN: token,
  });
  const app = express();
  configureHttp(app, '127.0.0.1');
  app.use('/api', controlRouter());
  const base = await open(t, app);
  const cookie = 'family_session=' + generateSiteSessionToken(actor);
  const post = (body, extra = {}, url = '/api/smarthome/v2/heating/sync') =>
    fetch(base + url, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', ...extra },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  let ms = Date.now() - 4000;
  const snap = () => {
    const sentAt = new Date(++ms).toISOString();
    return {
      schemaVersion: 1,
      gatewayId: 'loki',
      sentAt,
      revision: 0,
      plan: null,
      active: false,
      eveningExtension: false,
      writeEnabled: false,
      results: [],
      devices: thermostatIds.map((deviceId) => ({
        deviceId,
        observedAt: sentAt,
        targetC: 18,
        nextAt: null,
        nextC: null,
        blocked: 'unverified',
        vacationBlocked: null,
        last: null,
        lastKind: null,
        lastAt: null,
        ownedUntil: null,
      })),
    };
  };
  const preflight = async () =>
    (
      await db.exec(
        require('node:fs').readFileSync(
          require('node:path').resolve(__dirname, '../p0-preflight.sql'),
          'utf8',
        ),
      )
    ).find((r) => r.rows?.length).rows[0];
  assert.equal((await preflight()).initial_scope, 'EMPTY');
  const first = snap();
  assert.equal((await post(first, { authorization: 'Bearer ' + v1 })).status, 401);
  assert.equal((await post(first, { 'content-encoding': 'gzip' })).status, 415);
  assert.equal((await post(JSON.stringify(first).padEnd(16385))).status, 413);
  assert.equal((await post({ ...first, results: [{}] })).status, 400);
  assert.equal((await post({ ...first, writeEnabled: true })).status, 400);
  assert.equal((await post({ ...first, revision: 1 })).status, 400);
  assert.equal((await post({ ...first, devices: [] })).status, 400);
  assert.equal((await db.query('SELECT * FROM heating_control')).rows.length, 0);
  for (const f of [JSON.stringify(first).padEnd(16384), first, snap()]) {
    const r = await post(f);
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { schemaVersion: 1, gatewayId: 'loki', command: null });
  }
  assert.equal((await preflight()).initial_scope, 'STOP_HISTORY');
  const view = await fetch(base + '/api/heating/control', { headers: { cookie } });
  assert.equal(view.status, 200);
  assert.equal((await view.json()).approval, null);
  assert.equal((await post({}, { cookie }, '/api/heating/commands')).status, 403);
  await db.query("UPDATE heating_control SET journal_hash='different'");
  assert.equal((await post(snap())).status, 409);
  assert.equal((await post(snap())).status, 429);
  assert.equal(
    (await db.query('SELECT journal_hash FROM heating_control')).rows[0].journal_hash,
    'different',
  );
  assert.equal((await db.query('SELECT * FROM heating_commands')).rows.length, 0);
  const { synchronize } = require('../dist/lib/heatingControl');
  await db.query(
    "UPDATE heating_control SET snapshot=null,received_at=null,journal_hash=null,conflict='unknown_command'",
  );
  await assert.rejects(synchronize(snap()), { status: 409 });
  await db.query('UPDATE heating_control SET conflict=null');
  await db.query(
    "INSERT INTO heating_commands VALUES ($1,'local:loki',$2,$3,'{}',now(),now(),null,'stored',null)",
    [randomUUID(), actor, randomUUID()],
  );
  await assert.rejects(synchronize(snap()), { status: 409 });
  assert.equal((await db.query('SELECT status FROM heating_commands')).rows[0].status, 'stored');
});
