const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { pool } = require('../dist/db/pool');
const { authRouter } = require('../dist/routes/auth');
const { generateSiteSessionToken, generateParentToken } = require('../dist/middleware/auth');
const { donetickRouter } = require('../dist/routes/donetick');

test(
  'Paired kiosk and simulated Donetick over HTTP with durable journal',
  { skip: process.env.TEST_PGLITE !== '1' },
  async (t) => {
    const { PGlite } = require('./database.cjs');
    const db = new PGlite();
    await db.exec(require('../dist/db/support').supportSchema);
    t.after(() => db.close());
    await db.exec(
      "CREATE TABLE users(id text,name text,role text,nfc_uid text,avatar text,photo text,color text,birthdate date);INSERT INTO users(id,name,role,nfc_uid) VALUES('a','Alex','child','tag-a'),('b','Kim','child','tag-b')",
    );
    t.mock.method(pool, 'query', (sql, args) => db.query(sql, args));
    await db.exec("CREATE TABLE IF NOT EXISTS family_absences(child text,day date,mode text,period uuid,PRIMARY KEY(child,day)); INSERT INTO family_absences VALUES ('a','2026-10-12','sick',gen_random_uuid())");
    const { restoreKiosk } = require('../dist/lib/donetickKiosk');
    await restoreKiosk();
    const serve = async (app) => {
      const server = app.listen(0, '127.0.0.1');
      await new Promise((resolve) => server.once('listening', resolve));
      t.after(() => server.close());
      return 'http://127.0.0.1:' + server.address().port;
    };
    const now = new Date('2026-12-17T14:00:00Z');
    t.mock.timers.enable({ apis: ['Date'], now: now.getTime() });
    const task = {
      id: 44,
      name: 'Probe',
      status: 0,
      syncVersion: 11,
      assignedTo: 2,
      points: 5,
      requireApproval: true,
      isActive: true,
      nextDueDate: '2026-12-17T17:00:00Z',
    };
    const posts = [];
    let drop = false;
    const mock = express().use(express.json());
    mock.get('/api/v1/circles/members', (req, res) =>
      res.json({
        res: [
          { userId: 2, displayName: 'Alex' },
          { userId: 3, displayName: 'Kim' },
        ],
      }),
    );
    mock.get('/api/v1/chores/', (req, res) => res.json({ res: [task, { ...task, id: 45 }] }));
    let performer = 2;
    mock.get('/api/v1/chores/44/history', (req, res) =>
      res.json({ res: [{ id: 21, choreId: 44, status: 3, completedBy: performer }] }),
    );
    mock.post('/api/v1/chores/:id/:action', (req, res) => {
      posts.push({ action: req.params.action, body: req.body, token: req.get('secretkey') });
      if (drop) return req.socket.destroy();
      task.syncVersion++;
      task.status = req.params.action === 'do' ? 3 : 0;
      res.json({ res: task });
    });
    const eventsToday = [];
    mock.get('/api/v1/chores/history', (_req, res) => res.json({ res: eventsToday }));
    const origin = await serve(mock);
    const base = await serve(
      express()
        .use(express.json())
        .use('/tasks', require('../dist/routes/tasks').tasksRouter)
        .use('/auth', authRouter)
        .use('/dt', donetickRouter),
    );
    Object.assign(process.env, {
      DONETICK_ENABLED: 'true',
      DONETICK_API_TOKEN: 'read',
      DONETICK_WRITE_TOKEN: 'write',
      DONETICK_USER_MAP: '2=a,3=b',
      DONETICK_URL: origin,
      DONETICK_TEST_IDS: '',
      JWT_SECRET: 'fixture',
      ESP32_DEVICE_KEY: 'reader',
    });
    const parent = { Authorization: 'Bearer ' + generateParentToken('parent') };
    const session = 'family_session=' + generateSiteSessionToken('parent');
    let cookie = session;
    const call = (path, body, h = {}) =>
      fetch(base + '/dt/pilot/' + path, {
        method: body ? 'POST' : 'GET',
        headers: {
          cookie,
          'X-Profile': 'a',
          'X-Family-Action': '1',
          'Content-Type': 'application/json',
          ...h,
        },
        body: body && JSON.stringify(body),
      });
    const scan = (uid = 'tag-a', key = 'reader', path = 'nfc-login') =>
      fetch(base + '/auth/' + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Device-Key': key },
        body: JSON.stringify({ nfc_uid: uid }),
      });
    assert.equal((await call('parent', null, parent)).status, 204);
    process.env.DONETICK_TEST_IDS = '44';
    assert.equal((await call('pair', {})).status, 401);
    const pair = await call('pair', {}, parent);
    assert.equal(pair.status, 204);
    cookie += '; ' + pair.headers.get('set-cookie').split(';')[0];
    assert.equal((await scan('tag-a', 'wrong')).status, 401);
    await scan('tag-a', 'reader', 'nfc');
    assert.equal((await call('child')).status, 403);
    assert.equal((await scan()).status, 200);
    assert.equal((await call('child', null, { cookie: session })).status, 403);
    assert.equal((await call('child', null, { 'X-Profile': 'b' })).status, 403);
    const stored = await db.query('SELECT * FROM donetick_kiosk');
    assert.equal(stored.rows.length, 1);
    assert.ok(!JSON.stringify(stored.rows).includes(session.split('=')[1]));
    assert.ok(!JSON.stringify(stored.rows).includes(cookie.split('=').pop()));
    await restoreKiosk();
    assert.equal((await call('child')).status, 403);
    assert.equal((await (await call('parent', null, parent)).json()).paired, true);
    await scan();
    const list = await (await call('child')).json();
    assert.deepEqual(
      list.tasks.map((x) => x.id),
      [44],
    );
    const data = { id: 44, action: 'do', version: 11, grant: list.grant, completedBy: 3, user_id: 'b' };
    assert.equal((await call('child', { ...data, id: 45 })).status, 403);
    assert.equal((await call('child', { ...data, version: 10 })).status, 409);
    assert.equal((await call('child', { ...data, action: 'approve' })).status, 400);
    assert.equal((await call('child', data, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
    const { sseEmitter } = require('../dist/sse');
    const events = [];
    const capture = (event) => events.push(event);
    sseEmitter.on('event', capture);
    t.after(() => sseEmitter.off('event', capture));
    const clicks = await Promise.all([call('child', data), call('child', data)]);
    assert.deepEqual(clicks.map((x) => x.status).sort(), [204, 409]);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].body.completedBy, 2);
    assert.equal(posts[0].token, 'write');
    const decide = (action, version) => call('parent', { id: 44, version, action }, parent);
    assert.equal((await call('parent', { id: 44, version: 12, action: 'approve' })).status, 401);
    performer = 3;
    assert.equal((await decide('approve', 12)).status, 409);
    performer = 2;
    assert.equal((await decide('reject', 12)).status, 204);
    // A rejection may arrive after the initial grant expires.
    t.mock.timers.tick(61000);
    const expired = await call('child', { ...data, version: 13 });
    assert.equal(expired.status, 403);
    assert.match((await expired.json()).error, /Figur erneut/);
    await scan();
    const stale = await call('child', { ...data, version: 13 });
    assert.equal(stale.status, 400);
    assert.equal((await stale.json()).code, 'STALE_GRANT');
    assert.equal(posts.length, 2);
    data.grant = (await (await call('child')).json()).grant;
    assert.equal((await call('child', { ...data, version: 13 })).status, 204);
    assert.equal((await decide('approve', 14)).status, 204);
    assert.deepEqual(
      posts.map((p) => p.action),
      ['do', 'reject', 'do', 'approve'],
    );
    drop = true;
    assert.equal((await call('child', { ...data, version: 15 })).status, 503);
    assert.equal((await call('child', { ...data, version: 15 })).status, 409);
    assert.equal(posts.length, 5);
    assert.deepEqual(
      events.filter((event) => event.type !== 'nfc_scan'),
      Array.from({ length: 4 }, () => ({ type: 'donetick_updated' })),
    );
    assert.equal((await (await call('child')).json()).tasks[0].blocked, true);
    await scan('tag-b');
    assert.equal((await call('child', data)).status, 403);
    await scan();
    assert.equal((await call('child', data)).status, 400);
    t.mock.timers.tick(31000);
    assert.equal((await call('child')).status, 403);
    await scan();
    const { grant } = await (await call('child')).json();
    await call('lock', { grant });
    assert.equal((await call('child')).status, 403);
    // Switch to the actual daily view with the original pilot id excluded.
    drop = false;
    task.syncVersion = 20;
    process.env.DONETICK_TEST_IDS = '45';
    assert.equal((await call('mode', { enabled: true })).status, 401);
    assert.equal((await call('mode', { enabled: true }, parent)).status, 204);
    assert.equal((await call('board', null, { cookie: '' })).status, 401);
    const board = async () => await (await call('board')).json();
    assert.deepEqual(
      (await board()).tasks.map((t) => t.id),
      ['dt-44'],
    );
    assert.equal((await db.query('SELECT * FROM family_absences')).rows.length,0);
    assert.equal((await call('child')).status, 204);
    assert.equal((await call('daily-child')).status, 403);
    const old = await fetch(base + '/tasks/123/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: 'a' }),
    });
    assert.equal(old.status, 409);
    await scan();
    const daily = await (await call('daily-child')).json();
    assert.deepEqual(
      daily.tasks.map((t) => t.id),
      [44],
    );
    assert.equal((await call('daily-child', { ...data, grant: daily.grant, version: 20 })).status, 204);
    assert.equal((await board()).tasks[0].pending, true);
    assert.equal((await call('daily-parent')).status, 401);
    assert.equal((await (await call('daily-parent', null, parent)).json()).tasks.length, 1);
    assert.equal(
      (await call('daily-parent', { id: 44, version: 21, action: 'approve' }, parent)).status,
      204,
    );
    task.nextDueDate = '2026-12-18T17:00:00Z';
    const entry = { id: 100, choreId: 44, status: 1, performedAt: new Date().toISOString(), completedBy: 2 };
    eventsToday.push(entry, entry, { ...entry, status: 2, id: 101 }, { ...entry, status: 4, id: 102 });
    assert.deepEqual(
      (await board()).tasks.map((t) => t.id),
      ['done-100'],
    );
    assert.equal((await (await call('daily-child')).json()).tasks.length, 0);
    const day = '2026-12-17';
    const away = { child: 'a', mode: 'sick', start: day, end: day };
    assert.equal((await call('absences', away)).status, 401);
    assert.equal((await call('absences', {...away,child:'invalid'},parent)).status,400);
    const saved = await (await call('absences', away, parent)).json();
    assert.equal(saved.periods.length, 1);
    assert.equal((await call('absences', away, parent)).status, 409);
    Object.assign(task, {name:'Geschirrspüler ausräumen',frequencyType:'daily',
      assignmentRotation:{mode:'default',order:[2,3]},assignStrategy:'round_robin',nextDueDate:day+'T17:00:00Z'});
    assert.equal((await board()).tasks.find(x=>x.id==='dt-44').assigned_to,'b');
    assert.equal((await call('daily-child',{...data,grant:daily.grant,version:22})).status,403);
    await scan('tag-b');
    const profile={'X-Profile':'b'};
    const sub=await (await call('daily-child',null,profile)).json();
    assert.equal(sub.tasks[0].available,true);
    assert.equal((await call('daily-child',{...data,grant:sub.grant,version:22},profile)).status,204);
    assert.equal(posts.at(-1).body.completedBy,3);
    performer=3;
    assert.equal((await call('absences',{period:saved.periods[0].period},parent)).status,200);
    assert.equal((await board()).tasks.find(x=>x.id==='dt-44').assigned_to,'b');
    assert.equal((await (await call('daily-parent',null,parent)).json()).tasks[0].owner,'Kim');
    assert.equal((await call('daily-parent',{id:44,version:23,action:'approve'},parent)).status,204);
    await scan();
    process.env.DONETICK_TEST_IDS = '';
    assert.equal((await call('daily-child')).status, 200);
    assert.equal((await call('mode', { enabled: false }, parent)).status, 204);
    const disabled = await call('daily-child');
    assert.equal(disabled.status, 409);
    assert.match((await disabled.json()).error, /deaktiviert/);
    assert.equal((await board()).enabled, false);
    assert.equal((await call('daily-child', { ...data, grant: daily.grant, version: 22 })).status, 409);
    process.env.DONETICK_TEST_IDS = '44';
    await call('unpair', {}, parent);
    await restoreKiosk();
    assert.equal((await db.query('SELECT * FROM donetick_kiosk')).rows.length, 0);
    await scan();
    assert.equal((await call('child')).status, 403);
  },
);
