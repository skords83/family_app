// Norish free-text meal entries ("notes", ?include=notes) next to planned recipes.
// The fixtures mirror the shape of the production entries of 25./26.12.2026,
// with made-up ids.
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

process.env.NORISH_URL = 'https://norish.test';
process.env.NORISH_API_KEY = 'test-key';

const { normalizePlannedItems } = require('../dist/widgets/norish');

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function recipe(n, date, slot, sortOrder, name, extra = {}) {
  return {
    id: id(n), date, slot, sortOrder, itemType: 'recipe', recipeId: id(900 + n), title: null, version: 1,
    recipeName: name, recipeImage: `/recipes/${n}/image.jpg`, servings: 4, calories: 650, ...extra,
  };
}
function note(n, date, slot, sortOrder, title, extra = {}) {
  return {
    id: id(n), date, slot, sortOrder, itemType: 'note', recipeId: null, title, version: 1,
    recipeName: null, recipeImage: null, servings: null, calories: null, ...extra,
  };
}

// Norish order: date, slot, sortOrder.
const production = () => [
  note(1, '2026-12-25', 'Dinner', 0, 'Essen im Restaurant'),
  recipe(2, '2026-12-26', 'Dinner', 0, 'Piroggen mit Sauerkraut-Pilz-Füllung'),
  note(3, '2026-12-26', 'Dinner', 1, 'Pommes'),
  note(4, '2026-12-26', 'Dinner', 2, 'Fischstäbchen'),
];

test('notes are kept as planned entries in Norish order', () => {
  const items = normalizePlannedItems(production());
  assert.deepEqual(items.map(i => [i.date, i.slot, i.itemType, i.title ?? i.recipeName]), [
    ['2026-12-25', 'Dinner', 'note', 'Essen im Restaurant'],
    ['2026-12-26', 'Dinner', 'recipe', 'Piroggen mit Sauerkraut-Pilz-Füllung'],
    ['2026-12-26', 'Dinner', 'note', 'Pommes'],
    ['2026-12-26', 'Dinner', 'note', 'Fischstäbchen'],
  ]);
});

test('a note carries no recipe data, a recipe keeps its data', () => {
  const [restaurant, piroggen] = normalizePlannedItems([
    // Even if a payload sent recipe fields for a note, none of them reach the app.
    note(1, '2026-12-25', 'Dinner', 0, 'Essen im Restaurant', { servings: 2, calories: 300, recipeImage: '/x.jpg' }),
    recipe(2, '2026-12-26', 'Dinner', 0, 'Piroggen'),
  ]);
  assert.equal(restaurant.recipeId, null);
  assert.equal(restaurant.recipeName, null);
  assert.equal(restaurant.imageUrl, null);
  assert.equal(restaurant.servings, null);
  assert.equal(restaurant.calories, null);
  assert.equal(piroggen.title, null);
  assert.equal(piroggen.servings, 4);
  assert.equal(piroggen.calories, 650);
  assert.equal(piroggen.imageUrl,
    '/api/widgets/meals/image?url=' + encodeURIComponent('https://norish.test/recipes/2/image.jpg'));
});

test('month and week overlap is deduplicated and sorted by date, then sortOrder', () => {
  const [restaurant, piroggen, pommes, fisch] = production();
  // Week list repeats entries and arrives out of order.
  const items = normalizePlannedItems([fisch, piroggen, restaurant, pommes, piroggen, fisch]);
  assert.deepEqual(items.map(i => i.id), [restaurant.id, piroggen.id, pommes.id, fisch.id]);
});

test('payloads without itemType (older Norish, old cache) stay recipes', () => {
  const legacy = recipe(5, '2026-12-27', 'Lunch', 0, 'Linsensuppe');
  delete legacy.itemType;
  delete legacy.title;
  const [item] = normalizePlannedItems([legacy]);
  assert.equal(item.itemType, 'recipe');
  assert.equal(item.title, null);
  assert.equal(item.recipeName, 'Linsensuppe');
});

