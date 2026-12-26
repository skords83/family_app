// Layout check for the heating page (room tiles, info symbol, setpoint dialog).
// Run against a local frontend (`next dev` or `next start`):
//   node frontend/tests/heating-layout.mjs
// All /api requests are answered with synthetic fixtures; nothing reaches a backend, Loki or a
// thermostat, and no order is sent (the script stops at the confirmation step).
// Optional: SCREENSHOT_DIR=/path BASE_URL=http://127.0.0.1:3000 CHROMIUM_PATH=/usr/bin/chromium
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const base = process.env.BASE_URL ?? 'http://127.0.0.1:3000';
const shots = process.env.SCREENSHOT_DIR;
const rules = JSON.parse(readFileSync(new URL('../../shared/constants/heatingRules.json', import.meta.url), 'utf8'));
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
});

const NOW = Date.parse('2026-12-26T13:10:00+01:00');
const iso = (ms) => new Date(ms).toISOString();
const NEXT = '2026-12-26T22:00:00.000Z'; // 23:00 Berlin
const rooms = ['buero', 'kueche', 'essecke', 'buecherecke', 'schlafzimmer', 'samu', 'smilla', 'sophine', 'silja'];
const states = rooms.map((r, i) => ({
  deviceId: 'thermostat_' + r,
  observedAt: iso(NOW - 20000),
  reachable: r !== 'silja',
  batteryPct: r === 'samu' ? 10 : 80,
  batteryLow: r === 'samu',
  actualC: 20 + (i % 4) * 0.5,
  targetC: 21,
  comfortC: 21,
  setbackC: 17.5,
  windowModeActive: r === 'kueche',
  boostActive: false,
  summerActive: false,
  holidayActive: false,
  adaptiveActive: true,
  adaptiveRunning: false,
  errorCode: 0,
}));
const devices = rooms.map((r) => ({
  deviceId: 'thermostat_' + r,
  observedAt: r === 'smilla' ? null : iso(NOW - 20000),
  nextAt: NEXT,
  nextC: 17.5,
  targetC: r === 'essecke' ? 22 : r === 'smilla' ? null : 21,
  blocked: r === 'silja' ? 'offline' : r === 'smilla' ? 'fault_or_unknown' : null,
  vacationBlocked: null,
  last: r === 'essecke' ? 'confirmed' : null,
  lastAt: r === 'essecke' ? iso(NOW - 600000) : null,
  lastKind: r === 'essecke' ? 'manual' : null,
  ownedUntil: r === 'essecke' ? iso(NOW + 3000000) : null,
}));
const scenarios = {
  // Released: every control as the family sees it.
  open: { blocked: null, canPlan: true },
  // Locked on Sleipnir or Loki: the reason is shown on every tile.
  locked: { blocked: 'disabled', canPlan: true },
  // A child's phone: no vacation planning.
  child: { blocked: null, canPlan: false },
};
const control = (s) => ({
  serverAt: iso(NOW),
  receivedAt: iso(NOW - 4000),
  approval: { key: 'k', proof: 'p', until: NOW + 120000 },
  blocked: s.blocked,
  canPlan: s.canPlan,
  rules,
  availableAt: null,
  snapshot: { sentAt: iso(NOW - 4000), revision: 3, plan: null, active: true, writeEnabled: !s.blocked, devices },
  latest: null,
});

