const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const express = require('express');
const { Pool } = require('pg');
const { thermostatIds, heatingSync, heatingAction } = require('@family/shared');
const { pool } = require('../dist/db/pool');
const { controlSchema } = require('../dist/db/controlSchema');
const { synchronize, viewControl, enqueue, manualBlock, validPlan } = require('../dist/lib/heatingControl');
const { controlRouter } = require('../dist/routes/heatingControl');
const { heatingRouter } = require('../dist/routes/heating');
const { generateSiteSessionToken, generateParentToken } = require('../dist/middleware/auth');
const { hashPin } = require('../dist/lib/auth');
const iso = (n) => new Date(n).toISOString();
const start = Date.parse('2026-12-21T07:01:00.000Z');
let now = start;
const nextAt = iso(start + 3600000);
const snap = (delta = {}) => ({
  schemaVersion: 1,
  gatewayId: 'loki',
  sentAt: iso(now),
  revision: 0,
  plan: null,
  active: false,
  eveningExtension: false,
  writeEnabled: true,
  results: [],
  devices: thermostatIds.map((deviceId) => ({
    deviceId,
    observedAt: iso(now),
    nextAt,
    nextC: 21,
    targetC: 18,
    blocked: null,
    vacationBlocked: null,
    last: null,
    lastAt: null,
    lastKind: null,
    ownedUntil: null,
  })),
  ...delta,
});
const action = {
  type: 'setTarget',
  deviceId: 'thermostat_samu',
  expectedTargetC: 18,
  expectedNextAt: nextAt,
  expectedNextC: 21,
  expectedRevision: 0,
  targetC: 20.5,
};
const dates = { startDate: '2026-12-21', endDate: '2027-01-03' };
const vacation = { type: 'setVacation', ...dates, expectedRevision: 0 };
const result = (c, status, reason = null) => ({ commandId: c.commandId, status, at: iso(now), reason });
const secret = () => randomBytes(32).toString('base64url');

