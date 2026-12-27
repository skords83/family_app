const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { pool } = require('../dist/db/pool');
const { timetableRouter } = require('../dist/routes/timetable');
const { generateParentToken } = require('../dist/middleware/auth');

test('legacy timetable restore is parent-only and cannot overwrite even an empty row', { skip: process.env.TEST_PGLITE !== '1' }, async (t) => {
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'timetable-test-secret';
  t.after(() => { if (previousSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = previousSecret; });
  const { PGlite } = require('./database.cjs');
  const db = new PGlite();
  t.after(() => db.close());
  t.mock.method(pool, 'query', async (sql, args) => {
    const result = await db.query(sql, args);
    return { ...result, rowCount: result.affectedRows };
  });
  await db.exec("CREATE TABLE timetables (user_id text PRIMARY KEY, data jsonb, updated_at timestamp DEFAULT NOW()); INSERT INTO timetables (user_id,data) VALUES ('existing','{}');");
  const server = express().use(express.json()).use('/timetable', timetableRouter).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port + '/timetable';
  const data = { Mo_0: { name: 'Mathe', bg: '#ffffff', fg: '#000000' } };
  const write = (id, auth = true, restore = true) => fetch(base + '/' + id, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...(restore ? { 'If-None-Match': '*' } : {}), ...(auth ? { Authorization: 'Bearer ' + generateParentToken('p') } : {}) },
    body: JSON.stringify(data),
  });
  const denied = await write('new', false);
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get('X-Family-Auth'), 'parent');
  assert.equal((await write('existing')).status, 412);
  assert.equal((await write('new')).status, 200);
  assert.equal((await write('new')).status, 412);
  assert.deepEqual(await (await fetch(base + '/existing')).json(), {});
  assert.deepEqual(await (await fetch(base + '/new')).json(), data);
  assert.equal((await write('existing', true, false)).status, 200);
  assert.deepEqual(await (await fetch(base + '/existing')).json(), data);
});
