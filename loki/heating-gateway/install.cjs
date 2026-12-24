#!/usr/bin/env node
'use strict';
// Installs, updates or removes the heating control tab on Loki through the Node-RED admin API.
//
//   node loki/heating-gateway/install.cjs [--url http://loki.local:1880] [--actuator] [--apply]
//   node loki/heating-gateway/install.cjs --remove [--apply]
//   node loki/heating-gateway/install.cjs --build <file>      (write the nodes as JSON, offline)
//
// Without --apply nothing is deployed: the script backs up the live flows, shows what would
// change and verifies that every node outside this integration stays byte-identical.
// With --apply it deploys with "Node-RED-Deployment-Type: nodes" (only the changed nodes
// restart), using the revision it read (a concurrent edit in the editor makes it fail) and
// reads the flows back to verify the result.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { nodes, TAB, PHASE_2A_TAB, PHASE_2A_GETDEVICE, FRITZ_API, LINK_OUT } = require('./flow.cjs');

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

// Our nodes: the tab and everything on it, plus the link node in the Phase 2A tab.
const ours = (n) => n.id === TAB || n.z === TAB || n.id === LINK_OUT;

function plan(flows, { remove, actuator }) {
  const byId = new Map(flows.map((n) => [n.id, n]));
  const src = byId.get(PHASE_2A_GETDEVICE);
  if (!byId.has(PHASE_2A_TAB) || !src || src.z !== PHASE_2A_TAB || src.type !== 'function')
    die('Phase-2A-Tab oder Knoten "FRITZ! getDevice × 9" nicht wie erwartet vorhanden.');
  if (!byId.has(FRITZ_API) || byId.get(FRITZ_API).type !== 'fritz-api') die('FRITZ!-Verbindung ' + FRITZ_API + ' fehlt.');
  if (!Array.isArray(src.wires) || src.wires.length !== 1) die('Unerwartete Ausgänge an ' + PHASE_2A_GETDEVICE);
  const foreign = flows.filter((n) => !ours(n) && n.id !== PHASE_2A_GETDEVICE);
  const wire = src.wires[0].filter((w) => w !== LINK_OUT);
  const next = foreign.map((n) => n);
  const tap = { ...src, wires: [remove ? wire : [...wire, LINK_OUT]] };
  next.push(tap);
  if (!remove) {
    const { tab, link } = nodes({ actuator });
    next.push(link, ...tab);
  }
  // Invariant: nothing else changes.
  const before = new Map(flows.filter((n) => !ours(n) && n.id !== PHASE_2A_GETDEVICE).map((n) => [n.id, n]));
  for (const n of next) if (before.has(n.id) && !isDeepStrictEqual(before.get(n.id), n)) die('Fremder Knoten verändert: ' + n.id);
  if (next.filter((n) => before.has(n.id)).length !== before.size) die('Fremde Knoten fehlen.');
  const { wires, ...rest } = src;
  const { wires: w2, ...rest2 } = tap;
  if (!isDeepStrictEqual(rest, rest2)) die('Phase-2A-Knoten würde mehr als einen Ausgang ändern.');
  return next;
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

  const next = plan(live.flows, { remove: opt('--remove'), actuator: opt('--actuator') });
  const oldOurs = live.flows.filter(ours);
  const newOurs = next.filter(ours);
  const changed = newOurs.filter((n) => !isDeepStrictEqual(oldOurs.find((o) => o.id === n.id), n)).map((n) => n.id);
  const removed = oldOurs.filter((o) => !newOurs.some((n) => n.id === o.id)).map((n) => n.id);
  const tapChanged = !isDeepStrictEqual(
    live.flows.find((n) => n.id === PHASE_2A_GETDEVICE).wires,
    next.find((n) => n.id === PHASE_2A_GETDEVICE).wires,
  );
  console.log(`Variante: ${opt('--remove') ? 'ENTFERNEN' : opt('--actuator') ? 'MIT FRITZ!-Aktor' : 'ohne Aktor'}`);
  console.log(`Neu/geändert: ${changed.length} · entfernt: ${removed.length} · Phase-2A-Abzweig geändert: ${tapChanged}`);
  console.log(`Alle ${live.flows.length - oldOurs.length - 1} übrigen Knoten unverändert (geprüft).`);
  if (!changed.length && !removed.length && !tapChanged) return console.log('Nichts zu tun.');
  if (!opt('--apply')) return console.log('Probelauf: nichts geändert. Anwenden mit --apply.');

  const d = await fetch(base + '/flows', {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json', 'Node-RED-Deployment-Type': 'nodes' },
    body: JSON.stringify({ rev: live.rev, flows: next }),
    signal: AbortSignal.timeout(30000),
  });
  if (d.status === 409) die('Flows wurden zwischenzeitlich geändert (409). Nichts überschrieben, bitte erneut ausführen.');
  if (!d.ok) die('POST /flows: HTTP ' + d.status + ' ' + (await d.text()).slice(0, 300));
  const after = await (await fetch(base + '/flows', { headers, signal: AbortSignal.timeout(15000) })).json();
  const norm = (list) => [...list].sort((a, b) => a.id.localeCompare(b.id));
  if (!isDeepStrictEqual(norm(after.flows), norm(next))) die('Nachkontrolle: Flows auf Loki weichen vom Soll ab. Sicherung: ' + backup);
  console.log(`Angewendet und geprüft (rev ${after.rev}). Rückweg: install.cjs --remove --apply oder Sicherung ${backup} einspielen.`);
}
if (require.main === module) main().catch((e) => die(e.message));
module.exports = { plan, ours };