const views = [
  { name: '390x844', width: 390, height: 844, touch: true },
  { name: '768x1024', width: 768, height: 1024, touch: true },
  { name: '1024x600', width: 1024, height: 600, touch: true }, // kitchen display
  { name: '1280x800', width: 1280, height: 800, touch: true },
  { name: '1920x1080', width: 1920, height: 1080 },
];
const errors = [];
const posts = [];
try {
  for (const view of views) {
    for (const [name, s] of Object.entries(scenarios)) {
      const context = await browser.newContext({
        viewport: { width: view.width, height: view.height },
        timezoneId: 'Europe/Berlin',
        locale: 'de-DE',
        serviceWorkers: 'block',
        hasTouch: !!view.touch,
      });
      const page = await context.newPage();
      page.on('pageerror', (e) => errors.push(view.name + ' ' + name + ': ' + e.message));
      await page.clock.install({ time: new Date(NOW) });
      await page.route('**/*', (route) => {
        const req = route.request();
        const url = new URL(req.url());
        const p = url.pathname;
        if (p === '/api/heating/commands') {
          posts.push(p);
          return route.fulfill({ status: 500, json: {} });
        }
        if (p === '/api/heating/control') return route.fulfill({ json: control(s) });
        if (p === '/api/smarthome/v1/heating')
          return route.fulfill({ json: { source: 'loki', sentAt: iso(NOW - 4000), serverAt: iso(NOW), states } });
        if (p === '/api/events') return route.fulfill({ status: 204, body: '' });
        if (p.startsWith('/api/')) return route.fulfill({ json: {} });
        if (url.origin === new URL(base).origin) return route.continue();
        if (url.host === 'cdn.jsdelivr.net' && p.includes('@tabler/icons-webfont')) return route.continue();
        return route.abort();
      });
      await page.goto(base + '/heating');
      await page.getByRole('heading', { name: 'Bücherecke' }).waitFor();
      await page.waitForTimeout(300);
      const r = await page.evaluate(() => {
        const tiles = [...document.querySelectorAll('article')].filter((a) => a.querySelector('button[aria-label^="Details "]'));
        const doc = document.documentElement;
        return {
          scroll: doc.scrollWidth > doc.clientWidth + 1,
          tiles: tiles.length,
          heights: tiles.map((t) => Math.round(t.getBoundingClientRect().height)),
          text: document.body.innerText,
          tileText: tiles.map((t) => t.innerText).join('\n'),
          small: [...document.querySelectorAll('article button')]
            .map((b) => b.getBoundingClientRect())
            .filter((b) => b.width > 0 && (b.height < 44 || b.width < 44)).length,
        };
      });
      const label = view.name + ' ' + name;
      assert.equal(r.scroll, false, label + ': horizontal scroll');
      assert.ok(r.tiles >= 9, label + ': tiles ' + r.tiles);
      assert.equal(r.small, 0, label + ': touch targets under 44 px');
      assert.doesNotMatch(r.text, /Störung/, label + ': restart shown as fault');
      if (name !== 'locked') assert.match(r.text, /Wird gerade abgefragt/, label);
      const tech = r.tileText.match(/.{0,60}(Akku|Adaptiv|Komfort|Revision|Nächster Wechsel).{0,40}/);
      assert.equal(tech, null, label + ": technical data visible: " + tech?.[0]);
      assert.match(r.text, /Batterie schwach/, label + ': battery warning');
      assert.match(r.text, /Fensterfunktion/, label + ': window warning');
      if (name === 'locked') {
        assert.ok((r.text.match(/Die Heizungssteuerung ist ausgeschaltet/g) ?? []).length >= 9, label + ': lock reason');
        assert.equal(await page.getByRole('button', { name: 'Ändern', exact: true }).count(), 0, label);
      } else {
        assert.match(r.text, /Eigene Einstellung bis 14:00 Uhr, danach Programm/, label + ': takeover');
        const n = await page.getByRole("button", { name: "Ändern", exact: true }).count();
        assert.equal(n, 7, label + ": change buttons " + n + "\n" + r.tileText);
        assert.equal(await page.getByRole('button', { name: 'Zurück zum Programm' }).count(), 1, label);
        assert.equal(await page.getByRole('button', { name: 'Ferien planen' }).count(), s.canPlan ? 1 : 0, label);
      }
      if (shots) await page.screenshot({ path: `${shots}/heating-${view.name}-${name}.png`, fullPage: true });
      // Info symbol of one tile: the technical data appear there and nowhere else.
      await page.getByRole('button', { name: 'Details Büro' }).click();
      const details = await page.locator('[data-details]').innerText();
      assert.match(details, /Akku 80 %/, label);
      assert.match(details, /Nächster Wechsel/, label);
      if (name === 'open') {
        await page.getByRole('button', { name: 'Ändern', exact: true }).first().click();
        const dialog = page.getByRole('dialog');
        await dialog.getByRole('heading', { name: 'Büro' }).waitFor();
        await dialog.getByRole('button', { name: '0,5 Grad wärmer' }).click();
        const box = await dialog.boundingBox();
        assert.ok(box.height <= view.height && box.width <= view.width, label + ': dialog fits');
        const dtext = await dialog.innerText();
        assert.doesNotMatch(dtext, /PIN|FRITZ|Thermostat bestätigt/, label + ': dialog text');
        if (shots) await page.screenshot({ path: `${shots}/heating-${view.name}-dialog.png` });
        await dialog.getByRole('button', { name: 'Weiter' }).click();
        await dialog.getByRole('button', { name: 'Bestätigen' }).waitFor();
        assert.match(await dialog.innerText(), /21,5 °C[\s\S]*bis 14:10 Uhr/, label);
        if (shots) await page.screenshot({ path: `${shots}/heating-${view.name}-confirm.png` });
        await dialog.getByRole('button', { name: 'Technische Details' }).click();
        assert.match(await dialog.innerText(), /FRITZ!Box/, label + ': details behind info');
        await dialog.getByRole('button', { name: 'Abbrechen' }).click();
      }
      console.log(JSON.stringify({ view: view.name, name, tiles: r.tiles, heights: r.heights }));
      await context.close();
    }
  }
  assert.deepEqual(posts, [], 'no order sent');
  assert.deepEqual(errors, []);
  console.log('HEATING LAYOUT OK');
} finally {
  await browser.close();
}
