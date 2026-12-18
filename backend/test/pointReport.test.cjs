const test = require('node:test');
const assert = require('node:assert/strict');
const { pointReport } = require('../dist/lib/pointReport');
const { shopSchema, applyShop, loadShop } = require('../dist/lib/shop');
test(
  'Berlin posting days, cutover, shared redemptions, refunds, reserves and corrections',
  { skip: process.env.TEST_PGLITE !== '1' },
  async (t) => {
    const { PGlite } = require('@electric-sql/pglite');
    const db = new PGlite();
    t.after(() => db.close());
    await db.exec(
      `CREATE TABLE users(id text primary key,name text, role text);
 INSERT INTO users VALUES ('a','Z','child'),('b','B','child'),('p','Parent','parent');
 CREATE TABLE point_events(user_id text,points integer,reason text,created_at timestamptz DEFAULT NOW());` +
        shopSchema,
    );
    const wishes = [
      { title: 'Kino', key: 'k', amounts: { a: 4, b: 6 }, stage: 'paid' },
      { title: 'Spiel', key: 's', amounts: { a: 10 }, stage: 'refunded' },
      { title: 'Ziel', key: 'z', amounts: { a: 3 }, stage: 'open' },
    ];
    await db.query("UPDATE family_shop SET started='2026-03-15T10:00Z',wishes=$1", [JSON.stringify(wishes)]);
    await db.exec(`INSERT INTO point_events(user_id,points,external_ref,created_at) VALUES
 ('a',500,null,'2026-03-15T09:00Z'),('a',-450,'conversion:a','2026-03-15T10:00Z'),
 ('a',5,'donetick:family:5:4','2026-03-24T22:59Z'),
 ('a',3,'bonus:xx','2026-03-24T23:00Z'),('b',1,'practice:yy','2026-03-29T22:01Z'),
 ('a',-4,'wish:k:pay:a','2026-03-27T13:00Z'),('b',-6,'wish:k:pay:b','2026-03-27T13:00Z'),
 ('a',-10,'wish:s:pay:a','2026-03-16T13:00Z'),('a',10,'wish:s:refund:a','2026-03-26T13:00Z'),
 ('b',11,'manual:4','2026-03-28T15:00Z'),('p',100,'bonus:pp','2026-03-28T15:00Z');`);
    const { week, month } = await pointReport(db, await loadShop(db), '2026-03-31');
    assert.equal(week.start, '2026-03-25');
    assert.equal(week.days, 7);
    assert.deepEqual(week.total, {
      duties: 0,
      bonus: 3,
      practice: 1,
      spent: 10,
      refunds: 10,
      corrections: 11,
    });
    assert.equal(week.opening, 45);
    assert.equal(week.balance, 60);
    assert.equal(week.free, 57);
    assert.equal(week.trend[5].balance, 60);
    assert.equal(week.trend[4].balance, 59);
    assert.deepEqual(
      week.children.map((a) => a.name),
      ['B', 'Z'],
    );
    assert.deepEqual(week.rewards, [
      { title: 'Kino', count: 1, returned: 0, points: 10 },
      { title: 'Spiel', count: 0, returned: 1, points: -10 },
    ]);
    assert.equal(month.days, 17);
    assert.equal(month.opening, 50);
    assert.equal(month.total.duties, 5);
    assert.equal(month.total.spent, 20);
    assert.equal(month.trend.at(-1).balance, 60);
    const goal = { ...wishes[2], amounts: {}, subsidy: 50, price: 50, stage: 'approved', group: 'sparziel' };
    await db.query('UPDATE family_shop SET wishes=$1', [JSON.stringify([goal])]);
    const today = require('../dist/utils/date').getTodayInAppTz();
    for (const action of ['pay', 'refund']) {
      const view = await loadShop(db);
      await applyShop(db, view, { action, key: 'z', rev: view.state.rev });
      const result = await pointReport(db, await loadShop(db), today);
      assert.deepEqual(
        result.week.rewards.find((w) => w.title === 'Ziel'),
        { title: 'Ziel', count: 1, returned: action === 'pay' ? 0 : 1, points: 0 },
      );
    }
  },
);
