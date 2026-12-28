const test = require('node:test');
const assert = require('node:assert/strict');
const { shopSchema, applyShop, loadShop, present, cinemaSummary } = require('../dist/lib/shop');
test(
  '10:1, shared reserves, cinema, rollback, replay, refund, private views',
  { skip: process.env.TEST_PGLITE !== '1' },
  async (t) => {
    const { PGlite } = require('./database.cjs');
    const db = new PGlite();
    t.after(() => db.close());
    process.env.DONETICK_URL = 'https://mock.test';
    process.env.DONETICK_API_TOKEN = 'test';
    await db.exec(
      `CREATE TABLE users(id text primary key,name text, role text);
 CREATE TABLE point_events(user_id text,points int,reason text);
 CREATE TABLE reward_claims(approved_at timestamptz,rejected_at timestamptz);
 INSERT INTO users VALUES ('a','A','child'),('b','B','child'),('p','P','parent');
 INSERT INTO point_events VALUES('a',505,'old'),('b',594,'old'),('p',700,'old');
 INSERT INTO reward_claims DEFAULT VALUES;` + shopSchema,
    );
    const view = () => loadShop(db);
    const run = async (body, child) =>
      db.transaction(async (tx) => {
        const v = await loadShop(tx, true);
        await applyShop(tx, v, { rev: v.state.rev, ...body }, child);
      });
    const start = { action: 'activate', preview: (await view()).preview, confirm: true };
    await assert.rejects(run(start));
    await db.exec('UPDATE reward_claims SET approved_at=now()');
    await assert.rejects(run(start));
    start.preview = (await view()).preview;
    await run(start);
    await assert.rejects(run(start));
    const free = async () => (await view()).accounts.map((a) => a.free);
    assert.deepEqual(await free(), [51, 59]);
    assert.equal((await db.query("SELECT points FROM point_events WHERE user_id='p'")).rows[0].points, 700);
    const movie = {
      action: 'cinema',
      date: '2026-12-19',
      mode: 'children',
      items: ['kino-02', 'kino-03'],
    };
    await run(movie);
    await assert.rejects(run(movie));
    const key = async (id) => (await view()).state.wishes.find((x) => x.id === id).key;
    const film = await key('kino-01'),
      corn = await key('kino-02'),
      chips = await key('kino-03');
    const pledge = (key, amount, user = 'a', args = {}) =>
      run({ action: 'contribute', key, amount, ...args }, user);
    await pledge(film, 5, 'a', { user: 'b' });
    await pledge(film, 10, 'b');
    await assert.rejects(pledge(film, 0));
    await pledge(corn, 10);
    await pledge(chips, 7);
    const strip = cinemaSummary((await view()).state);
    assert.deepEqual(
      strip.items.map((x) => [x.title, x.saved, x.goal]),
      [
        ['Film aussuchen', 15, 15],
        ['Süßes Popcorn', 10, 10],
        ['Chips', 7, 10],
      ],
    );
    assert.equal(strip.saved, 32);
    assert.deepEqual(Object.keys(strip.items[0]).sort(), ['goal', 'id', 'saved', 'stage', 'title']);
    assert.deepEqual(await free(), [29, 49]);
    const own = present(await view(), 'a');
    assert.ok(!own.accounts && !own.wishes[0].amounts);
    await assert.rejects(run({ action: 'pay', key: film }));
    await assert.rejects(run({ action: 'approve', key: film }));
    await run({ action: 'propose', detail: 'Film' }, 'a');
    assert.equal(cinemaSummary((await view()).state).title, '');
    await assert.rejects(run({ action: 'approveFilm' }));
    await run({ action: 'agree' }, 'b');
    await run({ action: 'returnFilm' });
    assert.deepEqual(await free(), [29, 49]);
    await run({ action: 'propose', detail: 'Anderer Film' }, 'b');
    await run({ action: 'agree' }, 'a');
    await run({ action: 'approveFilm' });
    await run({ action: 'approve', key: corn });
    await db.exec("ALTER TABLE point_events ADD CONSTRAINT injected CHECK (user_id!='b' OR points != -10)");
    await assert.rejects(run({ action: 'pay', key: film }));
    assert.equal((await view()).accounts[0].balance, 51);
    await db.exec('ALTER TABLE point_events DROP CONSTRAINT injected');
    for (const k of [film, corn]) await run({ action: 'pay', key: k });
    await assert.rejects(run({ action: 'pay', key: film }));
    await run({ action: 'end' });
    assert.deepEqual(await free(), [36, 49]);
    await run({ action: 'refund', key: film });
    await assert.rejects(run({ action: 'refund', key: film }));
    assert.deepEqual(await free(), [41, 59]);
    await run({ action: 'goal', offer: 'sparziel-02' });
    const goal = await key('sparziel-02');
    await pledge(goal, 20);
    await pledge(goal, 0);
    await pledge(goal, 40);
    await assert.rejects(run({ action: 'subsidy', key: goal, amount: 21 }));
    await assert.rejects(run({ action: 'subsidy', key: goal, amount: 10 }, 'b'));
    await run({ action: 'subsidy', key: goal, amount: 10 });
    assert.equal(present(await view(), 'a').wishes[0].paid, 50);
    await run({ action: 'subsidy', key: goal, amount: 0 });
    await assert.rejects(run({ action: 'adjust', amount: -2, user: 'a', detail: 'x' }));
    await assert.rejects(run({ action: 'contribute', offer: 'persoenlich-01', amount: 5 }, 'a'));
    const rev = (await view()).state.rev;
    const clicks = await Promise.allSettled([pledge(goal, 10, 'b', { rev }), pledge(goal, 10, 'b', { rev })]);
    assert.equal(clicks.filter((c) => c.status === 'fulfilled').length, 1);
    await run({ action: 'cancel', key: goal });
    await run({ action: 'contribute', offer: 'persoenlich-01', amount: 5 }, 'a');
    assert.equal(present(await view(), 'b').wishes.length, 0);
    assert.deepEqual(await free(), [36, 59]);
    await run({ action: 'goal', offer: 'sparziel-01' });
    const target = await key('sparziel-01');
    await pledge(target, 15);
    await run({ action: 'subsidy', key: target, amount: 35 });
    await run({ action: 'approve', key: target });
    await assert.rejects(run({ action: 'subsidy', key: target, amount: 0 }));
    await run({ action: 'pay', key: target });
    assert.deepEqual(await free(), [21, 59]);
    await run({ action: 'refund', key: target });
    assert.deepEqual(await free(), [36, 59]);
    assert.equal((await db.query("SELECT points FROM point_events WHERE user_id='p'")).rows[0].points, 700);
    const open = (mode, day, detail = '') =>
      run({ action: 'cinema', date: '2026-12-' + day, mode, detail, items: [] });
    await assert.rejects(open('parents', 20));
    await open('parents', 20, 'Unser Film');
    assert.equal(present(await view(), 'a').selection.title, 'Unser Film');
    await assert.rejects(run({ action: 'setTitle', detail: 'x' }, 'a'));
    await run({ action: 'end' });
    await open('family', 21);
    await run({ action: 'setTitle', detail: 'Gemeinsamer Film' });
    await run({ action: 'end' });
    await open('rotation', 22);
    await assert.rejects(run({ action: 'propose', detail: 'Film' }, 'b'));
    await run({ action: 'propose', detail: 'Film' }, 'a');
    assert.equal(cinemaSummary((await view()).state).title, '');
    await run({ action: 'approveFilm' });
    await run({ action: 'end' });
    await open('rotation', 23);
    assert.ok(present(await view(), 'b').selection.canChoose);
    await run({ action: 'end' });
    assert.equal(present(await view()).nextTurn, 'B');
    await db.exec(
      "INSERT INTO users VALUES ('c','C','child'); INSERT INTO point_events VALUES('c',30,'new')",
    );
    await run({ ...movie, date: '2026-12-24' });
    const choice = await key('kino-01');
    await pledge(choice, 5);
    await pledge(choice, 5, 'b');
    await assert.rejects(pledge(choice, 5, 'c'));
    await pledge(choice, 0, 'b');
    await pledge(choice, 10, 'c');
    await assert.rejects(run({ action: 'propose', detail: 'Film' }, 'b'));
    await pledge(await key('kino-03'), 3, 'b');
    await run({ action: 'cancel', key: choice });
    assert.ok(!cinemaSummary((await view()).state).items.some((i) => i.id === 'kino-01'));
    assert.equal(present(await view()).selection.mode, 'family');
    assert.deepEqual(await free(), [36, 56, 30]);
    await run({ action: 'end' });
    assert.deepEqual(await free(), [36, 59, 30]);
    await run({ ...movie, date: '2026-12-25' });
    const oldChoice = await key('kino-01');
    await pledge(oldChoice, 15);
    await db.exec('ALTER TABLE family_shop DROP COLUMN selection, DROP COLUMN last_turn;' + shopSchema);
    assert.equal(present(await view()).selection.mode, 'legacy');
    await run({ action: 'approve', key: oldChoice });
    await run({ action: 'end' });
    assert.deepEqual(await free(), [36, 59, 30]);
  },
);