test('R2 strict device set, clocks, manual and vacation locks are independent', () => {
  const sample = snap(),
    d = sample.devices[0];
  assert.ok(heatingSync.safeParse(sample).success);
  assert.equal(heatingSync.safeParse({ ...sample, devices: sample.devices.slice(1) }).success, false);
  assert.equal(heatingSync.safeParse({ ...sample, eveningExtension: true }).success, false);
  assert.equal(heatingSync.safeParse({ ...sample, devices: sample.devices.map(() => d) }).success, false);
  assert.equal(
    heatingSync.safeParse({ ...sample, devices: [{ ...d, lastKind: undefined }, ...sample.devices.slice(1)] })
      .success,
    false,
  );
  const many = Array.from({ length: 2049 }, () => result({ commandId: randomUUID() }, 'pending'));
  assert.ok(!heatingSync.safeParse(snap({ results: many })).success);
  assert.ok(heatingSync.safeParse(snap({ results: many.slice(1), writeEnabled: false })).success);
  for (const targetC of [17.5, 23.5, 20.2, null])
    assert.ok(!heatingAction.safeParse({ ...action, targetC }).success);
  for (const patch of [
    { expectedNextC: undefined },
    { deviceId: 'buderus_km100' },
    { type: 'boost' },
    { familyId: 'foreign' },
  ])
    assert.ok(!heatingAction.safeParse({ ...action, ...patch }).success);
  for (const [gap, ok] of [
    [120000, false],
    [120001, true],
    [86400000, true],
    [86400001, false],
  ])
    assert.equal(manualBlock({ ...d, nextAt: iso(now + gap) }, now) === null, ok);
  assert.equal(manualBlock({ ...d, vacationBlocked: 'no_transition_proof' }, now), null);
  assert.ok(manualBlock({ ...d, blocked: 'future_reason' }, now));
  assert.ok(manualBlock({ ...d, last: 'pending' }, now));
  assert.equal(manualBlock(d, now + 90000), null);
  assert.ok(manualBlock(d, now + 90001));
});
test('Berlin calendar limits include weekends and DST changes without adding a clock hour', () => {
  for (const startDate of ['2027-03-01', '2027-10-01']) {
    for (const days of [89, 90])
      assert.equal(
        validPlan({ startDate, endDate: iso(Date.parse(startDate) + days * 86400000).slice(0, 10) }),
        days === 89,
      );
  }
  assert.equal(heatingAction.safeParse({ ...vacation, endDate: '2027-02-29' }).success, false);
});
const embedded = process.env.TEST_PGLITE === '1';
test(
  'Isolated control queue and HTTP contract',
  { skip: !embedded && !process.env.TEST_HEATING_PG_URL },
  async (t) => {
    let query, db;
    let simulatedPermission = true;
    if (embedded) {
      const local = new (require('./database.cjs').PGlite)();
      t.after(() => local.close());
      query = async (sql, args) => {
        const result = await local.query(sql, args);
        return { ...result, rowCount: result.rows.length };
      };
      t.mock.method(pool, 'connect', async () => ({ query, release() {} }));
      t.mock.method(pool, 'query', query);
      await local.exec(require('../dist/db/heatingSchema').heatingSchema + controlSchema);
      t.mock.method(require('../dist/lib/heatingPolicy'), 'writing', () => simulatedPermission);
    } else {
      const connectionString = process.env.TEST_HEATING_PG_URL;
      assert.equal(new URL(connectionString).hostname, '127.0.0.1');
      db = new Pool({ connectionString });
      const ns = 'test_heating_' + randomBytes(8).toString('hex');
      await db.query('CREATE SCHEMA ' + ns);
      const connect = async () => {
        const c = await db.connect();
        await c.query('SET search_path TO ' + ns);
        return c;
      };
      query = async (...args) => {
        const c = await connect();
        try {
          return await c.query(...args);
        } finally {
          c.release();
        }
      };
      t.mock.method(pool, 'connect', connect);
      t.mock.method(pool, 'query', query);
      t.after(async () => {
        await db.query('DROP SCHEMA ' + ns + ' CASCADE');
        await db.end();
      });
      await query(require('../dist/db/heatingSchema').heatingSchema);
      await query(controlSchema);
      await query(require('../dist/db/heatingSchema').heatingSchema);
      await query(controlSchema);
    }
    const parent = randomUUID(),
      child = randomUUID();
    await query('CREATE TABLE users(id uuid PRIMARY KEY,role text,pin text)');
    await query("INSERT INTO users VALUES($1,'parent',$2),($3,'child',null)", [
      parent,
      await hashPin('4387'),
      child,
    ]);
    const token = secret(),
      telemetry = secret();
    // Operator release file (family-heating on Sleipnir), here in a temporary directory.
    const releaseDir = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'release-'));
    t.after(() => require('node:fs').rmSync(releaseDir, { recursive: true, force: true }));
    const releaseFile = releaseDir + '/heating-mode';
    require('node:fs').writeFileSync(releaseFile, 'released\n');
    Object.assign(process.env, {
      JWT_SECRET: secret(),
      HEATING_SOURCE: 'loki',
      HEATING_CONTROL_ENABLED: 'true',
      HEATING_CONTROL_P0: 'false',
      HEATING_CONTROL_WRITE: embedded ? 'false' : 'true',
      HEATING_CONTROL_RELEASE: embedded ? 'disabled' : 'approved',
      HEATING_RELEASE_FILE: releaseFile,
      FAMILY_TELEMETRY_TOKEN: telemetry,
      FAMILY_HEATING_CONTROL_TOKEN: token,
      ADMIN_PIN: '5830',
    });
    t.mock.method(Date, 'now', () => now);
    const reset = async () => {
      now = start;
      await query('TRUNCATE heating_control,heating_commands');
      await synchronize(snap());
    };
    const add = (a = action, k = randomUUID()) => enqueue(parent, k, a, now + 120000);
    const step = (ms, patch = {}) => {
      now += ms;
      return synchronize(snap(patch));
    };
    if (!embedded)
      await t.test(
        'Competing parents, action replay, duplicate sync, lost response, pending past TTL, late confirmation',
        async () => {
          await reset();
          const key = randomUUID();
          const answers = await Promise.allSettled([add(action, key), add(vacation)]);
          assert.equal(answers.filter((x) => x.status === 'fulfilled').length, 1);
          const win = answers[0].status === 'fulfilled';
          if (!win) {
            await reset();
            await add(action, key);
          }
          assert.equal((await add(action, key)).status, 'queued');
          await assert.rejects(add(vacation, key), { status: 409 });
          const c = await step(15000);
          assert.equal(c.expectedNextC, 21);
          assert.equal(await synchronize(snap()), null);
          assert.deepEqual(await step(15000), c);
          await step(15000, { results: [result(c, 'pending')] });
          assert.equal(await step(100000), null);
          assert.equal((await viewControl()).latest.status, 'pending');
          await assert.rejects(add(), { status: 409 });
          const confirmed = result(c, 'confirmed');
          await step(10000, { results: [confirmed] });
          assert.equal((await viewControl()).latest.status, 'confirmed');
          await step(1000, { results: [confirmed] });
          assert.equal((await viewControl()).blocked, null);
          await step(1000, { results: [result(c, 'rejected', 'busy')] });
          assert.equal((await viewControl()).blocked, 'journal_conflict');
          assert.equal((await viewControl()).latest.status, 'confirmed');
        },
      );
    await t.test(
      '30s reserve, stale observation, expired vs unresolved, 24h outage and late proof',
      async () => {
        await reset();
        await add();
        const c = await step(45000);
        assert.ok(c);
        assert.equal(await step(45000), null);
        now += 86400001;
        assert.equal((await viewControl()).latest.status, 'unresolved');
        await step(1, { results: [{ ...result(c, 'confirmed', 'already_set'), at: iso(start + 70000) }] });
        assert.equal((await viewControl()).latest.status, 'confirmed');
        await reset();
        await add();
        assert.equal(await step(60000), null);
        now += 60000;
        assert.equal((await viewControl()).latest.status, 'expired');
        await reset();
        await add();
        const s = snap();
        s.devices.find((x) => x.deviceId === action.deviceId).nextC = 20;
        assert.equal(await step(1, { devices: s.devices }), null);
        assert.equal((await viewControl()).latest.status, 'changed');
      },
    );
    await t.test('Lost answer, reopened form and reloaded page never produce a second order', async () => {
      await reset();
      const rows = async () => (await query('SELECT count(*)::int AS n FROM heating_commands')).rows[0].n;
      const first = randomUUID();
      assert.equal((await add(action, first)).status, 'queued');
      // Lost answer: the browser repeats the very same request (same approval key).
      assert.equal((await add(action, first)).status, 'queued');
      assert.equal(await rows(), 1);
      // Reopened form or reloaded page: a new approval key, same content, while the order is open.
      const again = async (expected) => {
        await assert.rejects(add(action, randomUUID()), { status: 409, message: 'busy' });
        const view = await viewControl();
        assert.equal(view.blocked, 'busy');
        assert.equal(view.latest.status, expected);
      };
      await again('queued');
      const c0 = await step(15000);
      assert.ok(c0, 'order offered');
      await again('offered');
      await step(1000, { results: [result(c0, 'pending')] });
      await again('pending');
      assert.equal(await rows(), 1);
      // Outcome never arrives: still blocked as unresolved, not silently retried.
      now += 86400000;
      assert.equal((await viewControl()).latest.status, 'unresolved');
      await synchronize(snap());
      await assert.rejects(add(action, randomUUID()), { status: 409 });
      assert.equal(await rows(), 1);
      // Confirmed: the same order with a new key no longer matches the device and is refused.
      await reset();
      await add(action, randomUUID());
      const c = await step(15000);
      const s = snap();
      s.devices.find((x) => x.deviceId === action.deviceId).targetC = action.targetC;
      await step(15000, { devices: s.devices, results: [result(c, 'confirmed')] });
      assert.equal((await viewControl()).latest.status, 'confirmed');
      now += 61000;
      await synchronize(snap({ devices: s.devices }));
      await assert.rejects(add(action, randomUUID()), { status: 409, message: 'state_conflict' });
      assert.equal(await rows(), 1);
    });
    await t.test('Plan, partial ownership, cancellation and pending restoration', async () => {
      await reset();
      await add(vacation);
      const c = await step(15000);
      const s = snap();
      s.devices[0].ownedUntil = nextAt;
      s.devices[1].vacationBlocked = 'window_missed';
      const stored = result(c, 'stored');
      await step(15000, { revision: 1, plan: dates, active: true, devices: s.devices, results: [stored] });
      assert.equal((await viewControl()).latest.status, 'stored');
      const stop = { type: 'cancelVacation', expectedRevision: 1 };
      await assert.rejects(add(stop), { status: 429 });
      now += 30000;
      await add(stop);
      const cancel = await step(15000, { revision: 1, plan: dates, active: true, results: [stored] });
      assert.equal(cancel.type, 'cancelVacation');
      const d = snap().devices;
      Object.assign(d[0], { blocked: 'busy', lastKind: 'restore', last: 'pending', lastAt: iso(now) });
      await step(15000, { revision: 2, devices: d, results: [stored, result(cancel, 'stored')] });
      const view = await viewControl();
      assert.equal(view.snapshot.plan, null);
      assert.equal(view.latest.status, 'stored');
      assert.equal(view.snapshot.devices[0].last, 'pending');
      await step(10, { revision: 1 });
      assert.equal((await viewControl()).blocked, 'revision_conflict');
    });
    await t.test(
      'Unknown journal rows quarantine output without dropping known results or creating fake commands',
      async () => {
        await reset();
        await add();
        const c = await step(15000);
        assert.equal(
          await step(1000, {
            results: [result({ commandId: randomUUID() }, 'confirmed'), result(c, 'overridden')],
          }),
          null,
        );
        const view = await viewControl();
        assert.equal(view.blocked, 'unknown_command');
        assert.equal(view.latest.status, 'overridden');
        assert.equal((await query('SELECT * FROM heating_commands')).rowCount, 1);
        await reset();
        await add(vacation);
        const v = await step(1000);
        await step(1, { results: [result(v, 'stored')] });
        assert.equal((await viewControl()).blocked, 'journal_conflict');
      },
    );
    await t.test(
      'Identical/reordered snapshots, clock drift, same revision, disabled sender, receipt age',
      async () => {
        await reset();
        const saved = snap();
        now += 60000;
        assert.equal(await synchronize(saved), null);
        assert.equal((await viewControl()).blocked, 'sync_stale');
        await assert.rejects(synchronize({ ...saved, writeEnabled: false }), { status: 409 });
        await assert.rejects(synchronize({ ...saved, sentAt: iso(start - 1) }), { status: 409 });
        await assert.rejects(synchronize(snap({ sentAt: iso(now + 5001) })), { status: 400 });
        await step(1, { writeEnabled: false });
        await assert.rejects(add(), { status: 409 });
        await step(1, { plan: dates, active: true });
        assert.equal((await viewControl()).blocked, 'revision_conflict');
      },
    );
    if (!embedded)
      await t.test('Restart, disabled delivery, journal order, equal times and atomic rollback', async () => {
        await reset();
        await add();
        process.env.HEATING_CONTROL_WRITE = 'false';
        assert.equal(await step(1000), null);
        process.env.HEATING_CONTROL_WRITE = 'true';
        const c = await step(1000);
        await db.end();
        db = new Pool({ connectionString: process.env.TEST_HEATING_PG_URL });
        assert.deepEqual(await step(15000), c);
        const proof = result(c, 'pending');
        await step(1000, { results: [proof] });
        await step(1000, { results: [{ ...proof, status: 'confirmed' }] });
        assert.equal((await viewControl()).blocked, 'journal_conflict');
        await reset();
        await add();
        const other = await step(1000);
        const earlier = result(other, 'pending');
        now += 2000;
        const done = result(other, 'confirmed');
        await query(
          'ALTER TABLE heating_control ADD CONSTRAINT force_failure CHECK(received_at IS NULL) NOT VALID',
        );
        await assert.rejects(step(1000, { results: [done] }), { code: '23514' });
        await query('ALTER TABLE heating_control DROP CONSTRAINT force_failure');
        assert.equal((await viewControl()).latest.status, 'offered');
        await step(1000, { results: [done] });
        await step(1000, { results: [earlier] });
        assert.equal((await viewControl()).latest.status, 'confirmed');
        assert.equal((await viewControl()).blocked, null);
        await step(1000, { results: [result(other, 'uncertain')] });
        assert.equal((await viewControl()).blocked, 'journal_conflict');
      });
    await t.test('Roles, emergency locks and stale orders (C2, D2), system events', async () => {
      const rows = async () => (await query('SELECT count(*)::int AS n FROM heating_commands')).rows[0].n;
      const lock = (on) => {
        if (embedded) simulatedPermission = !on;
        else process.env.HEATING_CONTROL_WRITE = on ? 'false' : 'true';
      };
      // Every family member may change a room for a while; only a parent may plan a vacation.
      await reset();
      assert.equal((await enqueue(child, randomUUID(), action, now + 120000)).status, 'queued');
      await reset();
      await assert.rejects(enqueue(child, randomUUID(), vacation, now + 120000), { status: 403, message: 'parent' });
      await assert.rejects(enqueue(randomUUID(), randomUUID(), action, now + 120000), { status: 403, message: 'member' });
      assert.equal(await rows(), 0);
      // C2: queued, then Sleipnir is locked before Loki fetches it, released again after the TTL.
      await reset();
      await add();
      lock(true);
      assert.equal(await step(15000), null);
      await assert.rejects(add(action, randomUUID()), { status: 403, message: 'disabled' });
      now += 100000;
      lock(false);
      // Released 116 s after the order: less than the 30 s reserve left, so it is never offered.
      assert.equal(await step(1000), null);
      const held = (await query('SELECT status, offered_at FROM heating_commands')).rows;
      assert.deepEqual(held.map((r) => [r.status, r.offered_at]), [['queued', null]]);
      assert.equal(await step(5000), null);
      const c2 = (await query('SELECT status, offered_at FROM heating_commands')).rows;
      assert.deepEqual(c2.map((r) => [r.status, r.offered_at]), [['expired', null]]);
      assert.equal((await viewControl()).latest.status, 'expired');
      // D2: Loki reports writeEnabled=false (its own lock): the app shows the lock, nothing is queued.
      await reset();
      await step(1000, { writeEnabled: false });
      assert.equal((await viewControl()).blocked, 'disabled');
      await assert.rejects(add(), { status: 409, message: 'disabled' });
      assert.equal(await rows(), 0);
      // System events are logged once, after the commit, and never become orders.
      await reset();
      const logged = [];
      const keep = console.info;
      console.info = (...args) => (args[0] === '[heating] event' ? logged.push(JSON.parse(args[1])) : keep(...args));
      t.after(() => (console.info = keep));
      const at = now + 1000;
      const ev = {
        id: 'restored:thermostat_samu:' + at,
        at: iso(at),
        deviceId: 'thermostat_samu',
        commandId: randomUUID(),
        kind: 'manual',
        type: 'restored',
        targetC: 20.5,
        programC: 18,
      };
      await step(1000, { events: [ev] });
      await step(1000, { events: [ev] });
      await step(1000, { events: [] });
      console.info = keep;
      assert.deepEqual(logged, [{ ...ev, source: 'loki' }]);
      assert.equal(await rows(), 0);
      await assert.rejects(step(1000, { events: [{ ...ev, at: iso(now + 7000) }] }), { status: 400 });
      assert.equal(heatingSync.safeParse(snap({ events: [ev, ev] })).success, false);
      assert.equal(heatingSync.safeParse(snap({ events: [{ ...ev, type: 'boost' }] })).success, false);
    });
    await t.test(
      'HTTP auth, impersonation, origin, CSRF, action-bound approval, 512 KiB, rate limits and v1 separation',
      async () => {
        await reset();
        now += 1;
        const server = express()
          .use('/api/smarthome/v1/heating', heatingRouter())
          .use('/api', controlRouter())
          .listen(0, '127.0.0.1');
        await new Promise((resolve) => server.once('listening', resolve));
        t.after(() => server.close());
        const base = 'http://127.0.0.1:' + server.address().port + '/api/';
        const cookie = 'family_session=' + generateSiteSessionToken(parent),
          kid = 'family_session=' + generateSiteSessionToken(child);
        const get = (cookie) => fetch(base + 'heating/control', { headers: { cookie } });
        const post = (path, b, h) =>
          fetch(base + path, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...h },
            body: JSON.stringify(b),
          });
        const sync = (k = token, b = snap()) =>
          post('smarthome/v2/heating/sync', b, { authorization: 'Bearer ' + k });
        assert.equal((await get('')).status, 401);
        const kidView = await (await get(kid)).json();
        assert.ok(kidView.approval, 'children may change a room for a while');
        assert.equal(kidView.canPlan, false);
        assert.equal(kidView.rules.maxC, 23);
        assert.equal((await sync(telemetry)).status, 401);
        assert.equal((await sync(generateParentToken(parent))).status, 401);
        assert.equal(
          (await post('smarthome/v1/heating', {}, { authorization: 'Bearer ' + token })).status,
          401,
        );
        process.env.FAMILY_HEATING_CONTROL_TOKEN = telemetry;
        assert.equal((await sync(telemetry)).status, 503);
        process.env.FAMILY_HEATING_CONTROL_TOKEN = token;
        process.env.HEATING_CONTROL_ENABLED = 'false';
        assert.equal((await get(cookie)).status, 204);
        process.env.HEATING_CONTROL_ENABLED = 'true';
        if (embedded) simulatedPermission = false;
        else process.env.HEATING_CONTROL_WRITE = 'false';
        assert.equal((await (await get(cookie)).json()).approval, null);
        if (embedded) simulatedPermission = true;
        else process.env.HEATING_CONTROL_WRITE = 'true';
        const { approval } = await (await get(cookie)).json();
        const submit = (pin, h = {}, a = action) =>
          post(
            'heating/commands',
            { pin, action: a },
            {
              cookie,
              origin: 'https://family.skords.de',
              'idempotency-key': approval.key,
              'x-heating-csrf': approval.proof,
              'x-approval-until': String(approval.until),
              ...h,
            },
          );
        const audit = [];
        const keep = { warn: console.warn, info: console.info };
        console.warn = console.info = (...args) => {
          if (args[0] === '[heating] command') audit.push(args[1]);
          else keep.warn(...args);
        };
        t.after(() => Object.assign(console, keep));
        const rows = async () => (await query('SELECT count(*)::int AS n FROM heating_commands')).rows[0].n;
        const send = (b, h = {}) =>
          post('heating/commands', b, {
            cookie,
            origin: 'https://family.skords.de',
            'idempotency-key': approval.key,
            'x-heating-csrf': approval.proof,
            'x-approval-until': String(approval.until),
            ...h,
          });
        // E: Sleipnir locked. Refused before anything else, logged, nothing stored.
        if (embedded) simulatedPermission = false;
        else process.env.HEATING_CONTROL_WRITE = 'false';
        const off = await send({ action });
        assert.equal(off.status, 403);
        assert.deepEqual(await off.json(), { error: 'disabled' });
        assert.equal(await rows(), 0);
        if (embedded) simulatedPermission = true;
        else process.env.HEATING_CONTROL_WRITE = 'true';
        assert.equal((await submit('4387', { origin: 'https://invalid.example' })).status, 403);
        assert.equal((await submit('4387', { 'x-heating-csrf': 'forged-proof' })).status, 403);
        assert.equal((await submit('4387', { cookie: kid })).status, 403);
        assert.equal((await send({ action, pin: '4387', extra: 1 })).status, 400);
        assert.equal((await send({ action: { ...action, targetC: 23.5 } })).status, 400);
        // Vacation plans: PIN required, parent context required, wrong PIN refused.
        assert.equal((await send({ action: vacation })).status, 400);
        assert.equal((await submit('5830', {}, vacation)).status, 403);
        const kidPlan = await post(
          'heating/commands',
          { action: vacation, pin: '4387' },
          {
            cookie: kid,
            origin: 'https://family.skords.de',
            'idempotency-key': kidView.approval.key,
            'x-heating-csrf': kidView.approval.proof,
            'x-approval-until': String(kidView.approval.until),
          },
        );
        assert.equal(kidPlan.status, 403);
        assert.equal(await rows(), 0);
        // A temporary change needs no PIN at all.
        assert.equal((await send({ action })).status, 202);
        assert.equal((await submit('4387', {}, vacation)).status, 409);
        assert.equal(await rows(), 1);
        now += 1000;
        const heartbeat = { schemaVersion: 1, gatewayId: 'loki', sentAt: iso(now), states: [] };
        const v1 = 'smarthome/v1/heating';
        assert.equal((await post(v1, heartbeat, { authorization: 'Bearer ' + telemetry })).status, 204);
        const dispatch = await (await sync()).json();
        assert.ok(dispatch.command.commandId);
        const reading = await fetch(base + v1, { headers: { cookie } });
        assert.equal(reading.status, 200);
        const body = await reading.json();
        assert.equal(body.sentAt, heartbeat.sentAt);
        assert.deepEqual(body.states, []);
        assert.equal(body.command, undefined);
        assert.deepEqual(await (await sync()).json(), { schemaVersion: 1, gatewayId: 'loki', command: null });
        assert.equal((await sync(token, { text: 'ü'.repeat(262144) })).status, 413);
        assert.equal(
          (
            await fetch(base + 'smarthome/v2/heating/sync', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
              body: JSON.stringify(snap()).padEnd(524288),
            })
          ).status,
          200,
        );
        for (let i = 0; i < 6; i++) assert.equal((await sync()).status, 200);
        assert.equal((await sync()).status, 429);
        for (let i = 0; i < 8; i++) assert.equal((await submit('5830', {}, vacation)).status, 403);
        assert.equal((await submit('4387', {}, vacation)).status, 429);
        now += 120001;
        assert.equal((await submit('4387')).status, 403);
        Object.assign(console, keep);
        // Every attempt leaves one traceable line, and none carries a secret.
        const lines = audit.map((l) => JSON.parse(l));
        const reasons = lines.map((l) => l.status + ':' + l.reason);
        for (const r of ['403:disabled', '403:origin', '403:approval', '403:not_interactive', '400:invalid_body', '400:invalid_action', '403:parent', '202:queued', '409:idempotency_conflict', '429:rate_limit'])
          assert.ok(reasons.includes(r), r + ' missing in ' + reasons.join(','));
        assert.equal(reasons.at(-1), '403:approval_expired');
        assert.equal(lines.filter((l) => l.outcome === 'accepted').length, 1);
        assert.ok(lines.every((l) => typeof l.at === 'string'));
        assert.deepEqual(Object.keys(lines.find((l) => l.status === 202).action).sort(), Object.keys(action).filter((k) => !['expectedNextC', 'expectedNextAt'].includes(k)).sort());
        const text = audit.join('\n');
        for (const secret of ['4387', '5830', approval.proof, approval.key, cookie.split('=')[1], 'forged-proof'])
          assert.ok(!text.includes(secret), 'audit log leaks ' + secret.slice(0, 4));
      },
    );
  },
);
