const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { pool } = require('../dist/db/pool');
const { usersRouter } = require('../dist/routes/users');

test(
  'Progress-free user reads work without legacy tables and retain balances and NFC privacy',
  { skip: process.env.TEST_PGLITE !== '1' },
  async (t) => {
    const { PGlite } = require('./database.cjs');
    const db = new PGlite();
    t.after(() => db.close());
    t.mock.method(pool, 'query', (sql, args) => db.query(sql, args));
    await db.exec(`
      CREATE TABLE widget_cache(widget_type text PRIMARY KEY, data jsonb NOT NULL, fetched_at timestamptz DEFAULT now());
      CREATE TABLE users(id text, name text, avatar text, photo text, color text, role text, birthdate date, nfc_uid text);
      INSERT INTO users (id,name,nfc_uid) VALUES ('a','Alex','private'), ('b','Kim',null);
      CREATE TABLE point_events(user_id text,points int);
      INSERT INTO point_events VALUES('a',12),('a',-3);`);
    const server = express().use('/users', usersRouter).listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    t.after(() => server.close());
    const get = async (path) => fetch('http://127.0.0.1:' + server.address().port + '/users' + path);
    const list = await (await get('?progress=0')).json();
    assert.equal(list.length, 2);
    assert.equal(list[0].has_nfc, true);
    assert.equal(list[0].points, 9);
    assert.equal(list[1].points, 0);
    assert.ok(!('nfc_uid' in list[0]) && !('tasks_total' in list[0]));
    const one = await (await get('/a?progress=0')).json();
    assert.equal(one.points, 9);
    assert.ok(!('has_nfc' in one) && !('nfc_uid' in one));
    assert.equal((await get('/unknown?progress=0')).status, 404);
    await db.exec(`CREATE TABLE task_instances(id int, assigned_to text, completed_at timestamptz, date date);
    INSERT INTO task_instances VALUES(1,'a',now(),(now() AT TIME ZONE 'Europe/Berlin')::date);`);
    assert.equal((await (await get('/a')).json()).tasks_done, 1);
    assert.equal((await (await get('')).json())[1].tasks_total, 0);
  },
);