test('Board shows only posted credits matching both child and completion', {
  skip: process.env.TEST_PGLITE !== '1',
}, async (t) => {
  const { PGlite } = require('./database.cjs');
  const db = new PGlite();
  await db.exec(require('../dist/db/support').supportSchema);
  t.after(() => db.close());
  const { pool } = require('../dist/db/pool');
  const source = require('../dist/lib/donetick');
  const { readBoard } = require('../dist/lib/donetickBoard');
  await db.exec(`CREATE TABLE users(id text,name text,role text);
    INSERT INTO users VALUES('a','Alex','child');
    CREATE TABLE point_events(user_id text,points int,external_ref text);
    INSERT INTO point_events VALUES('b',7,'donetick:family:42:1'),('a',9,'donetick:family:43:2');`);
  t.mock.method(pool, 'query', (sql, args) => db.query(sql, args));
  t.mock.method(source, 'checkedOrigin', () => 'https://mock.test');
  t.mock.method(source, 'linkChildren', () => [{ id: 'a', remote: 3 }]);
  t.mock.method(source, 'fetchTaskData', async () => ({
    snapshot: { tasks: [{ id: 42, title: 'Test', points: 10 }] },
  }));
  t.mock.method(source, 'fetchHistory', async () => ({
    res: [1, 2, 2].map(id => ({
      id, status: 1, choreId: 42, completedBy: 3, performedAt: new Date().toISOString(),
    })),
  }));
  const points = async (enabled) => (await readBoard(enabled)).tasks.map(task => task.points);
  assert.deepEqual(await points(true), [0, 0]);
  await db.exec("INSERT INTO point_events VALUES('a',4,'donetick:family:42:2')");
  assert.deepEqual(await points(true), [0, 4]);
  assert.deepEqual(await points(false), [0, 0]);
});

