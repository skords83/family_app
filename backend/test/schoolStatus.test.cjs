const test = require('node:test');
const assert = require('node:assert/strict');
const { isSchoolchild, parseSchoolProfile } = require('../dist/lib/schoolStatus');

test('school status is explicit, backward compatible, and starts on the selected Berlin date', () => {
  const planned = { status: 'planned', start: '2028-08-21' };
  assert.equal(isSchoolchild('parent', null, '2028-08-21'), false);
  assert.equal(isSchoolchild('child', null, '2028-08-21'), true);
  assert.equal(isSchoolchild('child', { status: 'not-school', start: null }, '2028-08-21'), false);
  assert.equal(isSchoolchild('child', { status: 'planned', start: null }, '2028-08-21'), false);
  assert.equal(isSchoolchild('child', planned, '2028-08-20'), false);
  assert.equal(isSchoolchild('child', planned, '2028-08-21'), true);
  assert.equal(isSchoolchild('child', planned, '2028-08-22'), true);
  assert.equal(isSchoolchild('child', { status: 'invalid' }, '2028-08-21'), false);
  assert.equal(isSchoolchild('child', { status: 'school' }, '2028-08-21'), true);
  for (const start of ['2028-02-30', '2027-02-29', '2028-1-01', '0000-01-01', '2028-08-21T00:00:00Z', 42]) {
    assert.equal(parseSchoolProfile({ status: 'planned', start }), null, String(start));
  }
  assert.deepEqual(parseSchoolProfile({ status: 'planned', start: '2028-02-29' }), { status: 'planned', start: '2028-02-29' });
  assert.equal(parseSchoolProfile({ status: 'school', start: '2028-08-21' }), null);
});

test('school configuration is parent-only, persists without touching timetables, and new children start hidden',
  { skip: process.env.TEST_PGLITE !== '1' }, async (t) => {
    const express = require('express');
    const { pool } = require('../dist/db/pool');
    const { usersRouter } = require('../dist/routes/users');
    const { generateParentToken } = require('../dist/middleware/auth');
    const { PGlite } = require('./database.cjs');
    const previousSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'school-status-test-secret';
    t.after(() => { if (previousSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = previousSecret; });
    const db = new PGlite();
    t.after(() => db.close());
    t.mock.method(pool, 'query', (sql, args) => db.query(sql, args));
    await db.exec(`
      CREATE TABLE users(id text PRIMARY KEY DEFAULT md5(random()::text), name text, avatar text, photo text,
        color text, pin text, role text, birthdate date, nfc_uid text);
      CREATE TABLE widget_cache(widget_type text PRIMARY KEY, data jsonb NOT NULL, fetched_at timestamptz DEFAULT now());
      CREATE TABLE point_events(user_id text, points int);
      CREATE TABLE timetables(user_id text PRIMARY KEY, data jsonb);
      INSERT INTO users (id,name,role) VALUES ('kid','Kim','child'), ('parent','Sven','parent');
      INSERT INTO timetables VALUES ('kid','{"Mo_0":{"name":"Mathe"}}');`);
    const server = express().use(express.json()).use('/users', usersRouter).listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    t.after(() => server.close());
    const auth = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + generateParentToken('parent') };
    const call = (path, method = 'GET', body, authorized = true) => fetch(
      'http://127.0.0.1:' + server.address().port + '/users' + path,
      { method, headers: authorized ? auth : {'Content-Type':'application/json'}, body: body === undefined ? undefined : JSON.stringify(body) });
    const member = async id => (await (await call('/' + id + '?progress=0', 'GET', undefined, false)).json());
    assert.equal((await member('kid')).is_schoolchild, true);
    assert.equal((await member('parent')).is_schoolchild, false);
    assert.equal((await call('/school-status', 'GET', undefined, false)).status, 401);
    assert.equal((await call('/kid/school-status', 'PUT', { status: 'not-school' }, false)).status, 401);
    assert.equal((await call('/parent/school-status', 'PUT', { status: 'school' })).status, 404);
    assert.equal((await call('/kid/school-status', 'PUT', { status: 'planned', start: '2028-02-30' })).status, 400);
    assert.equal((await call('/kid/school-status', 'PUT', { status: 'planned', start: '9999-08-01' })).status, 200);
    assert.equal((await member('kid')).is_schoolchild, false);
    assert.ok(!('school_profile' in await member('kid')));
    assert.deepEqual((await (await call('/school-status')).json()).kid, { status: 'planned', start: '9999-08-01' });
    assert.equal((await call('/kid/school-status', 'PUT', { status: 'planned', start: '2000-08-01' })).status, 200);
    assert.equal((await member('kid')).is_schoolchild, true);
    assert.equal((await call('/kid/school-status', 'PUT', { status: 'not-school' })).status, 200);
    assert.equal((await member('kid')).is_schoolchild, false);
    assert.deepEqual((await db.query('SELECT data FROM timetables')).rows[0].data, { Mo_0: { name: 'Mathe' } });
    const created = await call('', 'POST', { name: 'Neu' });
    assert.equal(created.status, 201);
    const id = (await created.json()).id;
    assert.equal((await member(id)).is_schoolchild, false);
    assert.equal((await call('/' + id, 'DELETE')).status, 200);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM widget_cache')).rows[0].n, 1);
  });
