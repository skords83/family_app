const test = require('node:test');
const assert = require('node:assert/strict');
const { changeBonus, bonusView, dueNow } = require('../dist/lib/bonus');
const { shopSchema } = require('../dist/lib/shop');
const now = new Date('2026-12-18T14:00:00Z');
const children = [
  { id: 'a', name: 'Alex' },
  { id: 'b', name: 'Kim' },
];
const board = { today: '2026-12-18', tasks: [] };
test('Open duties at Berlin time block only their owner, waiting for approval does not', () => {
  const duty = { date: board.today, assigned_to: 'a', available_from: '15:00', due_time: '16:00' };
  for (const patch of [
    { pending: true },
    { assigned_to: 'b' },
    { completed_at: 'done' },
    { available_from: '15:01' },
    { due_time: '14:59' },
    { date: '2026-12-19' },
  ]) {
    assert.equal(dueNow({ ...board, tasks: [{ ...duty, ...patch }] }, 'a', now).length, 0);
  }
  assert.equal(dueNow({ ...board, tasks: [duty, { ...duty, date: '2026-12-17' }] }, 'a', now).length, 2);
  assert.throws(() => dueNow({ ...board, today: '2026-12-17' }, 'a', now));
});

test(
  'Bonus release, competing reservations, expiry, parent review and one credit per slot',
  { skip: process.env.TEST_PGLITE !== '1' },
  async (t) => {
    const { PGlite } = require('@electric-sql/pglite');
    const db = new PGlite();
    t.after(() => db.close());
    await db.exec('CREATE TABLE point_events(user_id text,points int,reason text);' + shopSchema);
    const list = (child, time = now) => bonusView(db, children, child, time);
    const get = async (key, child, time) => (await list(child, time)).find((i) => i.key === key);
    const act = (item, action, child, time = now, snapshot = board) =>
      db.transaction((tx) =>
        changeBonus(
          tx,
          children,
          { key: item.key, version: item.version, action, points: 999 },
          child,
          snapshot,
          time,
        ),
      );
    const daily = await get('extra-1', 'a');
    assert.equal((await list()).length, 37);
    assert.equal((await list('a')).length, 15);
    assert.equal(await get('extra-9:b', 'a'), undefined);
    assert.ok(await get('extra-9:a', 'a'));
    await assert.rejects(
      act(daily, 'take', 'a', now, {
        ...board,
        tasks: [{ title: 'Test', date: board.today, assigned_to: 'a' }],
      }),
      /Zuerst/,
    );
    await assert.rejects(act(daily, 'approve', 'a'));
    await act(daily, 'take', 'a');
    await assert.rejects(act(daily, 'take', 'b'));
    const held = await get(daily.key, 'a');
    assert.equal(await get(daily.key, 'b'), undefined);
    await assert.rejects(act(held, 'submit', 'b'));
    const later = new Date(+now + 1800000);
    await assert.rejects(act(held, 'submit', 'a', later));
    await act(await get(daily.key, 'b', later), 'take', 'b', later);
    await act(await get(daily.key, 'b', later), 'submit', 'b', later);
    const pending = await get(daily.key, undefined, later);
    await act(pending, 'return', undefined, later);
    await assert.rejects(act(pending, 'approve', undefined, later));
    await act(await get(daily.key, 'b', later), 'submit', 'b', later);
    const review = await get(daily.key, undefined, later);
    await act(review, 'approve', undefined, later);
    await assert.rejects(act(review, 'approve', undefined, later));
    assert.deepEqual((await db.query('SELECT user_id,points FROM point_events')).rows, [
      { user_id: 'b', points: 2 },
    ]);
    assert.equal((await get(daily.key, 'b', later)).status, 'paid');
    assert.equal(await get(daily.key, 'a', later), undefined);
    assert.equal((await get(daily.key, 'a', new Date('2026-12-18T23:00:00Z'))).status, 'open');
    for (const key of ['extra-22', 'extra-29']) {
      const closed = await get(key);
      assert.equal(await get(key, 'a'), undefined);
      await assert.rejects(act(closed, 'open', 'a'));
      await act(closed, 'open');
      await act(await get(key, 'a'), 'take', 'a');
      await act(await get(key, 'a'), 'release', 'a');
      await act(await get(key), 'close');
      assert.equal(await get(key, 'b'), undefined);
    }
    for (const id of ['a', 'b']) {
      const key = 'extra-9:' + id;
      await act(await get(key, id), 'take', id);
      await act(await get(key, id), 'submit', id);
      await act(await get(key), 'approve');
      assert.equal(await get(key, id, new Date('2026-12-20T22:59:00Z')), undefined);
      assert.equal((await get(key, id, new Date('2026-12-20T23:00:00Z'))).status, 'open');
    }
  },
);
