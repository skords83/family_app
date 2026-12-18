const test = require('node:test');
const assert = require('node:assert/strict');
const { fetchHistory, linkChildren, parseTasks } = require('../dist/lib/donetick');
const { previewHistory } = require('../dist/lib/donetickHistory');
const { planAction } = require('../dist/lib/donetickActions');
const raw = {
  id: 4,
  name: 'Test',
  assignedTo: 3,
  points: 5,
  requireApproval: true,
  status: 0,
  syncVersion: 11,
  description: 'Ab 13:00 Uhr.',
  nextDueDate: '2026-12-17T17:00:00Z',
};
const children = [
  { id: 'a', name: 'A' },
  { id: 'b', name: 'B' },
];
const members = [
  { id: 2, name: 'A' },
  { id: 3, name: 'B' },
];
const links = linkChildren(children, members, '2=a,3=b');
const now = new Date('2026-12-17T14:00:00Z');
const event = {
  id: 11,
  choreId: 4,
  performedAt: '2026-12-17T13:00:00Z',
  completedBy: 2,
  points: 3,
  status: 1,
};
const preview = (rows, date = now, task = raw) =>
  previewHistory({ res: rows }, { tasks: parseTasks({ res: [task] }), members }, links, date);
test('Historical value and performer survive rotation, repeated timer rows and reloading', () => {
  const rows = [event, { ...event, notes: 'private', duration: 10 }];
  const p = preview(rows);
  assert.deepEqual(p, preview(rows));
  assert.equal(p.children[0].points, 3);
  assert.equal(p.children[0].completed, 1);
  assert.equal(p.children[1].points, 0);
  assert.ok(!JSON.stringify(p).includes('private'));
  assert.throws(() => preview([event, { ...event, points: 6 }]));
});
test('Pending, rejected, missed, skipped, started and rescheduled never earn points', () => {
  const p = preview([0, 2, 3, 4, 5, 6].map((status) => ({ ...event, id: status + 1, status })));
  assert.deepEqual(p.children[0], { remote: 2, name: 'A', points: 0, pending: 1, rejected: 1, completed: 0 });
  assert.equal(p.ignored, 4);
  assert.equal(preview([{ ...event, status: 3 }]).children[0].points, 0);
  assert.equal(preview([event]).children[0].points, 3);
});
test('No fallback to template points or assumed child', () => {
  const p = preview(
    [
      { completedBy: 9 },
      { points: null },
      { points: -1 },
      { points: 1.5 },
      { choreId: 6 },
      { status: 10 },
      { performedAt: null },
    ].map((x, i) => ({ ...event, id: i + 1, ...x })),
  );
  assert.equal(p.review, 7);
  assert.equal(p.children[0].points, 0);
  assert.equal(preview([{ ...event, points: undefined }], now, { ...raw, points: 0 }).review, 0);
  assert.throws(() => previewHistory({}, {}, links));
});
test('Berlin midnight in winter and summer', () => {
  for (const [before, after] of [
    ['2026-12-16T22:59:59Z', '2026-12-16T23:00:00Z'],
    ['2026-06-05T21:59:59Z', '2026-06-05T22:00:00Z'],
  ]) {
    const p = preview(
      [
        { ...event, performedAt: before },
        { ...event, id: 12, performedAt: after },
      ],
      new Date(after),
    );
    assert.equal(p.children[0].completed, 1);
  }
});
test('Read-only circle history request, no redirect, no leaked HTTP error body', async () => {
  const get = (url, options) => {
    assert.equal(url, 'https://example.org/api/v1/chores/history?members=true&limit=8');
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    return Response.json({ res: [event] });
  };
  assert.deepEqual(await fetchHistory('https://example.org', 'test', get), { res: [event] });
  await assert.rejects(
    fetchHistory('https://example.org', 'test', () => new Response('secret', { status: 403 })),
    /HTTP 403/,
  );
});
test('Only assigned session can submit in window with matching version. Only parents decide pending submissions', () => {
  const child = { kind: 'child', sessionUserId: 'b' },
    parent = { kind: 'parent' };
  const plan = (actor, action, task = raw, date = now, version = 11) =>
    planAction(task, links, actor, action, version, date);
  const submit = plan(child, 'do');
  assert.equal(submit.body.completedBy, 3);
  assert.equal(submit.body.actionOptions.syncVersion, 11);
  assert.equal(submit.path, '/api/v1/chores/4/do');
  assert.throws(() => plan({ ...child, sessionUserId: 'a' }, 'do'));
  assert.throws(() => plan(child, 'do', raw, now, 10));
  for (const time of ['2026-12-17T11:59Z', '2026-12-17T17:01Z', '2026-12-18T14:00Z'])
    assert.throws(() => plan(child, 'do', raw, new Date(time)));
  const pending = { ...raw, status: 3 };
  assert.throws(() => plan(child, 'do', pending));
  for (const action of ['approve', 'reject']) {
    assert.throws(() => plan(child, action, pending));
    assert.throws(() => plan(parent, action));
    assert.equal(plan(parent, action, pending).path, '/api/v1/chores/4/' + action);
  }
});

