// Layout and behaviour check for the member colour picker (quick-pick circles,
// native colour picker, HEX field, dashboard tile preview).
// Run against a local frontend (`next start` or `next dev`):
//   node frontend/tests/member-colors-layout.mjs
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

const users = [
  { id: 'u1', name: 'Mia', role: 'child', color: '#4a9eed', avatar: '🦊', points: 40, tasks_total: 5, tasks_done: 3 },
  // Not one of the eight presets: must be shown and kept as it is.
  { id: 'u2', name: 'Ben', role: 'child', color: '#6366F1', avatar: '🐻', points: 72, tasks_total: 4, tasks_done: 4 },
  { id: 'u3', name: 'Mama', role: 'parent', color: '#e85d3a', avatar: '👩', points: 0, tasks_total: 0, tasks_done: 0 },
];
const errors = [];
const writes = [];

const api = (route) => {
  const req = route.request();
  const url = new URL(req.url());
  const p = url.pathname;
  if (p === '/api/tasks/verify-parent-pin') return route.fulfill({ json: { valid: true, token: 'test-token' } });
  if (p.startsWith('/api/users/') && req.method() === 'PUT') {
    writes.push({ path: p, body: JSON.parse(req.postData() ?? '{}') });
    return route.fulfill({ json: {} });
  }
  if (p === '/api/users' && req.method() === 'POST') {
    writes.push({ path: p, body: JSON.parse(req.postData() ?? '{}') });
    return route.fulfill({ status: 201, json: { id: 'u9' } });
  }
  if (p === '/api/users') return route.fulfill({ json: users });
  if (p === '/api/events') return route.fulfill({ status: 204, body: '' });
  if (p.startsWith('/api/')) return route.fulfill({ json: {} });
  if (url.origin === new URL(base).origin) return route.continue();
  if (url.host === 'cdn.jsdelivr.net' && url.pathname.includes('@tabler/icons-webfont')) return route.continue();
  return route.abort();
};

const views = [
  { name: '1024x600', width: 1024, height: 600, kitchen: true },
  { name: '1280x800', width: 1280, height: 800, kitchen: true },
  { name: '1920x1080', width: 1920, height: 1080 },
];

async function open(view, scheme) {
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    timezoneId: 'Europe/Berlin',
    locale: 'de-DE',
    serviceWorkers: 'block',
    hasTouch: !!view.kitchen,
    colorScheme: scheme,
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => {
    if (!/reading 'waiting'/.test(e.message)) errors.push(view.name + ': ' + e.message);
  });
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource|service ?worker/i.test(m.text()))
      errors.push(view.name + ' console: ' + m.text().slice(0, 300));
  });
  // Light: daytime. Dark: late evening, when the kiosk's automatic night mode dims the screen.
  await page.clock.install({ time: new Date(scheme === 'dark' ? '2026-12-23T23:30:00+01:00' : '2026-12-23T14:10:00+01:00') });
  await page.route('**/*', api);
  return { context, page };
}

// The pencil button on a member card (the last button there is "Löschen").
const editButton = (page, name) =>
  page.locator('div.rounded-2xl.p-5').filter({ has: page.getByText(name, { exact: true }) }).locator('button:has(i.ti-edit)');

