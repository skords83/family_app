const test = require('node:test');
const assert = require('node:assert/strict');
const { compare, linkChildren, parseTasks, fetchSnapshot } = require('../dist/lib/donetick');
const task = {
  id: 7,
  name: 'Zähneputzen abends',
  requireApproval: false,
  assignedTo: 2,
  isActive: true,
  description: 'Ab 18:00 Uhr.',
  nextDueDate: '2026-12-17T21:00:00Z',
};
const parse = (data) => parseTasks({ res: [{ ...task, ...data }] })[0];
const kids = [
  { id: 'a', name: 'Alex' },
  { id: 'b', name: 'Kim' },
];
const members = [
  { id: 2, name: 'Alex' },
  { id: 4, name: 'Kim' },
];

test('Berlin calendar day, winter and summer, 14-day due date', () => {
  assert.equal(parse({}).due, '22:00');
  assert.equal(parse({ nextDueDate: '2026-12-17T23:00:00Z' }).date, '2026-12-18');
  assert.equal(parse({ nextDueDate: '2026-07-12T22:00:00Z' }).date, '2026-07-13');
  const fortnight = parse({
    frequencyType: 'interval',
    frequency: 14,
    nextDueDate: '2026-12-26T19:00:00+01:00',
  });
  assert.equal(fortnight.date, '2026-12-26');
  assert.equal(fortnight.due, '19:00');
});

test('accept only the agreed availability format, preserve zero points and awaiting review', () => {
  assert.equal(parse({}).start, '18:00');
  assert.equal(parse({ description: 'Private Notiz' }).start, null);
  assert.equal(parse({ description: 'Ab 29:35 Uhr.' }).start, null);
  assert.equal(parse({}).points, 0);
  assert.equal(parse({ status: 3 }).pending, true);
  assert.equal(parse({ assignedTo: null, nextDueDate: null }).owner, null);
  assert.equal(parse({ isActive: false }), undefined);
});

test('malformed dates, duplicates and unknown payloads fail closed', () => {
  assert.throws(() => parse({ nextDueDate: '2026-12-01' }));
  assert.throws(() => parseTasks({ res: [task, task] }));
  assert.throws(() => parseTasks({ error: 'oops' }));
});

test('names suggest, explicit one-to-one IDs decide', () => {
  assert.equal(linkChildren(kids, members, '')[0].remote, null);
  assert.equal(linkChildren(kids, members, '')[0].suggestion, 2);
  assert.equal(linkChildren(kids, [...members, { id: 5, name: 'Alex' }], '')[0].suggestion, null);
  assert.equal(linkChildren(kids, members, '4=a')[0].remote, 4);
  for (const raw of ['2=a,2=b', '2=a,4=a', '99=a', '2=missing', '2=a=x'])
    assert.throws(() => linkChildren(kids, members, raw));
});

test('per child and day, separate morning and evening, no duplicate reuse', () => {
  const links = linkChildren(kids, members, '2=a,4=b');
  const now = parse({});
  const old = { ...now, title: 'Zähneputzen', child: 'a' };
  const day = '2026-12-17';
  const [a, b] = compare(
    day,
    [old, { ...old, due: '10:00' }],
    [now, { ...now, owner: 4, date: '2026-12-18' }],
    links,
  );
  assert.equal(a.remoteCount, 1);
  assert.equal(a.differences.length, 1);
  assert.equal(b.remoteCount, 0);
  assert.equal(
    compare(day, [old], [{ ...now, points: 3 }], links)[0].differences[0].includes('Punkte'),
    true,
  );
});

test('fixed GET endpoints, no raw personal fields, token only in header', async () => {
  const paths = [];
  const data = await fetchSnapshot('https://example.org/', 'fixture', async (url, opts) => {
    paths.push(url);
    assert.equal(opts.method, 'GET');
    assert.equal(opts.headers.secretkey, 'fixture');
    assert.equal(opts.redirect, 'error');
    return Response.json({
      res: url.endsWith('members') ? [{ userId: 2, displayName: 'Alex', email: 'private' }] : [task],
    });
  });
  assert.deepEqual(paths, [
    'https://example.org/api/v1/circles/members',
    'https://example.org/api/v1/chores/',
  ]);
  assert.deepEqual(data.members, [members[0]]);
  assert.ok(!JSON.stringify(data).includes('fixture'));
  assert.ok(!JSON.stringify(data).includes('description'));
});

test('no redirects, credentials in URL or raw error bodies', async () => {
  for (const url of ['http://example.org', 'https://example.org/api', 'https://user:pass@example.org']) {
    await assert.rejects(
      fetchSnapshot(url, 'x', () => assert.fail()),
      /URL/,
    );
  }
  await assert.rejects(
    fetchSnapshot('https://example.org', 'x', async () => new Response('private', { status: 403 })),
    (e) => e.message.includes('403') && !e.message.includes('private'),
  );
});

test('parent-only report, opt-in, read-only SQL, deduplication and stale snapshot on outage', async (t) => {
  const express = require('express');
  const { pool } = require('../dist/db/pool');
  const { generateParentToken, generateSiteSessionToken } = require('../dist/middleware/auth');
  const { donetickRouter } = require('../dist/routes/donetick');
  const server = express().use('/compare', donetickRouter).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => server.close());
  const http = global.fetch;
  process.env.JWT_SECRET = 'test-only';
  process.env.DONETICK_ENABLED = 'false';
  process.env.DONETICK_URL = 'https://example.org';
  process.env.DONETICK_API_TOKEN = 'test-only-key';
  process.env.DONETICK_USER_MAP = '2=a';
  const request = (token) =>
    http('http://127.0.0.1:' + server.address().port + '/compare/comparison?refresh=1', {
      headers: token ? { authorization: 'Bearer ' + token } : {},
    });
  const parent = generateParentToken('test');
  const db = t.mock.method(pool, 'query', async (sql) => {
    assert.match(sql, /^\s*SELECT /);
    return { rows: sql.includes('FROM users') ? [kids[0]] : [] };
  });
  let fail = false;
  const remote = t.mock.method(global, 'fetch', async (url) => {
    if (fail) throw new Error('test-only-key');
    return Response.json({ res: url.endsWith('members') ? [{ userId: 2, username: 'Alex' }] : [task] });
  });
  assert.equal((await request()).status, 401);
  assert.equal((await request(generateSiteSessionToken('a'))).status, 401);
  assert.deepEqual(await (await request(parent)).json(), { enabled: false });
  assert.equal(db.mock.callCount() + remote.mock.callCount(), 0);
  process.env.DONETICK_ENABLED = 'true';
  const r = await request(parent);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('cache-control'), /no-store/);
  const initial = await r.json();
  assert.equal(initial.children[0].remote, 2);
  await request(parent);
  assert.equal(remote.mock.callCount(), 2);
  fail = true;
  const later = Date.now() + 15000;
  t.mock.method(Date, 'now', () => later);
  const stale = await (await request(parent)).json();
  assert.equal(stale.at, initial.at);
  assert.ok(stale.error && !stale.error.includes('test-only-key'));
});