test('Preview requires parent authorization, reads only and strips private fields', async (t) => {
  const express = require('express');
  const { pool } = require('../dist/db/pool');
  const { generateParentToken, generateSiteSessionToken } = require('../dist/middleware/auth');
  const { donetickRouter } = require('../dist/routes/donetick');
  const server = express().use(donetickRouter).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => server.close());
  Object.assign(process.env, {
    JWT_SECRET: 'test',
    DONETICK_ENABLED: 'true',
    DONETICK_USER_MAP: '2=a,3=b',
    DONETICK_URL: 'https://example.org',
    DONETICK_API_TOKEN: 'fixture',
  });
  const http = global.fetch;
  const request = (token) =>
    http('http://127.0.0.1:' + server.address().port + '/history-preview', {
      headers: { authorization: 'Bearer ' + token },
    });
  t.mock.method(pool, 'query', async (sql) => {
    assert.match(sql, /^SELECT /);
    return { rows: children };
  });
  const remote = t.mock.method(global, 'fetch', async (url, opts) => {
    assert.equal(opts.method, 'GET');
    const res = url.endsWith('members')
      ? members.map((m) => ({ userId: m.id, displayName: m.name }))
      : url.includes('/history?')
        ? [{ ...event, performedAt: new Date().toISOString(), notes: 'private' }]
        : [raw];
    return Response.json({ res });
  });
  assert.equal((await request(generateSiteSessionToken('a'))).status, 401);
  assert.equal(remote.mock.callCount(), 0);
  const response = await request(generateParentToken('test'));
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  const report = await response.json();
  assert.equal(report.children[0].points, 3);
  assert.doesNotMatch(JSON.stringify(report), /private|fixture/);
});

test(
  'Postgres ledger guards replays, changed data, cutover and pending approvals',
  { skip: process.env.TEST_PGLITE !== '1' },
  async (t) => {
    const { PGlite } = require('@electric-sql/pglite');
    const { creditHistory } = require('../dist/lib/donetickHistory');
    const db = new PGlite();
    t.after(() => db.close());
    await db.exec(
      "CREATE TABLE users(id text primary key,role text);INSERT INTO users VALUES ('a','child'),('b','child');CREATE TABLE point_events(id serial primary key,user_id text,points integer,reason text);INSERT INTO point_events(user_id,points,reason) VALUES ('a',900,'old');",
    );
    const migration = require('fs').readFileSync(
      require('path').join(__dirname, '../sql/donetick-cutover.sql'),
      'utf8',
    );
    await db.exec(migration);
    await db.exec(migration);
    const run = (rows) =>
      creditHistory(
        db,
        { res: rows },
        { tasks: parseTasks({ res: [raw] }) },
        links,
        'house',
        new Date('2026-12-17T12:00Z'),
        now,
      );
    assert.deepEqual(
      await run([
        { ...event, status: 3 },
        { ...event, id: 12, status: 4 },
        { ...event, id: 13, performedAt: '2026-12-17T12:00:00Z' },
      ]),
      { credited: 0, review: [] },
    );
    const attempts = await Promise.all([run([event, event]), run([event])]);
    assert.equal(attempts[0].credited + attempts[1].credited, 1);
    assert.deepEqual(await run([{ ...event, completedBy: 3 }]), { credited: 0, review: [11] });
    assert.equal(
      Number((await db.query('SELECT SUM(points) AS total FROM point_events')).rows[0].total),
      903,
    );
  },
);

