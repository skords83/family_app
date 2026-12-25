'use strict';
// Reading the FRITZ! login of the existing "Fritzbox" connection from Node-RED's credential store.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { FRITZ_API, TAB } = require('../flow.cjs');
const { loadCredentials, exportLogin, compareLogin } = require('../fritz-login.cjs');

const SECRET = 'runtime-secret-' + 'k'.repeat(20);
const PW = 'Fritz-Passwort-' + 'p'.repeat(16);
// Same format as Node-RED: {"$": hex(iv) + base64(aes-256-ctr(json))}, key = sha256(secret).
function userDir(map, { secret = SECRET, settingsSecret } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fl-'));
  const iv = crypto.randomBytes(16);
  const c = crypto.createCipheriv('aes-256-ctr', crypto.createHash('sha256').update(secret).digest(), iv);
  const enc = c.update(JSON.stringify(map), 'utf8', 'base64') + c.final('base64');
  fs.writeFileSync(path.join(dir, 'flows_cred.json'), JSON.stringify({ $: iv.toString('hex') + enc }));
  fs.writeFileSync(path.join(dir, '.config.runtime.json'), JSON.stringify({ instanceId: 'x', _credentialSecret: SECRET }));
  fs.writeFileSync(path.join(dir, 'settings.js'), settingsSecret ? `module.exports = { credentialSecret: '${settingsSecret}' }` : 'module.exports = {}');
  return dir;
}
const conn = { [FRITZ_API]: { username: 'nodered', password: PW } };

test('export: login of the existing connection as JSON, only into a pipe', () => {
  const dir = userDir({ ...conn, other: { password: 'fremd' } });
  assert.deepEqual(JSON.parse(exportLogin(dir, { isTTY: false })), { username: 'nodered', password: PW });
  assert.throws(() => exportLogin(dir, { isTTY: true }), /Terminal/);
});

test('errors never contain a secret', () => {
  const cases = [
    userDir({ [FRITZ_API]: { username: 'nodered' } }),
    userDir({ other: { username: 'a', password: PW } }),
    userDir(conn, { secret: 'falsch' }),
    userDir(conn, { settingsSecret: 'eigener' }),
  ];
  for (const dir of cases) {
    let err;
    try {
      exportLogin(dir, { isTTY: false });
    } catch (e) {
      err = e;
    }
    assert.ok(err, dir);
    for (const s of [PW, SECRET]) assert.ok(!String(err.stack).includes(s));
  }
});

test('compare: says only equal, different or missing', () => {
  assert.equal(compareLogin(userDir(conn)), 'Tab ohne FRITZ!-Zugang');
  const same = { ...conn, [TAB]: { FAMILY_2B_FRITZ_USER: 'nodered', FAMILY_2B_FRITZ_PASSWORD: PW } };
  assert.equal(compareLogin(userDir(same)), 'gleich');
  const diff = { ...conn, [TAB]: { FAMILY_2B_FRITZ_USER: 'nodered', FAMILY_2B_FRITZ_PASSWORD: PW + '!' } };
  const out = compareLogin(userDir(diff));
  assert.equal(out, 'VERSCHIEDEN');
  assert.ok(!loadCredentials.toString().includes('console'));
});

test('ids match the generated flow (the helper runs on Loki without flow.cjs)', () => {
  const h = require('../fritz-login.cjs');
  assert.equal(h.FRITZ_API, FRITZ_API);
  assert.equal(h.TAB, TAB);
});
