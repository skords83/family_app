// Layout check for the prioritised task view and the dashboard's left column.
// Run against a local frontend (`next start` or `next dev`):
//   node frontend/tests/task-priority-layout.mjs
// All /api requests are answered with synthetic fixtures; nothing reaches a backend.
// Optional: SCREENSHOT_DIR=/path BASE_URL=http://127.0.0.1:3000 CHROMIUM_PATH=/usr/bin/chromium
import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const base = process.env.BASE_URL ?? 'http://127.0.0.1:3000';
const shots = process.env.SCREENSHOT_DIR;
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
});
const today = '2026-12-23';
const tomorrow = '2026-12-24';
const colors = ['#4a9eed', '#e85d3a', '#5cb85c', '#9b59b6'];
const users = ['Mia', 'Ben', 'Lea', 'Tom'].map((name, i) => ({
  id: 'u' + (i + 1), name, role: 'child', color: colors[i], points: [40, 72, 18, 55][i], birthdate: null, avatar: ['🦊', '🐻', '🐰', '🐢'][i],
}));
let n = 0;
const task = (assigned_to, title, over = {}) => ({
  id: 'dt-' + ++n, title, assigned_to, date: today, due_time: '20:00', available_from: null,
  approval: false, pending: false, completed_at: null, points: 0, ...over,
});
const done = { completed_at: today + 'T07:30:00Z', points: 2 };
// Clock: 14:10. Mia has every group; Ben is almost done; Lea waits for a parent;
// Tom only has expired and later tasks left.
const tasks = [
  task('u1', 'Zähneputzen morgens', { available_from: '06:00', due_time: '08:00' }), // over
  task('u1', 'Brotdose ausräumen', { available_from: '13:00', due_time: '15:00' }), // now
  task('u1', 'Hausaufgaben', { available_from: '13:30', due_time: '18:00', approval: true }), // now
  task('u1', 'Geige üben', { date: '2026-12-22', available_from: '14:00', due_time: '19:00' }), // catch-up
  task('u1', 'Wäsche wegräumen', { date: '2026-12-22', available_from: '07:00', due_time: '09:00' }), // over (yesterday)
  task('u1', 'Zimmer aufräumen', { available_from: '16:00', due_time: '19:00' }), // later
  task('u1', 'Bett machen', { available_from: '17:00', due_time: '19:30' }), // later
  task('u1', 'Tisch decken', { available_from: '07:00', due_time: '07:30', ...done }),
  task('u2', 'Zähneputzen morgens', { available_from: '06:00', due_time: '08:00', ...done }),
  task('u2', 'Brotdose ausräumen', { available_from: '13:00', due_time: '15:00', ...done }),
  task('u2', 'Hausaufgaben', { available_from: '13:30', due_time: '18:00', ...done }),
  task('u2', 'Zähneputzen abends', { available_from: '18:30', due_time: '20:00' }),
  task('u3', 'Zähneputzen morgens', { available_from: '06:00', due_time: '08:00', ...done }),
  task('u3', 'Harfe üben', { available_from: '13:00', due_time: '18:00', approval: true, pending: true }),
  task('u3', 'Zimmermüll leeren', { date: '2026-12-21', available_from: '14:00', due_time: '19:00' }),
  task('u3', 'Zähneputzen abends', { available_from: '18:30', due_time: '20:00' }),
  task('u4', 'Zähneputzen morgens', { available_from: '06:00', due_time: '08:00' }),
  task('u4', 'Brotdose ausräumen', { available_from: '12:00', due_time: '13:30' }),
  task('u4', 'Bett machen', { available_from: '17:00', due_time: '19:30' }),
  task('u4', 'Zähneputzen abends', { available_from: '18:30', due_time: '20:00' }),
];
const boardState = { enabled: true, configured: true, shop: false, today, tasks };

