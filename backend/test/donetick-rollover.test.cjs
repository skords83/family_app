const test = require('node:test');
const assert = require('node:assert/strict');
const { planStep, forecast, skipStep } = require('../dist/lib/donetickRollover');
const kids = new Set([2, 3, 4, 7]);
const raw = {
  id: 1,
  name: 'Bett richten',
  points: 0,
  isRolling: false,
  isActive: true,
  assignedTo: 2,
  assignStrategy: 'keep_last_assigned',
  status: 0,
  frequency: 1,
  frequencyType: 'daily',
  syncVersion: 1,
  requireApproval: false,
  frequencyMetadata: { timezone: 'Europe/Berlin' },
  nextDueDate: '2026-12-17T09:00:00+01:00',
};
const dishwasher = {
  ...raw,
  id: 2,
  points: 5,
  name: 'Geschirrspüler ausräumen',
  assignedTo: 3,
  assignStrategy: 'round_robin',
  assignmentRotation: { mode: 'default', order: [2, 3, 4, 7] },
  requireApproval: true,
};
const bag = {
  ...raw,
  id: 3,
  name: 'Schulranzen packen',
  frequencyType: 'days_of_the_week',
  frequencyMetadata: {
    timezone: 'Europe/Berlin',
    weekPattern: 'every_week',
    days: ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday'],
  },
};
test('Berlin wall clock and school schedules survive summer time, winter time and weekends', () => {
  const next = (nextDueDate) => planStep({ ...raw, nextDueDate }, kids)?.next;
  assert.equal(next('2026-03-28T09:00:00+01:00'), '2026-03-29T07:00:00.000Z');
  assert.equal(next('2026-10-24T09:00:00+02:00'), '2026-10-25T08:00:00.000Z');
  assert.equal(next('2026-10-24T02:30:00+02:00'), undefined);
  assert.equal(planStep(bag, kids).next, '2026-12-20T08:00:00.000Z');
  assert.equal(
    planStep(
      {
        ...bag,
        name: 'Hausaufgaben',
        nextDueDate: '2026-12-18T23:59:59+01:00',
        frequencyMetadata: {
          ...bag.frequencyMetadata,
          days: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'],
        },
      },
      kids,
    ).next,
    '2026-12-21T22:59:59.000Z',
  );
});
test('Non-routines stay open, no writes before midnight or during approval', async () => {
  for (const name of [
    'Zimmer aufräumen',
    'Bett ab- und beziehen',
    'Zimmermüll leeren',
    'Geige üben',
    'Unbekannt',
  ])
    assert.equal(planStep({ ...raw, name }, kids), undefined);
  assert.equal(planStep({ ...raw, points: 1 }, kids), undefined);
  assert.equal(planStep(dishwasher, new Set([3, 4])), undefined);
  for (const status of [0, 1, 2, 3]) {
    const step = planStep({ ...raw, status }, kids);
    await assert.rejects(
      skipStep(
        step,
        'https://example.org',
        'key',
        new Date(status ? '2026-12-17T23:01Z' : '2026-12-17T22:59Z'),
        () => assert.fail(),
      ),
      /offen/,
    );
  }
  assert.deepEqual(forecast(planStep(dishwasher, kids), dishwasher, kids, '2026-12-20'), {
    count: 3,
    owner: 2,
    date: '2026-12-20',
  });
});
test(
  'Parent preview, activation, skipped rotations, duplicate runs, timeout and shutdown',
  { skip: process.env.TEST_PGLITE !== '1' },
  async (t) => {
    const { PGlite } = require('@electric-sql/pglite');
    const db = new PGlite();
    await db.exec(require('../dist/db/support').supportSchema);
    t.after(() => db.close());
    const { pool } = require('../dist/db/pool');
    t.mock.method(pool, 'query', (sql, args) => db.query(sql, args));
    const { rolloverSchema, rolloverRouter, runRollover } = require('../dist/jobs/donetickRollover');
    const { generateParentToken } = require('../dist/middleware/auth');
    await db.exec(rolloverSchema);
    await db.exec(
      "CREATE TABLE users(id text,name text,role text);INSERT INTO users VALUES ('a','A','child'),('b','B','child'),('c','C','child'),('d','D','child')",
    );
    Object.assign(process.env, {
      DONETICK_ENABLED: 'true',
      DONETICK_URL: 'https://example.org',
      DONETICK_API_TOKEN: 'read',
      DONETICK_WRITE_TOKEN: 'write',
      DONETICK_USER_MAP: '2=a,3=b,4=c,7=d',
      JWT_SECRET: 'test',
    });
    const express = require('express');
    const server = express().use(express.json()).use(rolloverRouter).listen(0, '127.0.0.1');
    t.after(() => server.close());
    await new Promise((resolve) => server.once('listening', resolve));
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-17T23:01Z') });
    const http = global.fetch;
    const url = 'http://127.0.0.1:' + server.address().port + '/';
    const call = (body) =>
      http(url, {
        method: body ? 'POST' : 'GET',
        headers: {
          authorization: 'Bearer ' + generateParentToken('test'),
          'Content-Type': 'application/json',
          'X-Family-Action': '1',
        },
        body: body && JSON.stringify(body),
      });
    let posts = [],
      drop = false;
    const rows = [
      { ...raw },
      { ...dishwasher },
      { ...bag },
      { ...raw, id: 4, status: 3 },
      { ...raw, id: 5, name: 'Zimmer aufräumen' },
    ];
    t.mock.method(global, 'fetch', async (path, options) => {
      if (path.endsWith('/members'))
        return Response.json({ res: [...kids].map((userId) => ({ userId, username: 'Test' + userId })) });
      if (path.endsWith('/chores/')) return Response.json({ res: rows });
      assert.equal(options.method, 'POST');
      assert.equal(options.headers.secretkey, 'write');
      assert.equal(options.redirect, 'error');
      const id = Number(path.match(/chores\/(\d+)\/skip$/)[1]);
      posts.push(id);
      if (drop) throw Error('offline');
      const row = rows.find((x) => x.id === id);
      const { actionOptions: a } = JSON.parse(options.body);
      assert.equal(a.syncVersion, row.syncVersion);
      row.syncVersion++;
      row.nextDueDate = a.nextDueDate;
      if (id === 2) row.assignedTo = { 3: 4, 4: 7, 7: 2, 2: 3 }[row.assignedTo];
      return Response.json({ res: row });
    });
    assert.equal((await http(url)).status, 401);
    const preview = await (await call()).json();
    assert.equal(preview.enabled, false);
    assert.equal(preview.eligible, 4);
    assert.equal(preview.overdue.filter((r) => r.next).length, 3);
    assert.equal((await call({ enabled: true, fingerprint: 'old' })).status, 409);
    await runRollover();
    assert.deepEqual(posts, []);
    assert.equal((await call({ enabled: true, fingerprint: preview.fingerprint })).status, 204);
    assert.deepEqual(posts, [1, 2, 3]);
    assert.equal(rows[1].assignedTo, 4);
    await runRollover();
    assert.deepEqual(posts, [1, 2, 3]);
    t.mock.timers.tick(2 * 86400000);
    await Promise.all([runRollover(), runRollover()]);
    assert.deepEqual(posts, [1, 2, 3, 1, 1, 2, 2]);
    assert.equal(rows[1].assignedTo, 2);
    rows.push({ ...bag, name: 'Geige üben', points: 3, id: 8, assignedTo: 2,
      nextDueDate: '2026-12-18T18:00:00+01:00', frequencyMetadata: {...bag.frequencyMetadata,days:['wednesday','friday','sunday']} });
    await runRollover();
    assert.ok(!posts.includes(8));
    await db.exec("INSERT INTO family_absences(child,day,mode,period) VALUES ('a','2026-12-18','sick',gen_random_uuid())");
    await runRollover();
    assert.equal(posts.at(-1),8);
    assert.equal(rows.at(-1).nextDueDate,'2026-12-20T17:00:00.000Z');
    drop = true;
    t.mock.timers.tick(86400000);
    await runRollover();
    await runRollover();
    assert.equal(posts.filter((id) => id === 1).length, 4);
    assert.equal((await call({ enabled: false })).status, 204);
    const before = posts.length;
    await runRollover();
    assert.equal(posts.length, before);
  },
);
