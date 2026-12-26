#!/usr/bin/env node
'use strict';
// Installs, updates or removes the heating control tab on Loki through the Node-RED admin API.
//
//   node loki/heating-gateway/install.cjs [--url http://loki.local:1880] [--actuator] [--apply]
//   node loki/heating-gateway/install.cjs --remove [--apply]
//   ... --actuator --fritz-credentials-stdin --apply   (FRITZ! login as JSON {username,password} on stdin)
//   node loki/heating-gateway/install.cjs --build <file>      (write the nodes as JSON, offline)
//
// Without --apply nothing is deployed: the script backs up the live flows, shows what would
// change and verifies that every node outside this integration stays byte-identical. Two Phase
// 2A nodes are touched on purpose: one extra wire on "FRITZ! getDevice × 9", and the code of
// "Antwort und Wartezeit" (only from a known version; see PHASE_2A_REPLY in flow.cjs).
// With --apply it deploys with "Node-RED-Deployment-Type: nodes" (only the changed nodes
// restart), using the revision it read (a concurrent edit in the editor makes it fail) and
// reads the flows back to verify the result.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const {
  nodes,
  TAB,
  PHASE_2A_TAB,
  PHASE_2A_GETDEVICE,
  PHASE_2A_REPLY,
  PHASE_2A_REPLY_OLD,
  PHASE_2A_REPLY_FUNC,
  FRITZ_API,
  LINK_OUT,
} = require('./flow.cjs');

const args = process.argv.slice(2);
const opt = (k) => args.includes(k);
const val = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const base = val('--url', process.env.NODE_RED_URL || 'http://loki.local:1880').replace(/\/$/, '');
const backupDir = val('--backup-dir', path.join(os.homedir(), 'Dokumente/Backups/loki-nodered'));
const headers = { 'Node-RED-API-Version': 'v2', Accept: 'application/json' };
if (process.env.NODE_RED_TOKEN) headers.Authorization = 'Bearer ' + process.env.NODE_RED_TOKEN;
const die = (m) => {
  console.error('ABBRUCH: ' + m);
  process.exit(1);
};

// Errors in the plan throw (main() reports them and exits), so the plan is testable.
const fail = (m) => {
  throw new Error(m);
};

// Our nodes: the tab and everything on it, plus the link node in the Phase 2A tab.
const ours = (n) => n.id === TAB || n.z === TAB || n.id === LINK_OUT;

function plan(flows, { remove, actuator }) {
  const byId = new Map(flows.map((n) => [n.id, n]));
  const src = byId.get(PHASE_2A_GETDEVICE);
  if (!byId.has(PHASE_2A_TAB) || !src || src.z !== PHASE_2A_TAB || src.type !== 'function')
    fail('Phase-2A-Tab oder Knoten "FRITZ! getDevice × 9" nicht wie erwartet vorhanden.');
  if (!byId.has(FRITZ_API) || byId.get(FRITZ_API).type !== 'fritz-api') fail('FRITZ!-Verbindung ' + FRITZ_API + ' fehlt.');
  // The write node logs in to the same FRITZ!Box as the existing connection (its own session).
  const fritzUrl = byId.get(FRITZ_API).host;
  if (actuator && !remove && !(typeof fritzUrl === 'string' && /^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/.test(fritzUrl)))
    fail('Adresse der FRITZ!-Verbindung ' + FRITZ_API + ' unbrauchbar (erwartet http(s)://host[:port]).');
  if (!Array.isArray(src.wires) || src.wires.length !== 1) fail('Unerwartete Ausgänge an ' + PHASE_2A_GETDEVICE);
  // Telemetry reply node of Phase 2A: only its code is replaced, and only from a known version.
  const reply = byId.get(PHASE_2A_REPLY);
  if (!reply || reply.z !== PHASE_2A_TAB || reply.type !== 'function' || ![PHASE_2A_REPLY_OLD, PHASE_2A_REPLY_FUNC].includes(reply.func))
    fail('Phase-2A-Knoten "Antwort und Wartezeit" (' + PHASE_2A_REPLY + ') nicht in einer bekannten Fassung vorhanden.');
  const touched = (n) => n.id === PHASE_2A_GETDEVICE || n.id === PHASE_2A_REPLY;
  const foreign = flows.filter((n) => !ours(n) && !touched(n));
  const wire = src.wires[0].filter((w) => w !== LINK_OUT);
  const next = foreign.map((n) => n);
  const tap = { ...src, wires: [remove ? wire : [...wire, LINK_OUT]] };
  next.push(tap, { ...reply, func: PHASE_2A_REPLY_FUNC });
  if (!remove) {
    const { tab, link } = nodes({ actuator, fritzUrl: actuator ? fritzUrl : '' });
    next.push(link, ...tab);
  }
  // Invariant: nothing else changes.
  const before = new Map(flows.filter((n) => !ours(n) && !touched(n)).map((n) => [n.id, n]));
  for (const n of next) if (before.has(n.id) && !isDeepStrictEqual(before.get(n.id), n)) fail('Fremder Knoten verändert: ' + n.id);
  if (next.filter((n) => before.has(n.id)).length !== before.size) fail('Fremde Knoten fehlen.');
  const { wires, ...rest } = src;
  const { wires: w2, ...rest2 } = tap;
  if (!isDeepStrictEqual(rest, rest2)) fail('Phase-2A-Knoten würde mehr als einen Ausgang ändern.');
  return next;
}

