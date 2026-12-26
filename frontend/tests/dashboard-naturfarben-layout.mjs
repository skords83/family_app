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
const colors = ['#B69A60', '#BA8C96', '#799E96', '#9B89B2'];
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
users[3].birthdate = '2021-08-01';
users.push({id:'p1',name:'Eltern 1',role:'parent',avatar:'👩',color:'#9b8ba8',points:0},{id:'p2',name:'Eltern 2',role:'parent',avatar:'👨',color:'#789b88',points:0});
const boardState = { enabled: true, configured: true, shop: false, today, tasks, schoolHint:'Weihnachtsferien', cinema: { date: tomorrow, title: 'Gemeinsamer Filmabend', mode:'family', saved:65, goal:100, items:[{id:'kino-08',title:'Kinokarten',saved:40,goal:60,stage:'open'},{id:'popcorn',title:'Popcorn',saved:25,goal:40,stage:'open'}] } };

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

const api = (fixtures, state = boardState, time = '14:10') => (route) => {
  const url = new URL(route.request().url());
  const p = url.pathname;
  if (p.startsWith('/api/') && !['GET','HEAD'].includes(route.request().method())) throw new Error('Unexpected API write: ' + p);
  if (p === '/api/donetick/pilot/board') return route.fulfill({ json: state });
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
  if (p.startsWith('/api/widgets/weather')) return route.fulfill({json:{fetched_at:t(today,time),data:{temperature:7,apparentTemperature:4,precipitationProbability:20,weathercode:3,windspeed:12,hourly:[{time:t(tomorrow,'07:00'),temperature:3,apparentTemperature:1,precipitationProbability:60,weathercode:61}]}}});
  if (p.startsWith('/api/')) return route.fulfill({ json: {} });
  if (url.origin === new URL(base).origin) return route.continue();
  // The icon webfont (same CDN as in production) keeps screenshots faithful.
  if (url.host === 'cdn.jsdelivr.net' && url.pathname.includes('@tabler/icons-webfont')) {
    const asset = url.pathname.split('/dist/')[1];
    if (process.env.TABLER_DIR && asset && /^(?:fonts\/)?[\w.-]+$/.test(asset))
      return route.fulfill({ path: process.env.TABLER_DIR + '/' + asset });
    return route.continue();
  }
  return route.abort();
};


const errors = [];
try {
  for (const [label, width, height, colorScheme, clock] of [
    ['morgen',1280,720,'light','07:15'],
    ['mittag',1280,720,'light','14:10'],
    ['abend',1280,720,'light','19:00'],
    ['dunkel',1280,720,'dark','14:10'],
    ['viele',1280,720,'light','14:10'],
    ['kompakt',1024,600,'light','14:10'],
    ['mobil',390,844,'light','14:10'],
  ]) {
    if (process.env.PREVIEW_SCENARIO && !process.env.PREVIEW_SCENARIO.split(',').includes(label)) continue;
    const context = await browser.newContext({ viewport:{width,height}, timezoneId:'Europe/Berlin', locale:'de-DE', colorScheme, serviceWorkers:'block' });
    const page = await context.newPage();
    await page.clock.install({time:new Date(today+'T'+clock+':00+01:00')});
    const state = label==='viele' ? {...boardState,tasks:[...tasks,...['Wäsche verteilen','Harfe üben','Zimmermüll leeren','Schulranzen packen','Bett beziehen'].map(name=>task('u1',name))]} : boardState;
    await page.route('**/*', api(scenarios.realistic,state,clock));
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(base+'/', {waitUntil:'domcontentloaded', timeout:120000});
    await page.getByText('Mia', {exact:true}).first().waitFor({timeout:30000});
    await page.getByRole('region',{name:'Familienkino'}).waitFor();
    if (!process.env.BASELINE) {
      await page.getByRole('link',{name:'Eltern 1 · Profil'}).waitFor();
      const bounds = await page.evaluate(() => {
        const main = document.querySelector('main');
        const cards = [...document.querySelectorAll('.dashboard-child-card')];
        return { width:main.clientWidth, scrollWidth:main.scrollWidth, height:main.clientHeight, scrollHeight:main.scrollHeight, cards:cards.length, cardOverflow:cards.map(c=>c.scrollHeight-c.clientHeight), ratio:document.querySelector('.dashboard-family').getBoundingClientRect().width/document.querySelector('.dashboard-layout').getBoundingClientRect().width };
      });
      console.log(label, bounds);
      assert.equal(bounds.cards,4);
      if(label==='viele') { assert.ok(await page.locator('.dashboard-task-list').count()); await page.getByText(/weitere aktuelle Aufgaben/).first().waitFor(); }
      assert.ok(bounds.scrollWidth <= bounds.width+2, label+' horizontal overflow');
      assert.ok(bounds.cardOverflow.every(n=>n<=2), label+' child content clipped');
      if (width===1280) assert.ok(bounds.scrollHeight<=bounds.height+2,label+' vertical overflow');
    }
    if (shots) { await page.evaluate(()=>document.fonts.ready); }
    if (shots) await page.screenshot({path:shots+'/'+label+'.png'});
    if (!process.env.BASELINE && label==='mittag') {
      await page.getByRole('button',{name:'Kinodetails öffnen'}).click();
      await page.getByRole('dialog',{name:'Kinodetails'}).getByText('Kinokarten').waitFor();
      await page.getByRole('button',{name:'Schließen'}).click();
    }
    await context.close();
  }
  assert.deepEqual(errors,[]);
  console.log('Dashboard browser checks OK');
} finally { await browser.close(); }
