// Layout check for the prioritised task view (child page and dashboard).
// Run against a local frontend (`npm run dev:frontend` or `next start`):
//   node frontend/tests/task-priority-layout.mjs
// All /api requests are answered with fixtures; nothing reaches a backend.
// Optional: SCREENSHOT_DIR=/path BASE_URL=http://127.0.0.1:3000
import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const base = process.env.BASE_URL ?? 'http://127.0.0.1:3000';
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
});
const today = '2026-12-23';
const colors = ['#4a9eed', '#e85d3a', '#5cb85c', '#9b59b6'];
const users = ['Mia', 'Ben', 'Lea', 'Tom'].map((name, i) => ({
  id: 'u' + (i + 1), name, role: 'child', color: colors[i], points: 40 + i, birthdate: null, avatar: null,
}));
let n = 0;
const task = (assigned_to, title, over = {}) => ({
  id: 'dt-' + ++n, title, assigned_to, date: today, due_time: '20:00', available_from: null,
  approval: false, pending: false, completed_at: null, points: 0, ...over,
});
const tasks = users.flatMap((u) => [
  task(u.id, 'Zähneputzen morgens', { available_from: '06:00', due_time: '08:00' }),
  task(u.id, 'Brotdose ausräumen', { available_from: '13:00', due_time: '15:00' }),
  task(u.id, 'Hausaufgaben', { available_from: '13:30', due_time: '18:00', approval: true }),
  task(u.id, 'Geige üben', { date: '2026-12-22', available_from: '14:00', due_time: '19:00' }),
  task(u.id, 'Zimmer aufräumen', { available_from: '16:00', due_time: '19:00' }),
  task(u.id, 'Bett machen', { available_from: '17:00', due_time: '19:30' }),
  task(u.id, 'Zähneputzen abends', { available_from: '18:30', due_time: '20:00' }),
  task(u.id, 'Wäsche wegräumen', { available_from: '07:00', due_time: '09:00', completed_at: today + 'T07:30:00Z', points: 2 }),
]);
const boardState = { enabled: true, configured: true, shop: false, today, tasks };

function api(route) {
  const url = new URL(route.request().url());
  const p = url.pathname;
  if (p === '/api/donetick/pilot/board') return route.fulfill({ json: boardState });
  if (p.startsWith('/api/donetick/pilot/daily-child')) return route.fulfill({ status: 204, body: '' });
  if (p === '/api/donetick/pilot/mode') return route.fulfill({ json: { enabled: true, configured: true } });
  if (p === '/api/users') return route.fulfill({ json: users });
  const user = p.match(/^\/api\/users\/(u\d)$/);
  if (user) return route.fulfill({ json: users.find((u) => u.id === user[1]) });
  if (p === '/api/events') return route.fulfill({ status: 204, body: '' });
  if (p.startsWith('/api/widgets/calendar')) return route.fulfill({ json: { events: [], fetched_at: today } });
  if (p.startsWith('/api/widgets/meals')) return route.fulfill({ json: { byDate: {}, fetched_at: today } });
  if (p.startsWith('/api/widgets/birthdays')) return route.fulfill({ json: { today: null, upcoming: [], fetched_at: today } });
  if (p.startsWith('/api/widgets/waste')) return route.fulfill({ json: { events: [], fetched_at: today } });
  if (p.startsWith('/api/')) return route.fulfill({ json: {} });
  return url.origin === new URL(base).origin ? route.continue() : route.abort();
}

// "zoom" emulates browser zoom: a larger CSS viewport at a smaller device scale.
const views = [
  { name: 'kitchen-1280x800', width: 1280, height: 800 },
  { name: 'kitchen-1024x600', width: 1024, height: 600 },
  { name: 'desktop-1920x1080', width: 1920, height: 1080 },
  { name: 'desktop-1440x768', width: 1440, height: 768 },
  { name: 'zoom50-1920x1080', width: 3840, height: 2160, scale: 0.5 },
  { name: 'zoom33-1920x1080', width: 5760, height: 3240, scale: 1 / 3 },
];
const errors = [];
try {
  for (const view of views) {
    const context = await browser.newContext({
      viewport: { width: view.width, height: view.height },
      deviceScaleFactor: view.scale ?? 1,
      timezoneId: 'Europe/Berlin',
      serviceWorkers: 'block',
      hasTouch: view.name.startsWith('kitchen'),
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
    await page.route('**/*', api);

    await page.goto(base + '/user/u1');
    await page.getByRole('region', { name: 'Jetzt erledigen' }).first().waitFor();
    const child = await page.evaluate(() => {
      const regions = (name) => document.querySelectorAll(`section[aria-label="${name}"]`).length;
      return {
        scroll: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        now: regions('Jetzt erledigen'),
        back: regions('Noch nachholen'),
        later: regions('Kommt später'),
        done: regions('Geschafft'),
        lists: [...document.querySelectorAll('h3')].filter((h) => h.textContent === 'Deine Aufgaben').length,
      };
    });
    console.log(JSON.stringify({ view: view.name, page: 'child', ...child }));
    assert.equal(child.scroll, false, view.name + ': horizontal scroll on child page');
    // Exactly one task view – also covers the known duplicate-at-low-zoom report.
    assert.deepEqual([child.now, child.back, child.later, child.done, child.lists], [1, 1, 1, 1, 1], view.name);
    const later = page.getByRole('region', { name: 'Kommt später' }).getByRole('button');
    assert.equal(await later.getAttribute('aria-expanded'), 'false');
    const box = await later.boundingBox();
    assert.ok(box.height >= 56, view.name + ': touch target too small');
    if (process.env.SCREENSHOT_DIR)
      await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${view.name}-child.png`, fullPage: true });
    await later.click();
    assert.equal(await later.getAttribute('aria-expanded'), 'true');
    if (process.env.SCREENSHOT_DIR && view.name === 'kitchen-1280x800')
      await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${view.name}-child-later-open.png`, fullPage: true });
    // 16:00 opens "Zimmer aufräumen" without reload. Jump the wall clock and
    // keep the page active: the child page returns home after 30 s idle.
    await page.clock.setSystemTime(new Date('2026-12-23T16:00:30+01:00'));
    for (let i = 0; i < 4; i++) {
      await page.mouse.move(10 + i, 10);
      await page.clock.runFor(20_000);
    }
    await page
      .getByRole('region', { name: 'Jetzt erledigen' })
      .getByText('Zimmer aufräumen')
      .waitFor({ timeout: 5000 });

    await page.goto(base + '/');
    await page.getByText('Später · 2 Aufgaben').first().waitFor({ timeout: 8000 }).catch(async (e) => {
      console.log(errors);
      throw e;
    });
    const dash = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      summary: [...document.querySelectorAll('span')].filter((s) => s.textContent === 'Später · 2 Aufgaben').length,
      bett: [...document.querySelectorAll('span')].filter((s) => s.textContent === 'Bett machen').length,
    }));
    console.log(JSON.stringify({ view: view.name, page: 'dashboard', ...dash }));
    assert.equal(dash.scroll, false, view.name + ': horizontal scroll on dashboard');
    assert.equal(dash.bett, 0, view.name + ': later tasks must be summarised');
    if (process.env.SCREENSHOT_DIR)
      await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${view.name}-dashboard.png` });
    await context.close();
  }
  assert.deepEqual(errors, []);
  console.log('ok');
} finally {
  await browser.close();
}