test('GET /api/widgets/meals asks for notes and follows edits and deletions', { skip: process.env.TEST_PGLITE !== '1' }, async t => {
  const { PGlite } = require('./database.cjs');
  const db = new PGlite();
  t.after(() => db.close());
  const { schema } = require('../dist/db/schema');
  await db.exec(schema.match(/CREATE TABLE IF NOT EXISTS widget_cache [^;]+;/g).join('\n'));
  const { pool } = require('../dist/db/pool');
  t.mock.method(pool, 'query', db.query.bind(db));

  const { norishRouter } = require('../dist/widgets/norish');
  const app = express();
  app.use(express.json(), norishRouter);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await require('node:events').once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = fetch;

  let plan = production();
  let down = false;
  const calls = [];
  t.mock.method(global, 'fetch', async url => {
    calls.push(String(url));
    if (down) return new Response('unavailable', { status: 503 });
    const path = new URL(url).pathname;
    // Month and week both cover the two days, like 22.–28.12. inside December.
    if (path.endsWith('/month') || path.endsWith('/week') || path.endsWith('/today')) {
      return Response.json(plan);
    }
    return new Response('not found', { status: 404 });
  });
  const read = async range => (await request(`${base}/?range=${range}`)).json();
  const names = (body, date) => (body.byDate[date]?.Dinner ?? []).map(i => i.title ?? i.recipeName);

  // 1. Initial fetch: notes requested, note-only day present, order kept.
  let body = await read('month');
  assert.ok(calls.length >= 2);
  for (const url of calls) assert.match(url, /\/api\/v1\/planned-recipes\/(month|week)\?include=notes$/);
  assert.equal(body.from_cache, false);
  assert.deepEqual(Object.keys(body.byDate).sort(), ['2026-12-25', '2026-12-26']);
  assert.deepEqual(names(body, '2026-12-25'), ['Essen im Restaurant']);
  assert.deepEqual(names(body, '2026-12-26'), ['Piroggen mit Sauerkraut-Pilz-Füllung', 'Pommes', 'Fischstäbchen']);
  assert.equal(body.byDate['2026-12-25'].Dinner[0].itemType, 'note');

  // 2. A note is renamed and another one is deleted in Norish.
  plan = production()
    .filter(i => i.title !== 'Fischstäbchen')
    .map(i => (i.title === 'Pommes' ? { ...i, title: 'Pommes rot-weiß', version: 2 } : i));
  body = await read('month');
  assert.deepEqual(names(body, '2026-12-26'), ['Piroggen mit Sauerkraut-Pilz-Füllung', 'Pommes rot-weiß']);

  // 3. The only note of a day is deleted: the day disappears.
  plan = plan.filter(i => i.date !== '2026-12-25');
  body = await read('month');
  assert.equal(body.byDate['2026-12-25'], undefined);

  // 4. Norish outage: the last plan comes from the cache, notes included.
  down = true;
  body = await read('month');
  assert.equal(body.from_cache, true);
  assert.deepEqual(names(body, '2026-12-26'), ['Piroggen mit Sauerkraut-Pilz-Füllung', 'Pommes rot-weiß']);

  // 5. A cache written before notes existed (no itemType/title) still loads.
  // Shape of a cached item before notes: already parsed, so imageUrl is set.
  const legacy = { ...recipe(6, '2026-12-27', 'Lunch', 0, 'Linsensuppe'), imageUrl: null };
  delete legacy.itemType;
  delete legacy.title;
  await db.query(`UPDATE widget_cache SET data = $1 WHERE widget_type = 'meals_month'`, [JSON.stringify([legacy])]);
  body = await read('month');
  assert.equal(body.from_cache, true);
  assert.equal(body.byDate['2026-12-27'].Lunch[0].itemType, 'recipe');
  assert.equal(body.byDate['2026-12-27'].Lunch[0].recipeName, 'Linsensuppe');

  // 6. today/week ask for notes as well.
  down = false;
  calls.length = 0;
  await read('today');
  await read('week');
  assert.deepEqual(calls.map(u => new URL(u).pathname + new URL(u).search), [
    '/api/v1/planned-recipes/today?include=notes',
    '/api/v1/planned-recipes/week?include=notes',
  ]);
});