test(
  'Recovery spans outages longer than the preview and replays partial batches safely',
  { skip: process.env.TEST_PGLITE !== '1' },
  async (t) => {
    const { PGlite } = require('@electric-sql/pglite');
    const { catchUp } = require('../dist/lib/donetickRecovery');
    const db = new PGlite();
    t.after(() => db.close());
    await db.exec(
      "CREATE TABLE users(id text primary key,name text,role text);INSERT INTO users VALUES ('a','Alex','child'),('b','Kim','child');CREATE TABLE point_events(id serial primary key,user_id text,points integer,reason text)",
    );
    await db.exec(
      require('fs').readFileSync(require('path').join(__dirname, '../sql/donetick-cutover.sql'), 'utf8'),
    );
    const source = {
      origin: 'https://example.org',
      instance: 'home',
      token: 'fake',
      map: '2=a,3=b',
      cutover: new Date('2026-12-01T12:00Z'),
    };
    const cursor = async () =>
      (await db.query('SELECT checked_until FROM donetick_sync_progress')).rows[0]?.checked_until;
    let rows = [],
      fail = false,
      days;
    const http = async (url) => {
      if (url.includes('history?')) {
        days = Number(new URL(url).searchParams.get('limit'));
        if (fail) return new Response('error', { status: 503 });
        return Response.json({ res: rows });
      }
      return Response.json({
        res: url.endsWith('members') ? members.map((m) => ({ userId: m.id, displayName: m.name })) : [raw],
      });
    };
    const first = new Date('2026-12-02T12:00Z');
    await catchUp(db, source, first, http);
    fail = true;
    await assert.rejects(catchUp(db, source, now, http));
    assert.deepEqual(await cursor(), first);
    fail = false;
    rows = [event, { ...event, id: 12, completedBy: 9 }];
    assert.deepEqual(await catchUp(db, source, now, http), { credited: 1, review: [12] });
    assert.ok(days >= 17);
    assert.deepEqual(await cursor(), first);
    rows[1].completedBy = 3;
    assert.deepEqual(await catchUp(db, source, now, http), { credited: 1, review: [] });
    assert.deepEqual(await cursor(), now);
    assert.equal((await db.query('SELECT * FROM point_events')).rows.length, 2);
    await assert.rejects(catchUp(db, { ...source, cutover: first }, now, http));
  },
);

test(
  'Two archived one-offs: direct 5, rejected 0, pending 0, approved 5, identical replay 0',
  { skip: process.env.TEST_PGLITE !== '1' },
  async (t) => {
    const { PGlite } = require('@electric-sql/pglite');
    const { fetchHistorySnapshot, fetchSnapshot } = require('../dist/lib/donetick');
    const { creditHistory } = require('../dist/lib/donetickHistory');
    const db = new PGlite();
    t.after(() => db.close());
    await db.exec(
      "CREATE TABLE users(id text primary key, role text);INSERT INTO users VALUES ('a','child');CREATE TABLE point_events(id serial primary key,user_id text,points integer,reason text)",
    );
    await db.exec(
      require('fs').readFileSync(require('path').join(__dirname, '../sql/donetick-cutover.sql'), 'utf8'),
    );
    const mock = async (url) =>
      Response.json({
        res: url.endsWith('/members')
          ? members.map((m) => ({ userId: m.id, displayName: m.name }))
          : url.endsWith('/archived')
            ? [1, 2, 3].map((id) => ({
                ...raw,
                id,
                points: 5,
                frequencyType: id === 3 ? 'daily' : 'once',
                isActive: false,
                nextDueDate: null,
              }))
            : [],
      });
    const opts = ['https://example.org', 'test', mock];
    assert.equal((await fetchSnapshot(...opts)).tasks.length, 0);
    const snapshot = await fetchHistorySnapshot(...opts);
    assert.deepEqual(
      snapshot.tasks.map((x) => x.id),
      [1, 2],
    );
    const direct = { ...event, id: 1, choreId: 1, points: 5 };
    const rejected = { ...event, id: 2, choreId: 2, points: 5, status: 4 };
    const pending = { ...event, id: 3, choreId: 2, points: 5, status: 3 };
    const run = (rows) =>
      creditHistory(db, { res: rows }, snapshot, links, 'test', new Date('2026-12-17T12:00Z'), now);
    const total = async () => Number((await db.query('SELECT SUM(points) AS n FROM point_events')).rows[0].n);
    assert.equal((await run([direct, rejected, pending])).credited, 1);
    assert.equal(await total(), 5);
    const done = [direct, rejected, { ...pending, status: 1 }];
    assert.deepEqual(previewHistory({ res: done }, snapshot, links, now).children[0], {
      remote: 2,
      name: children[0].name,
      completed: 2,
      pending: 0,
      rejected: 1,
      points: 10,
    });
    assert.equal((await run(done)).credited, 1);
    assert.deepEqual(await run(done), { credited: 0, review: [] });
    assert.equal(await total(), 10);
  },
);

test('overdue household work can be caught up, routines and future appointments cannot',()=>{
 const attempt=(name,date)=>planAction({...raw,name,nextDueDate:date+'T12:00:00Z'},links,{kind:'child',sessionUserId:'b'},'do',11,now);
 assert.equal(attempt('Zimmer aufräumen','2026-12-16').body.completedBy,3);
 assert.throws(()=>attempt('Bett richten','2026-12-16'));
 assert.throws(()=>attempt('Zimmer aufräumen','2026-12-18'));
 assert.throws(()=>attempt('Zimmer aufräumen','2026-12-17'));
});