test('one personal saving target per child, no reserve until redemption, parent approval and ledger', { skip: process.env.TEST_PGLITE !== '1' }, async (t) => {
  const { PGlite } = require('./database.cjs');
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`CREATE TABLE users(id text primary key,name text, role text);
    CREATE TABLE point_events(user_id text,points int,reason text);
    CREATE TABLE reward_claims(approved_at timestamptz,rejected_at timestamptz);
    INSERT INTO users VALUES ('a','A','child'),('b','B','child'),('p','P','parent');
    INSERT INTO point_events VALUES('a',18,'opening'),('b',60,'opening');` + shopSchema);
  await db.exec('UPDATE family_shop SET started=now()');
  const view = () => loadShop(db);
  const run = (body, child) => db.transaction(async tx => {
    const v = await loadShop(tx, true);
    await applyShop(tx, v, { rev: v.state.rev, ...body }, child);
  });
  const a = async () => (await view()).accounts.find(x => x.id === 'a');
  await run({ action: 'personalGoalPropose', user: 'b', detail: '3D-Druck', price: 1, icon: 'persoenlich-08' }, 'a');
  const w = (await view()).state.wishes[0];
  const key = w.key;
  assert.equal(w.owner, 'a');
  assert.equal(w.price, 0);
  assert.equal(present(await view(), 'b').wishes.length, 0);
  assert.equal(present(await view(), 'a').wishes[0].stage, 'proposed');
  assert.equal((await a()).free, 18);
  await assert.rejects(run({ action: 'personalGoalPropose', detail: 'Noch etwas' }, 'a'));
  await assert.rejects(run({ action: 'personalGoalConfirm', key, price: 1 }, 'a'));
  await assert.rejects(run({ action: 'personalGoalCreate', user: 'p', detail: 'Nicht Kind', price: 40 }));
  await assert.rejects(run({ action: 'personalGoalConfirm', key, price: 0 }));
  await run({ action: 'personalGoalConfirm', key, price: 40 });
  await assert.rejects(run({ action: 'personalGoalRedeem', key }, 'a'));
  await assert.rejects(run({ action: 'personalGoalRedeem', key }, 'b'));
  await assert.rejects(run({ action: 'contribute', key, amount: 10 }, 'a'));
  assert.equal((await a()).reserved, 0);
  await run({ action: 'adjust', user: 'a', detail: 'Test', amount: 32 });
  assert.equal((await a()).free, 50);
  await run({ action: 'contribute', offer: 'persoenlich-05', amount: 20 }, 'a');
  assert.equal((await a()).free, 30);
  await assert.rejects(run({ action: 'personalGoalRedeem', key }, 'a'));
  const other = (await view()).state.wishes.find(x => x.id === 'persoenlich-05').key;
  await run({ action: 'cancel', key: other });
  await run({ action: 'personalGoalRedeem', key }, 'a');
  assert.equal((await a()).free, 10);
  assert.equal((await a()).balance, 50);
  await assert.rejects(run({ action: 'personalGoalRedeem', key }, 'a'));
  await assert.rejects(run({ action: 'pay', key }));
  await run({ action: 'approve', key });
  await run({ action: 'pay', key });
  assert.equal((await a()).balance, 10);
  assert.equal((await a()).reserved, 0);
  await assert.rejects(run({ action: 'pay', key }));
  await run({ action: 'refund', key });
  assert.equal((await a()).balance, 50);
  await run({ action: 'personalGoalCreate', user: 'a', detail: 'Neues Ziel', price: 20 });
  const newKey = (await view()).state.wishes[0].key;
  await assert.rejects(run({action:'personalGoalEdit',key:newKey,detail:'Fremd',price:1},'a'));
  await run({action:'personalGoalEdit',key:newKey,detail:'Geändert',price:25});
  assert.equal((await view()).state.wishes[0].price,25);
  await run({action:'personalGoalRedeem',key:newKey},'a');
  await assert.rejects(run({action:'personalGoalEdit',key:newKey,detail:'Nach Reservierung',price:1}));
  await run({ action: 'cancel', key: newKey });
  assert.equal((await a()).free, 50);
});

