const test = require('node:test');
const assert = require('node:assert/strict');
const { practiceView, changePractice, cleanPractice } = require('../dist/lib/practice');
const { shopSchema } = require('../dist/lib/shop');

test(
  'Private goals, consensual start, scoped steps, expiry, approvals, schedule and repeat protection',
  { skip: process.env.TEST_PGLITE !== '1' },
  async (t) => {
    const { PGlite } = require('@electric-sql/pglite');
    const db = new PGlite();
    t.after(() => db.close());
    await db.exec('CREATE TABLE point_events(user_id text,points int,reason text);' + shopSchema);
    const children = [
      { id: 'a', name: 'Alex', balance: 60 },
      { id: 'b', name: 'Kim' },
    ];
    const day = '2026-12-18';
    const view = (child, today = day) => practiceView(db, children, child, today);
    const act = (action, data, child, today = day) =>
      db.transaction((tx) =>
        changePractice(tx, children, { today, owner: 'a', action, ...data }, child, today),
      );
    const choice = { kind: 'pause', agreed: true };
    assert.equal((await view('a')).people[0].goal, undefined);
    await assert.rejects(act('start', { kind: 'pause' }));
    await assert.rejects(act('start', choice, 'a'));
    await act('start', choice);
    await assert.rejects(act('start', choice));
    const a = (await view('a')).people[0];
    assert.equal(a.balance, undefined);
    assert.equal(a.goal.until, '2026-12-31');
    const id = a.goal.id;
    assert.equal(a.goal.slots.length, 2);
    assert.equal((await view('b')).people.length, 1);
    assert.ok(!JSON.stringify(await view('b')).includes('Pause'));
    await assert.rejects(act('try', { id, slot: 0 }, 'b'));
    await assert.rejects(act('try', { id, slot: 2 }, 'a'));
    await act('try', { id, slot: 1, points: 99 }, 'a');
    await assert.rejects(act('try', { id, slot: 1 }, 'a'));
    await act('try', { id, slot: 0 }, 'a');
    const pending = (await view()).people[0].pending;
    assert.equal(pending.length, 2);
    assert.equal((await db.query('SELECT * FROM point_events')).rows.length, 0);
    const confirm = { id: pending[0].id };
    await assert.rejects(act('confirm', confirm, 'a'));
    await assert.rejects(act('confirm', { ...confirm, owner: 'b' }));
    await act('confirm', confirm);
    await assert.rejects(act('confirm', confirm));
    assert.equal((await view('a')).people[0].goal.count, 1);
    await assert.rejects(act('extend', { id, agreed: true }));
    await act('start', { owner: 'b', kind: 'plan', agreed: true });
    const b = (await view('b')).people[0];
    assert.equal(b.goal.slots.length, 0);
    await assert.rejects(act('try', { id: b.goal.id, slot: 0 }, 'b'));
    await act('try', { id: b.goal.id, slot: 0 }, 'b', '2026-12-20');
    assert.equal((await view('b', '2026-12-20')).people[0].goal.count, 1);
    await act('extend', { id: b.goal.id, owner: 'b', agreed: true }, undefined, '2026-12-31');
    const after = '2027-01-01';
    await cleanPractice(db, after);
    assert.equal((await view('a', after)).people[0].goal, undefined);
    assert.equal((await view('b', after)).people[0].goal.until, '2027-01-14');
    const late = (await view(undefined, after)).people[0].pending[0];
    assert.equal(late.label, 'Persönlicher Bonus');
    await act('confirm', { id: late.id }, undefined, after);
    await cleanPractice(db, after);
    assert.equal((await db.query("SELECT * FROM practice_steps WHERE owner='a'")).rows.length, 0);
    const entries = (await db.query('SELECT * FROM point_events')).rows;
    assert.equal(entries.length, 2);
    for (const e of entries) {
      assert.equal(e.reason, 'Persönlicher Bonus');
      assert.equal(e.points, 1);
      assert.equal(e.user_id, 'a');
      assert.match(e.external_ref, /^practice:[a-f0-9-]{36}$/);
    }
    await act('stop', { id: b.goal.id }, 'b', after);
    assert.equal((await view('b', after)).people[0].goal, undefined);
  },
);