const t = (day, hhmm) => new Date(`${day}T${hhmm}:00+01:00`).toISOString();
const event = (title, day, from, to, color, over = {}) => ({
  id: title, title, start: t(day, from), end: t(day, to), allDay: false, color, ...over,
});
const scenarios = {
  realistic: {
    calendar: {
      fetched_at: new Date('2026-12-23T14:08:00+01:00').toISOString(),
      events: [
        { id: 'ferien', title: 'Weihnachtsferien', start: '2026-12-21T00:00:00.000Z', end: '2027-01-06T00:00:00.000Z', allDay: true, color: '#10b981' },
        event('Zahnarzt Mia', today, '08:30', '09:15', '#4a9eed'),
        event('Fußballtraining Ben', today, '15:00', '16:30', '#e85d3a'),
        event('Oma kommt zum Kaffee', today, '16:30', '18:00', '#f59e0b'),
        event('Elternabend Klasse 3b', today, '19:30', '21:00', '#6366f1', { recurring: true }),
        { id: 'heiligabend', title: 'Heiligabend', start: '2026-12-24T00:00:00.000Z', end: '2026-12-25T00:00:00.000Z', allDay: true, color: '#ec4899' },
        event('Krippenspiel', tomorrow, '15:30', '16:30', '#9b59b6'),
      ],
    },
    meals: {
      fetched_at: new Date('2026-12-23T14:00:00+01:00').toISOString(),
      byDate: {
        [today]: {
          Breakfast: [{ id: 'm1', date: today, slot: 'Breakfast', recipeName: 'Porridge mit Apfel', imageUrl: null }],
          Lunch: [{ id: 'm2', date: today, slot: 'Lunch', recipeName: 'Linsensuppe', imageUrl: null }],
          Dinner: [
            { id: 'm3', date: today, slot: 'Dinner', recipeName: 'Flammkuchen', imageUrl: null },
            { id: 'm4', date: today, slot: 'Dinner', recipeName: 'Gurkensalat', imageUrl: null },
          ],
        },
      },
    },
    waste: {
      active: true,
      fetched_at: new Date('2026-12-23T03:00:00+01:00').toISOString(),
      events: ['restmuell', 'papier'].map((type) => ({ id: type, source: 'test', type, date: tomorrow, title: type, fetched_at: today })),
      next: null,
    },
    birthdays: { today: null, upcoming: [{ name: 'Opa Heinz', age: 70, daysUntil: 3 }], fetched_at: today },
  },
  empty: {
    calendar: { events: [], fetched_at: new Date('2026-12-23T14:08:00+01:00').toISOString() },
    meals: { byDate: {}, fetched_at: new Date('2026-12-23T14:00:00+01:00').toISOString() },
    waste: { active: false, events: [], next: null, fetched_at: today },
    birthdays: { today: null, upcoming: [], fetched_at: today },
  },
};

const api = (fixtures) => (route) => {
  const url = new URL(route.request().url());
  const p = url.pathname;
  if (p === '/api/donetick/pilot/board') return route.fulfill({ json: boardState });
  if (p.startsWith('/api/donetick/pilot/daily-child')) return route.fulfill({ status: 204, body: '' });
  if (p === '/api/donetick/pilot/mode') return route.fulfill({ json: { enabled: true, configured: true } });
  if (p === '/api/users') return route.fulfill({ json: users });
  const user = p.match(/^\/api\/users\/(u\d)$/);
  if (user) return route.fulfill({ json: users.find((u) => u.id === user[1]) });
  if (p === '/api/events') return route.fulfill({ status: 204, body: '' });
  if (p.startsWith('/api/widgets/calendar')) return route.fulfill({ json: fixtures.calendar });
  if (p.startsWith('/api/widgets/meals')) return route.fulfill({ json: fixtures.meals });
  if (p.startsWith('/api/widgets/birthdays')) return route.fulfill({ json: fixtures.birthdays });
  if (p.startsWith('/api/widgets/waste')) return route.fulfill({ json: fixtures.waste });
  if (p.startsWith('/api/')) return route.fulfill({ json: {} });
  if (url.origin === new URL(base).origin) return route.continue();
  // The icon webfont (same CDN as in production) keeps screenshots faithful.
  if (url.host === 'cdn.jsdelivr.net' && url.pathname.includes('@tabler/icons-webfont')) return route.continue();
  return route.abort();
};

// Expand the app shell so a screenshot shows the whole scrollable page.
const fullLength = 'html,body,body>div,main{height:auto!important;overflow:visible!important}';

