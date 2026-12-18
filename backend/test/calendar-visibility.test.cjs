const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

test('Calendar visibility, cache isolation and parent settings', { skip: process.env.TEST_PGLITE !== '1' }, async t => {
  const { PGlite } = require('@electric-sql/pglite');
  const db = new PGlite();
  t.after(() => db.close());
  const { schema } = require('../dist/db/schema');
  await db.exec('CREATE TABLE users(name text, color text);' +
    schema.match(/CREATE TABLE IF NOT EXISTS (?:calendar_visibility|widget_cache) [^;]+;/g).join('\n'));
  await db.exec("INSERT INTO widget_cache(widget_type,data) VALUES ('calendar','[{}]')");
  const { pool } = require('../dist/db/pool');
  t.mock.method(pool, 'query', db.query.bind(db));
  Object.assign(process.env, {
    CALDAV_URL: 'https://dav.test/home/', CALDAV_USER: 'demo', CALDAV_PASS: 'demo', JWT_SECRET: 'test',
  });
  const { generateParentToken } = require('../dist/middleware/auth');
  const app = express();
  app.use(express.json(), require('../dist/widgets/caldav').caldavRouter);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await require('node:events').once(server, 'listening');
  const request = fetch;
  const reports = [];
  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  t.mock.method(global, 'fetch', async (url, init) => {
    if (init.method === 'PROPFIND') {
      return new Response(['Familie', 'Oma+Opa'].map((name, i) =>
        `<D:response><D:href>/home/${i}/</D:href><C:calendar/><D:displayname>${name}</D:displayname></D:response>`
      ).join(''), { status: 207 });
    }
    assert.equal(init.method, 'REPORT');
    reports.push(url);
    return new Response(`<C:calendar-data>BEGIN:VEVENT\r\nUID:test\r\nSUMMARY:Test\r\nDTSTART:${stamp}\r\nDTEND:${stamp}\r\nEND:VEVENT</C:calendar-data>`, { status: 207 });
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const headers = { Authorization: 'Bearer ' + generateParentToken(), 'Content-Type': 'application/json' };
  const list = async () => (await (await request(base + '/visibility', { headers })).json()).calendars;
  const set = (id, visible) => request(base + '/visibility', {
    headers, method: 'PATCH', body: JSON.stringify({ id, visible }),
  });
  const read = async () => (await request(base)).json();
  assert.ok([401,403].includes((await request(base + '/visibility')).status));
  const sources = await list();
  assert.deepEqual(sources.map(c => c.visible), [true, false]);
  assert.deepEqual((await read()).events.map(e => e.calendarName), ['Familie']);
  assert.equal((await read()).from_cache, true);
  assert.deepEqual(reports, ['https://dav.test/home/0/']);
  assert.equal((await set(sources[1].id, true)).status, 200);
  assert.equal((await read()).events.length, 2);
  assert.equal((await list())[1].visible, true);
  const old = (await db.query('SELECT data FROM widget_cache')).rows[0].data;
  for (const c of sources) assert.equal((await set(c.id, false)).status, 200);
  await db.query("INSERT INTO widget_cache(widget_type,data) VALUES ('calendar',$1)", [JSON.stringify(old)]);
  reports.length = 0;
  assert.deepEqual((await read()).events, []);
  assert.deepEqual(reports, []);
  assert.deepEqual((await (await request(base + '/calendars')).json()).calendars, []);
});
