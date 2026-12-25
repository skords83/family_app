#!/usr/bin/env node
'use strict';
// FRITZ! login of the existing "Fritzbox" connection (fritz-api config node), read from Node-RED's
// encrypted credential store. Runs on Loki inside the node-red container (node, /data) and never
// prints a secret:
//
//   node fritz-login.cjs export [/data]   JSON {username,password} to stdout, refused on a terminal.
//                                         Piped into install.cjs --actuator --fritz-credentials-stdin.
//   node fritz-login.cjs compare [/data]  "gleich", "VERSCHIEDEN" or "Tab ohne FRITZ!-Zugang": does the
//                                         login of the control tab still match the connection?
//
// Node-RED's format: flows_cred.json = {"$": hex(iv, 16 bytes) + base64(aes-256-ctr(json))},
// key = sha256(_credentialSecret from .config.runtime.json). A credentialSecret in settings.js is
// not supported (refused).
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const FRITZ_API = 'b5157899df933f64'; // = flow.cjs FRITZ_API, the existing connection "Fritzbox"
const TAB = 'fa18dec26b000000'; // = flow.cjs TAB, the control tab

function loadCredentials(dir) {
  const settings = fs.readFileSync(path.join(dir, 'settings.js'), 'utf8');
  const active = settings.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l));
  if (active.some((l) => /(^|[{,\s])credentialSecret\s*:/.test(l))) throw new Error('credentialSecret in settings.js gesetzt: nicht unterstützt.');
  let secret;
  try {
    secret = JSON.parse(fs.readFileSync(path.join(dir, '.config.runtime.json'), 'utf8'))._credentialSecret;
  } catch {
    throw new Error('.config.runtime.json nicht lesbar.');
  }
  if (typeof secret !== 'string' || !secret) throw new Error('Kein Schlüssel in .config.runtime.json.');
  let enc;
  try {
    enc = JSON.parse(fs.readFileSync(path.join(dir, 'flows_cred.json'), 'utf8')).$;
  } catch {
    throw new Error('flows_cred.json nicht lesbar.');
  }
  if (typeof enc !== 'string' || !/^[0-9a-f]{32}/.test(enc)) throw new Error('flows_cred.json nicht verschlüsselt wie erwartet.');
  try {
    const key = crypto.createHash('sha256').update(secret).digest();
    const d = crypto.createDecipheriv('aes-256-ctr', key, Buffer.from(enc.slice(0, 32), 'hex'));
    return JSON.parse(d.update(enc.slice(32), 'base64', 'utf8') + d.final('utf8'));
  } catch {
    throw new Error('Zugangsdaten nicht entschlüsselbar (falscher Schlüssel?).');
  }
}

function connectionLogin(creds) {
  const c = creds[FRITZ_API];
  const ok = (v) => typeof v === 'string' && v.length > 0;
  if (!c || !ok(c.username) || !ok(c.password)) throw new Error('FRITZ!-Verbindung ' + FRITZ_API + ' ohne vollständige Zugangsdaten.');
  return { username: c.username, password: c.password };
}

function exportLogin(dir, { isTTY }) {
  if (isTTY) throw new Error('Ausgabe auf ein Terminal verweigert: nur in eine Pipe (install.cjs --fritz-credentials-stdin).');
  return JSON.stringify(connectionLogin(loadCredentials(dir)));
}

function compareLogin(dir) {
  const creds = loadCredentials(dir);
  const c = connectionLogin(creds);
  const t = creds[TAB];
  if (!t || !t.FAMILY_2B_FRITZ_USER || !t.FAMILY_2B_FRITZ_PASSWORD) return 'Tab ohne FRITZ!-Zugang';
  const h = (s) => crypto.createHash('sha256').update(String(s)).digest();
  const same = (a, b) => crypto.timingSafeEqual(h(a), h(b));
  return same(c.username, t.FAMILY_2B_FRITZ_USER) && same(c.password, t.FAMILY_2B_FRITZ_PASSWORD) ? 'gleich' : 'VERSCHIEDEN';
}

// Also runs as a script on stdin (`docker exec -i node-red node - export < fritz-login.cjs`): nothing is copied to Loki.
if (require.main === module || module.id === '[stdin]') {
  const [cmd, dir = '/data'] = process.argv.slice(2);
  try {
    if (cmd === 'export') process.stdout.write(exportLogin(dir, { isTTY: process.stdout.isTTY }));
    else if (cmd === 'compare') console.log('FRITZ!-Zugang Tab = Verbindung: ' + compareLogin(dir));
    else throw new Error('Aufruf: fritz-login.cjs export|compare [userDir]');
  } catch (e) {
    console.error('ABBRUCH: ' + e.message);
    process.exit(1);
  }
}
module.exports = { loadCredentials, exportLogin, compareLogin, FRITZ_API, TAB };