// Inputs settle after React re-renders; poll instead of reading once.
async function expectValue(locator, value, msg) {
  for (let i = 0; i < 40 && (await locator.inputValue()) !== value; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(await locator.inputValue(), value, msg);
}

// Buttons use `transition-all`; let colour transitions finish before capturing.
async function shot(page, name) {
  if (!shots) return;
  await page.waitForTimeout(350);
  await page.screenshot({ path: `${shots}/${name}.png` });
}

for (const scheme of ['light', 'dark']) {
  for (const view of views) {
    const tag = `${view.name}-${scheme}`;
    const { context, page } = await open(view, scheme);
    await page.goto(base + '/members');
    await page.getByText('Ben', { exact: true }).first().waitFor({ timeout: 10000 });

    // Edit Ben (legacy, non-preset colour): field shows it unchanged, nothing invalid.
    await editButton(page, 'Ben').click();
    const hex = page.getByLabel('HEX-Farbwert');
    await hex.waitFor();
    await expectValue(hex, '#6366F1', tag + ': legacy colour shown as stored');
    assert.equal(await page.getByRole('button', { name: /^Farbe #/ }).count(), 8, tag + ': eight quick-pick circles');
    await shot(page, `${tag}-01-edit-existing`);

    // The dialog must fit (or scroll) and keep its save button reachable.
    const save = page.getByRole('button', { name: 'Speichern' });
    await save.scrollIntoViewIfNeeded();
    const box = await save.boundingBox();
    assert.ok(box && box.y + box.height <= view.height && box.y >= 0, tag + ': save button inside viewport');

    // Touch targets on the kitchen display.
    for (const label of ['Eigene Farbe wählen', 'HEX-Farbwert']) {
      const target = label === 'HEX-Farbwert' ? hex : page.locator('label[title="Eigene Farbe wählen"]');
      const b = await target.boundingBox();
      assert.ok(b && b.height >= 44, `${tag}: ${label} at least 44 px high`);
    }

    // Typing a custom value syncs native picker and preview.
    await hex.scrollIntoViewIfNeeded();
    await hex.fill('#9333EA');
    const native = page.locator('input[type="color"]');
    await expectValue(native, '#9333ea', tag + ': native picker follows HEX field');
    const preview = await page.getByTestId('color-preview').evaluate((el) => ({
      bg: getComputedStyle(el).backgroundColor,
      strip: getComputedStyle(el.querySelector('[data-testid="color-preview-strip"]')).width,
    }));
    assert.equal(preview.strip, '5px', tag + ': 5 px strip');
    assert.notEqual(preview.bg, 'rgb(255, 255, 255)', tag + ': preview tinted');
    await page.getByTestId('color-preview').scrollIntoViewIfNeeded();
    await shot(page, `${tag}-02-custom-hex`);

    // Invalid input disables saving.
    await hex.fill('#93zz');
    assert.equal(await save.isDisabled(), true, tag + ': save disabled on invalid colour');
    await page.getByText(/Ungültiger Farbwert/).waitFor();
    await save.scrollIntoViewIfNeeded();
    await shot(page, `${tag}-03-invalid`);

    // Quick pick restores a valid preset; native picker sets a custom one.
    await page.getByRole('button', { name: 'Farbe #9b59b6' }).click();
    await expectValue(hex, '#9b59b6', tag + ': circle updates HEX field');
    await native.evaluate((el) => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      set.call(el, '#0f766e');
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expectValue(hex, '#0f766e', tag + ': native picker updates HEX field');
    await shot(page, `${tag}-04-native-picker`);

    if (scheme === 'light' && view.name === '1024x600') {
      // Saving sends the custom colour exactly like a preset.
      writes.length = 0;
      await save.click();
      await page.waitForTimeout(300);
      const pin = page.getByRole('button', { name: '1', exact: true });
      if (await pin.count()) for (let i = 0; i < 4; i++) await pin.click();
      await page.waitForFunction(() => !document.querySelector('[aria-label="HEX-Farbwert"]'), null, { timeout: 5000 });
      assert.deepEqual(writes.find((w) => w.path === '/api/users/u2')?.body, { name: 'Ben', avatar: '🐻', color: '#0f766e' });

      // Editing only the name leaves an existing colour untouched (no color key sent).
      writes.length = 0;
      await editButton(page, 'Mia').click();
      await page.getByLabel('HEX-Farbwert').waitFor();
      await page.getByPlaceholder('z.B. Lena').fill('Mia M.');
      await page.getByRole('button', { name: 'Speichern' }).click();
      await page.waitForFunction(() => !document.querySelector('[aria-label="HEX-Farbwert"]'), null, { timeout: 5000 });
      assert.deepEqual(writes.find((w) => w.path === '/api/users/u1')?.body, { name: 'Mia M.', avatar: '🦊' });

      // New member with a custom colour.
      writes.length = 0;
      await page.getByRole('button', { name: /Hinzufügen/ }).first().click();
      await page.getByPlaceholder('z.B. Lena').fill('Lena');
      await page.getByLabel('HEX-Farbwert').fill('#9333ea');
      await shot(page, `${tag}-05-new-member`);
      await page.getByRole('button', { name: 'Hinzufügen' }).last().click();
      await page.waitForFunction(() => !document.querySelector('[aria-label="HEX-Farbwert"]'), null, { timeout: 5000 });
      assert.equal(writes.find((w) => w.path === '/api/users')?.body.color, '#9333ea');
    }
    await context.close();
  }
}

// Admin › Nutzer › "Neues Mitglied anlegen" uses the same picker with its own eight presets.
for (const view of views.slice(0, 2)) {
  const tag = `${view.name}-admin`;
  const { context, page } = await open(view, 'light');
  await page.goto(base + '/admin');
  const one = page.getByRole('button', { name: '1', exact: true });
  await one.first().waitFor({ timeout: 10000 });
  for (let i = 0; i < 4; i++) await one.first().click();
  await page.getByRole('button', { name: /^Nutzer/ }).first().click();
  const hex = page.getByLabel('HEX-Farbwert');
  await hex.waitFor({ timeout: 10000 });
  await expectValue(hex, '#6366f1', tag + ': default colour unchanged');
  assert.equal(await page.getByRole('button', { name: /^Farbe #/ }).count(), 8, tag + ': eight quick-pick circles');
  await page.getByPlaceholder('Name').first().fill('Lena');
  await hex.fill('#9333EA');
  await page.getByTestId('color-preview').scrollIntoViewIfNeeded();
  await shot(page, `${tag}-01-custom`);
  await hex.fill('#12');
  const submit = page.getByRole('button', { name: 'Mitglied erstellen' });
  assert.equal(await submit.isDisabled(), true, tag + ': create disabled on invalid colour');
  await submit.scrollIntoViewIfNeeded();
  await shot(page, `${tag}-02-invalid`);
  if (view.name === '1024x600') {
    await hex.fill('#9333EA');
    writes.length = 0;
    await submit.click();
    for (let i = 0; i < 40 && !writes.length; i++) await page.waitForTimeout(50);
    assert.equal(writes.find((w) => w.path === '/api/users')?.body.color, '#9333ea', tag + ': custom colour sent');
  }
  await context.close();
}

await browser.close();
assert.deepEqual(errors, [], 'no page errors');
console.log('member colour picker layout: ok');
