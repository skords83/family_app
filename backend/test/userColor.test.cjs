const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { pool } = require('../dist/db/pool');
const { usersRouter } = require('../dist/routes/users');
const { generateParentToken } = require('../dist/middleware/auth');

test(
  'Custom member colours are stored like presets, invalid values are refused, existing colours stay',
  { skip: process.env.TEST_PGLITE !== '1' },
  async (t) => {
    const previousSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'user-color-test-secret';
    t.after(() => { if (previousSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = previousSecret; });

    const { PGlite } = require('./database.cjs');
    const db = new PGlite();
    t.after(() => db.close());
    t.mock.method(pool, 'query', (sql, args) => db.query(sql, args));
    await db.exec(`
      CREATE TABLE widget_cache(widget_type text PRIMARY KEY, data jsonb NOT NULL, fetched_at timestamptz DEFAULT now());
      CREATE TABLE users(id text PRIMARY KEY DEFAULT md5(random()::text), name text, avatar text, photo text,
        color text NOT NULL DEFAULT '#6366f1', pin text, role text, birthdate date, nfc_uid text);
      INSERT INTO users (id,name,color,role) VALUES ('legacy','Alt','#E85D3A','child'), ('kid','Kim','#4a9eed','child');`);

    const server = express().use(express.json()).use('/users', usersRouter).listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    t.after(() => server.close());
    const auth = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + generateParentToken('p') };
    const call = (method, path, body) =>
      fetch('http://127.0.0.1:' + server.address().port + '/users' + path, { method, headers: auth, body: JSON.stringify(body) });
    const colorOf = async (id) => (await db.query('SELECT color FROM users WHERE id=$1', [id])).rows[0].color;

    // A custom colour round-trips exactly like a preset.
    const created = await call('POST', '', { name: 'Lena', color: '#9333ea' });
    assert.equal(created.status, 201);
    assert.equal((await created.json()).color, '#9333ea');
    const updated = await call('PUT', '/kid', { color: '#123456' });
    assert.equal(updated.status, 200);
    assert.equal(await colorOf('kid'), '#123456');

    // Invalid values are rejected and leave the row untouched.
    for (const bad of ['#12345', '#abc', 'red', '#9333ea22', '#gggggg', '', 42]) {
      assert.equal((await call('PUT', '/kid', { color: bad })).status, 400, String(bad));
      assert.equal((await call('POST', '', { name: 'X', color: bad })).status, 400, String(bad));
    }
    assert.equal(await colorOf('kid'), '#123456');
    assert.equal((await db.query("SELECT count(*)::int AS n FROM users WHERE name='X'")).rows[0].n, 0);

    // Edits without a colour never rewrite an existing value, not even its case.
    assert.equal((await call('PUT', '/legacy', { name: 'Alt2' })).status, 200);
    assert.equal(await colorOf('legacy'), '#E85D3A');
    // Creating without a colour still uses the default.
    assert.equal((await (await call('POST', '', { name: 'Ohne' })).json()).color, '#6366f1');
  },
);