// "zoom" emulates browser zoom: a larger CSS viewport at a smaller device scale.
const views = [
  { name: '1024x600', width: 1024, height: 600, kitchen: true },
  { name: '1280x800', width: 1280, height: 800, kitchen: true },
  { name: '1440x768', width: 1440, height: 768 },
  { name: '1920x1080', width: 1920, height: 1080 },
  { name: 'zoom50-1920x1080', width: 3840, height: 2160, scale: 0.5 },
  { name: 'zoom33-1920x1080', width: 5760, height: 3240, scale: 1 / 3 },
];
const errors = [];

async function open(view, fixtures) {
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: view.scale ?? 1,
    timezoneId: 'Europe/Berlin',
    locale: 'de-DE',
    serviceWorkers: 'block',
    hasTouch: !!view.kitchen,
  });
  const page = await context.newPage();
  // Workbox fails to register while service workers are blocked; ignore only that.
  page.on('pageerror', (e) => {
    if (!/reading 'waiting'/.test(e.message)) errors.push(view.name + ': ' + e.message);
  });
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource|service ?worker/i.test(m.text()))
      errors.push(view.name + ' console: ' + m.text().slice(0, 300));
  });
  await page.clock.install({ time: new Date('2026-12-23T14:10:00+01:00') });
  await page.route('**/*', api(fixtures));
  return { context, page };
}

async function checkDashboard(page, view, label) {
  await page.goto(base + '/');
  await page.getByText('Später · 2 Aufgaben').first().waitFor({ timeout: 8000 }).catch(async (e) => {
    console.log(errors);
    throw e;
  });
  const dash = await page.evaluate(() => {
    const text = (s) => [...document.querySelectorAll('span')].filter((e) => e.textContent === s).length;
    const box = (el) => el.getBoundingClientRect();
    const left = document.querySelector('section[aria-label="Termine heute"]').parentElement;
    const grid = left.parentElement;
    const blocks = [...left.children].map((c) => ({ label: c.getAttribute('aria-label') ?? c.tagName, ...box(c).toJSON() }));
    const overlaps = blocks.slice(1).filter((b, i) => b.top < blocks[i].bottom - 0.5).map((b) => b.label);
    const outside = blocks.filter((b) => b.bottom > box(left).bottom + 0.5).map((b) => b.label);
    const cards = [...grid.children[1].querySelectorAll('a[href^="/user?id="]')].map((a) => box(a).height);
    const mia = document.querySelector('a[href="/user?id=u1"]');
    return {
      scroll: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      summary: text('Später · 2 Aufgaben'),
      bett: [...mia.querySelectorAll('span')].filter((s) => s.textContent === 'Bett machen').length,
      // Expired tasks must not take room on the dashboard.
      expired: [...mia.querySelectorAll('span')].filter((s) => /Zähneputzen morgens|Wäsche wegräumen/.test(s.textContent)).length,
      miaProgress: mia.textContent.match(/\d+ von \d+ erledigt/)?.[0],
      overlaps,
      outside,
      minCard: Math.min(...cards),
      leftHeights: blocks.map((b) => b.label + ':' + Math.round(b.height)),
    };
  });
  console.log(JSON.stringify({ view: view.name, page: 'dashboard', label, ...dash }));
  assert.equal(dash.scroll, false, view.name + ': horizontal scroll on dashboard');
  assert.equal(dash.bett, 0, view.name + ': later tasks must be summarised');
  assert.equal(dash.expired, 0, view.name + ': expired tasks must not be listed on the dashboard');
  // Progress still counts every task of the day, expired ones included.
  assert.equal(dash.miaProgress, '1 von 8 erledigt', view.name);
  assert.deepEqual(dash.overlaps, [], view.name + ': overlapping blocks in the left column');
  assert.deepEqual(dash.outside, [], view.name + ': left column content cut off');
  assert.ok(dash.minCard >= 150, view.name + ': child cards got too small (' + dash.minCard + ')');
  if (shots) await page.screenshot({ path: `${shots}/${view.name}-dashboard-${label}.png` });
}

