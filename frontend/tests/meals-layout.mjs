// Run against `npm run dev:frontend`: node frontend/tests/meals-layout.mjs
// Install Chromium with `npx playwright install chromium` first.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
const browser = await chromium.launch({ headless: true,
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
});
const date = '2026-12-12';
const recipe = (id, name, slot = 'Dinner') => ({ id, date, slot, recipeName: name,
  imageUrl: `/fixtures/${id}.svg`, servings: 4, calories: 500 });
const dinner = [recipe('potatoes', 'Knusprige britische Ofenkartoffeln'), recipe('souvlaki', 'Souvlaki')];
const fullDay = { Breakfast: [recipe('breakfast', 'Porridge', 'Breakfast')],
  Lunch: [recipe('crepes', 'Crêpes mit frischen Beeren und Vanillequark', 'Lunch')], Dinner: dinner };
const cases = {
  dinner: { Dinner: dinner },
  fullDay,
  longTitle: { Dinner: [recipe('potatoes', 'Knusprige britische Ofenkartoffeln mit Rosmarin und Kräuterquark'), dinner[1]] },
  three: { Dinner: [...dinner, recipe('salad', 'Griechischer Salat mit Feta und frischen Kräutern')] },
  single: { Dinner: [dinner[0]] },
};
try {
  for (const viewport of [{ width: 1536, height: 864 }, { width: 1440, height: 768 },
    { width: 1600, height: 900 }, { width: 1280, height: 640 }, { width: 1024, height: 600 }, { width: 1024, height: 560 }]) {
    const context = await browser.newContext({ viewport, timezoneId: 'Europe/Berlin', serviceWorkers: 'block' });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.clock.setFixedTime(new Date('2026-12-12T12:00:00+01:00'));
    let slots;
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.pathname.startsWith('/api/')) return route.fulfill({ json:
        url.pathname === '/api/widgets/meals' ? { byDate: { [date]: slots,
          '2026-12-13': { Dinner: [recipe('tomorrow', 'Morgen')] } } } : [] });
      if (url.pathname.startsWith('/fixtures/')) return route.fulfill({ contentType: 'image/svg+xml',
        body: `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="${url.pathname.includes('potatoes') ? '#dba94a' : '#85995b'}"/><text x="20" y="180" font-size="40">${url.pathname.slice(10, -4)}</text></svg>` });
      if (url.hostname !== '127.0.0.1') return route.abort();
      return route.continue();
    });
    for (const [name, data] of Object.entries(cases)) {
      slots = data;
      await page.goto('http://127.0.0.1:3000/meals');
      const today = page.getByRole('region', { name: 'Heute', exact: true });
      await today.getByRole('article').first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      await page.waitForFunction(() => document.querySelector('.today-recipes')?.dataset.layout);
      const result = await today.evaluate(card => {
        const region = card.querySelector('.today-recipes');
        const bounds = region.getBoundingClientRect();
        const entries = [...card.querySelectorAll('article')];
        const fits = el => { const r = el.getBoundingClientRect(); return r.top >= bounds.top &&
          r.bottom <= bounds.bottom + 1 && r.left >= bounds.left && r.right <= bounds.right + 1; };
        return {
          layout: region.dataset.layout,
          imageHeights: [...card.querySelectorAll('.today-highlighted img')].map(img => img.height),
          fullNames: entries.map(e => e.getAttribute('aria-label')),
          allVisible: entries.every(e => fits(e) && [...e.querySelectorAll('img, article > div')].every(fits)),
          loaded: [...card.querySelectorAll('img')].every(img => img.complete && img.naturalWidth > 0),
          dimensions: [...document.querySelectorAll('html, body, main, .today-recipes')].map(el => [el.tagName, el.clientHeight, el.scrollHeight, el.clientWidth, el.scrollWidth]),
          scroll: [...document.querySelectorAll('html, body, main, .today-recipes')].some(el =>
            el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1),
          highlighted: card.querySelector('[aria-current]')?.getAttribute('aria-label'),
          twoLines: entries.some(e => { const text = e.lastElementChild.firstElementChild;
            return text.getBoundingClientRect().height >= parseFloat(getComputedStyle(text).lineHeight) * 1.9; }),
        };
      });
      assert.equal(result.scroll, false, JSON.stringify({ viewport, name, result }));
      assert.ok(result.allVisible && result.loaded);
      assert.deepEqual(result.fullNames, Object.values(data).flat().map(r => r.recipeName));
      assert.equal(result.highlighted, name === 'fullDay' ? 'Mittagessen' : 'Abendessen');
      if (name === 'dinner' && viewport.height >= 600) assert.equal(result.layout, 'stacked');
      if (name === 'longTitle' && viewport.height === 560) assert.equal(result.layout, 'compact');
      if (name === 'single') assert.equal(result.layout, 'stacked');
      if (viewport.width === 1536 && name === 'longTitle') assert.ok(result.twoLines);
      assert.deepEqual(errors, []);
      if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${viewport.width}-${viewport.height}-${name}.png` });
      console.log(JSON.stringify({ viewport, name, ...result }));
    }
    await context.close();
  }
} finally { await browser.close(); }