test('catalog is read-only and direct NFC switch invalidates the previous shop grant', { skip: process.env.TEST_PGLITE !== '1' }, async (t) => {
  const { PGlite } = require('./database.cjs');
  const db = new PGlite();
  t.after(() => db.close());
  const express = require('express');
  const { pool } = require('../dist/db/pool');
  const { shopRouter } = require('../dist/routes/shop');
  const { markActive } = require('../dist/lib/shop');
  const { pair, beginScan, restoreKiosk } = require('../dist/lib/donetickKiosk');
  const { generateSiteSessionToken, generateParentToken, requireParentAuth } = require('../dist/middleware/auth');
  await db.exec(`CREATE TABLE users(id text primary key,name text, role text);
    CREATE TABLE point_events(user_id text,points int,reason text);
    CREATE TABLE reward_claims(approved_at timestamptz,rejected_at timestamptz);
    CREATE TABLE donetick_kiosk(singleton boolean primary key DEFAULT true,device_hash text,session_hash text);
    INSERT INTO users VALUES ('a','A','child'),('b','B','child');
    INSERT INTO point_events VALUES('a',50,'opening'),('b',60,'opening');` + shopSchema);
  await db.exec('UPDATE family_shop SET started=now()');
  t.mock.method(pool,'query',(sql,args)=>db.query(sql,args));
  t.mock.method(pool,'connect',async()=>({query:(sql,args)=>db.query(sql,args),release(){}}));
  await restoreKiosk();
  markActive();
  process.env.JWT_SECRET = 'fixture-shop';
  const app = express().use(express.json());
  app.post('/pair',requireParentAuth,async(req,res)=>{ if(await pair(req,res))res.sendStatus(204); else res.sendStatus(403); });
  app.use('/shop',shopRouter);
  const server = app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>server.close());
  const base='http://127.0.0.1:'+server.address().port;
  const session='family_session='+generateSiteSessionToken('p');
  const auth='Bearer '+generateParentToken('p');
  const pairing=await fetch(base+'/pair',{method:'POST',headers:{cookie:session,Authorization:auth}});
  assert.equal(pairing.status,204);
  const cookie=session+'; '+pairing.headers.get('set-cookie').split(';')[0];
  const call=(path,profile,body,extra={})=>fetch(base+'/shop/'+path,{
    method:body?'POST':'GET',headers:{cookie,'X-Profile':profile,'X-Family-Action':'1','Content-Type':'application/json',...extra},body:body&&JSON.stringify(body)
  });
  const catalog=await (await fetch(base+'/shop/catalog')).json();
  assert.deepEqual(Object.keys(catalog).sort(),['active','catalog']);
  assert.ok(catalog.active && catalog.catalog.length>0);
  assert.equal((await call('catalog','a',{})).status,404);
  assert.equal((await call('child','a')).status,403);
  beginScan()('a');
  const a=await (await call('child','a')).json();
  assert.equal(a.me.id,'a');
  assert.equal((await call('child','a',{action:'personalGoalPropose',detail:'Druck',rev:a.rev,grant:a.grant})).status,204);
  const a2=await (await call('child','a')).json();
  const key=a2.wishes.find(w=>w.group==='individual').key;
  assert.equal((await call('parent','a',{action:'personalGoalConfirm',key,price:40,rev:a2.rev})).status,401);
  assert.equal((await call('parent','a',{action:'personalGoalConfirm',key,price:40,rev:a2.rev},{Authorization:auth})).status,204);
  beginScan()('b');
  assert.equal((await call('child','a')).status,403);
  const b=await (await call('child','b')).json();
  assert.equal(b.me.id,'b');
  assert.ok(!b.wishes.some(w=>w.key===key));
  assert.equal((await call('child','b',{action:'personalGoalRedeem',key,rev:b.rev,grant:a2.grant})).status,403);
  assert.equal((await call('child','b',{action:'personalGoalRedeem',key,rev:b.rev,grant:b.grant})).status,409);
  assert.equal((await call('child','a',{action:'personalGoalRedeem',key,rev:b.rev,grant:a2.grant})).status,403);
  beginScan()('a');
  const current=await (await call('child','a')).json();
  assert.equal((await call('child','a',{action:'personalGoalRedeem',key,rev:current.rev,grant:current.grant})).status,204);
  assert.equal((await (await call('child','a')).json()).me.free,10);
});