try {
  for (const view of views) {
    const { context, page } = await open(view, scenarios.realistic);

    await page.goto(base + '/user/u1');
    await page.getByRole('region', { name: 'Jetzt erledigen' }).first().waitFor();
    const child = await page.evaluate(() => {
      const regions = (name) => document.querySelectorAll(`section[aria-label="${name}"]`).length;
      const main = document.querySelector('main');
      return {
        scroll: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        vertical: main.scrollHeight <= main.clientHeight || getComputedStyle(main).overflowY === 'auto',
        order: [...document.querySelectorAll('section[aria-label]')]
          .map((s) => s.getAttribute('aria-label'))
          .filter((l) => ['Jetzt erledigen', 'Noch nachholen', 'Kommt später', 'Geschafft', 'Zeit vorbei'].includes(l)),
        lists: [...document.querySelectorAll('h3')].filter((h) => h.textContent === 'Deine Aufgaben').length,
        taskWidth: document.querySelector('section[aria-label="Jetzt erledigen"]').getBoundingClientRect().width,
      };
    });
    console.log(JSON.stringify({ view: view.name, page: 'child', ...child }));
    assert.equal(child.scroll, false, view.name + ': horizontal scroll on child page');
    assert.equal(child.vertical, true, view.name + ': child page cannot scroll vertically');
    // Exactly one task view in the right order – also covers the known duplicate-at-low-zoom report.
    assert.deepEqual(child.order, ['Jetzt erledigen', 'Noch nachholen', 'Kommt später', 'Geschafft', 'Zeit vorbei'], view.name);
    assert.equal(child.lists, 1, view.name);
    if (view.width < 1200) assert.ok(child.taskWidth > 800, view.name + ': tasks should use the full width (' + child.taskWidth + ')');
    for (const name of ['Kommt später', 'Zeit vorbei']) {
      const toggle = page.getByRole('region', { name }).getByRole('button');
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false', view.name + ': ' + name + ' should start folded');
      assert.ok((await toggle.boundingBox()).height >= 56, view.name + ': touch target too small');
    }
    if (shots) {
      await page.screenshot({ path: `${shots}/${view.name}-kinderseite.png` });
      await page.addStyleTag({ content: fullLength });
      await page.screenshot({ path: `${shots}/${view.name}-kinderseite-ganz.png`, fullPage: true });
    }
    if (view.name === '1280x800' || view.name === '1024x600') {
      await page.getByRole('region', { name: 'Kommt später' }).getByRole('button').click();
      await page.getByRole('region', { name: 'Zeit vorbei' }).getByRole('button').click();
      if (shots) await page.screenshot({ path: `${shots}/${view.name}-kinderseite-aufgeklappt.png`, fullPage: true });
      await page.reload();
      await page.getByRole('region', { name: 'Jetzt erledigen' }).first().waitFor();
    }
    // 16:00 opens "Zimmer aufräumen" without reload. Jump the wall clock and
    // keep the page active: the child page returns home after 30 s idle.
    await page.clock.setSystemTime(new Date('2026-12-23T16:00:30+01:00'));
    for (let i = 0; i < 4; i++) {
      await page.mouse.move(10 + i, 10);
      await page.clock.runFor(20_000);
    }
    await page.getByRole('region', { name: 'Jetzt erledigen' }).getByText('Zimmer aufräumen').waitFor({ timeout: 5000 });
    // ... and "Brotdose ausräumen" (until 15:00) has moved to "Zeit vorbei".
    assert.equal(await page.getByRole('region', { name: 'Zeit vorbei' }).getByLabel('3 Aufgaben').count(), 1, view.name);
    await context.close();

    const fresh = await open(view, scenarios.realistic);
    await checkDashboard(fresh.page, view, 'realistisch');
    await fresh.context.close();

    if (!view.scale) {
      const empty = await open(view, scenarios.empty);
      await checkDashboard(empty.page, view, 'leer');
      if (view.name === '1024x600') {
        await empty.page.goto(base + '/user/u3');
        await empty.page.getByRole('region', { name: 'Geschafft' }).first().waitFor();
        if (shots) await empty.page.screenshot({ path: `${shots}/${view.name}-kinderseite-wenig-aufgaben.png`, fullPage: true });
      }
      await empty.context.close();
    }
  }
  assert.deepEqual(errors, []);
  console.log('ok');
} finally {
  await browser.close();
}