// FRITZ! login for the write node, as JSON {username, password} on stdin (the credentials of the
// existing connection, read on Loki). Errors never contain the input.
function readFritzCredentials(text) {
  let c;
  try {
    c = JSON.parse(text);
  } catch {
    throw new Error('FRITZ!-Zugang auf stdin ist kein gültiges JSON.');
  }
  const ok = (v) => typeof v === 'string' && v.length > 0 && v.length <= 256;
  if (!c || typeof c !== 'object' || Array.isArray(c) || Object.keys(c).sort().join() !== 'password,username' || !ok(c.username) || !ok(c.password))
    throw new Error('FRITZ!-Zugang auf stdin unvollständig (erwartet username und password).');
  return { FAMILY_2B_FRITZ_USER: c.username, FAMILY_2B_FRITZ_PASSWORD: c.password };
}

// Deploy body: the credentials ride only on the tab node and only in the request, so the plan,
// the backup and every comparison stay free of secrets.
function deployBody(rev, next, creds) {
  return { rev, flows: creds ? next.map((n) => (n.id === TAB ? { ...n, credentials: { ...creds } } : n)) : next };
}

async function main() {
  if (opt('--build')) {
    const { tab, link } = nodes({ actuator: opt('--actuator') });
    fs.writeFileSync(val('--build'), JSON.stringify([link, ...tab], null, 2) + '\n');
    console.log('Geschrieben: ' + val('--build'));
    return;
  }
  const r = await fetch(base + '/flows', { headers, signal: AbortSignal.timeout(15000) });
  if (!r.ok) die('GET /flows: HTTP ' + r.status);
  const live = await r.json();
  if (!live.rev || !Array.isArray(live.flows)) die('Antwort von /flows unerwartet.');
  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const backup = path.join(backupDir, `flows-${stamp}-vor-2b.json`);
  fs.writeFileSync(backup, JSON.stringify(live, null, 2), { mode: 0o600 });
  console.log(`Sicherung: ${backup} (rev ${live.rev}, ${live.flows.length} Knoten)`);

  const credsIn = opt('--fritz-credentials-stdin');
  if (credsIn && (!opt('--actuator') || opt('--remove'))) die('--fritz-credentials-stdin nur zusammen mit --actuator.');
  const creds = credsIn ? readFritzCredentials(fs.readFileSync(0, 'utf8')) : null;
  const next = plan(live.flows, { remove: opt('--remove'), actuator: opt('--actuator') });
  const oldOurs = live.flows.filter(ours);
  const newOurs = next.filter(ours);
  const changed = newOurs.filter((n) => !isDeepStrictEqual(oldOurs.find((o) => o.id === n.id), n)).map((n) => n.id);
  const removed = oldOurs.filter((o) => !newOurs.some((n) => n.id === o.id)).map((n) => n.id);
  const tapChanged = !isDeepStrictEqual(
    live.flows.find((n) => n.id === PHASE_2A_GETDEVICE).wires,
    next.find((n) => n.id === PHASE_2A_GETDEVICE).wires,
  );
  const replyChanged = live.flows.find((n) => n.id === PHASE_2A_REPLY).func !== PHASE_2A_REPLY_FUNC;
  console.log(`Variante: ${opt('--remove') ? 'ENTFERNEN' : opt('--actuator') ? 'MIT FRITZ!-Aktor' : 'ohne Aktor'}`);
  console.log(
    `Neu/geändert: ${changed.length} · entfernt: ${removed.length} · Phase-2A-Abzweig geändert: ${tapChanged}` +
      ` · Telemetrie-Wartezeit aktualisiert: ${replyChanged}`,
  );
  console.log(`Alle ${live.flows.length - oldOurs.length - 2} übrigen Knoten unverändert (geprüft).`);
  if (creds) console.log('FRITZ!-Zugang: wird verschlüsselt im Node-RED-Zugangsdatenspeicher dieses Tabs hinterlegt.');
  if (!changed.length && !removed.length && !tapChanged && !replyChanged && !creds) return console.log('Nichts zu tun.');
  if (!opt('--apply')) return console.log('Probelauf: nichts geändert. Anwenden mit --apply.');

  const d = await fetch(base + '/flows', {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json', 'Node-RED-Deployment-Type': 'nodes' },
    body: JSON.stringify(deployBody(live.rev, next, creds)),
    signal: AbortSignal.timeout(30000),
  });
  if (d.status === 409) die('Flows wurden zwischenzeitlich geändert (409). Nichts überschrieben, bitte erneut ausführen.');
  if (!d.ok) die('POST /flows: HTTP ' + d.status + ' ' + (await d.text()).slice(0, 300));
  const after = await (await fetch(base + '/flows', { headers, signal: AbortSignal.timeout(15000) })).json();
  const norm = (list) => [...list].sort((a, b) => a.id.localeCompare(b.id));
  if (!isDeepStrictEqual(norm(after.flows), norm(next))) die('Nachkontrolle: Flows auf Loki weichen vom Soll ab. Sicherung: ' + backup);
  if (opt('--actuator') && !opt('--remove')) {
    const c = await fetch(base + '/credentials/tab/' + TAB, { headers, signal: AbortSignal.timeout(15000) });
    const has = c.ok ? await c.json() : {};
    const set = !!(has.has_FAMILY_2B_FRITZ_USER && has.has_FAMILY_2B_FRITZ_PASSWORD);
    console.log('FRITZ!-Zugang im Tab hinterlegt: ' + (set ? 'ja' : 'NEIN (Schreibknoten verwirft jeden Befehl)'));
    if (creds && !set) die('Zugangsdaten nach dem Deployment nicht vorhanden. Sicherung: ' + backup);
  }
  console.log(`Angewendet und geprüft (rev ${after.rev}). Rückweg: install.cjs --remove --apply oder Sicherung ${backup} einspielen.`);
}
if (require.main === module) main().catch((e) => die(e.message));
module.exports = { plan, ours, readFritzCredentials, deployBody };
