const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { pool } = require('../dist/db/pool');
const { observe, systemStatus } = require('../dist/lib/systemStatus');
const { generateSiteSessionToken, generateParentToken } = require('../dist/middleware/auth');
const { pilotRouter } = require('../dist/routes/donetickPilot');

test('Diagnostics require a parent token and return only read-only summary data', async (t) => {
  process.env.JWT_SECRET = require('crypto').randomUUID();
  let calls = 0;
  t.mock.method(pool, 'query', async (sql) => {
    calls++;
    assert.match(sql, /^SELECT widget_type, fetched_at/);
    return { rows: [{ widget_type: 'weather', fetched_at: new Date(), data: 'private' }] };
  });
  const server = express().use(pilotRouter).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => server.close());
  const read = (token) =>
    fetch('http://127.0.0.1:' + server.address().port + '/system', {
      headers: token ? { authorization: 'Bearer ' + token } : {},
    });
  assert.equal((await read()).status, 401);
  assert.equal((await read(generateSiteSessionToken('a'))).status, 401);
  assert.equal(calls, 0);
  const res = await read(generateParentToken());
  assert.equal(res.status, 200);
  assert.match(res.headers.get('cache-control'), /no-store/);
  const data = await res.json();
  assert.equal(data.services.find((s) => s.name === 'Wetter').status, 'Aktuell');
  assert.ok(!JSON.stringify(data).includes('private'));
  assert.equal(calls, 1);
});
test('Stale data, failed reads, recovery, remote pairing and incomplete sync are distinguishable', async (t) => {
  process.env.DONETICK_ENABLED = 'true';
  t.mock.method(pool, 'query', async (sql) => ({
    rows: sql.includes('family_shop')
      ? [{ failed: true, checked_until: new Date() }]
      : [{ widget_type: 'calendar', fetched_at: new Date(0) }],
  }));
  observe('board', true);
  observe('board', false);
  observe('weather', false);
  const data = await systemStatus(true, false, true, 2);
  const get = (name) => data.services.find((s) => s.name === name);
  assert.equal(get('Donetick').status, 'Prüfen');
  assert.ok(get('Donetick').at);
  assert.equal(get('Punkte').status, 'Prüfen');
  assert.match(get('Punkte').info, /2 Einträge/);
  assert.equal(get('Wetter').status, 'Prüfen');
  assert.equal(get('Kalender · Anzeige').status, 'Veraltet');
  assert.equal(get('Kalender · Abruf').status, 'Kein Stand');
  assert.equal(get('Norish').status, 'Kein Stand');
  assert.equal(get('NFC').status, 'Kopplung hinterlegt');
  observe('board', true);
  const next = await systemStatus(false, true, true);
  assert.equal(next.services.find((s) => s.name === 'Donetick').status, 'Aktuell');
  assert.equal(next.services.find((s) => s.name === 'Punkte').status, 'Inaktiv');
  assert.equal(next.services.find((s) => s.name === 'NFC').status, 'Hier gekoppelt');
});
test(
  'The points cursor stays at the last complete sync even after an unsuccessful attempt',
  { skip: process.env.TEST_PGLITE !== '1' },
  async (t) => {
    const { PGlite } = require('./database.cjs');
    const db = new PGlite();
    t.after(() => db.close());
    t.mock.method(pool, 'query', (sql, args) => db.query(sql, args));
    await db.exec(`
 CREATE TABLE widget_cache(widget_type text, fetched_at timestamptz, data jsonb);
 CREATE TABLE family_shop(singleton boolean, problem text);
 CREATE TABLE donetick_sync_progress(instance text, checked_until timestamptz);
 INSERT INTO family_shop VALUES(true,'sensitive diagnostic');
 INSERT INTO donetick_sync_progress VALUES('family',now()-interval '10 minutes');
 INSERT INTO widget_cache VALUES('meals_month',now());`);
    const report = await systemStatus(true, false, false);
    assert.equal(report.services.find((s) => s.name === 'Norish').status, 'Aktuell');
    assert.equal(report.services.find((s) => s.name === 'Punkte').status, 'Prüfen');
    assert.ok(!JSON.stringify(report).includes('sensitive diagnostic'));
    await db.exec('UPDATE family_shop SET problem=null');
    const stale = await systemStatus(true, false, false);
    assert.equal(stale.services.find((s) => s.name === 'Punkte').status, 'Veraltet');
    await db.exec('UPDATE donetick_sync_progress SET checked_until=now()');
    const fresh = await systemStatus(true, false, false);
    assert.equal(fresh.services.find((s) => s.name === 'Punkte').status, 'Aktuell');
  },
);
