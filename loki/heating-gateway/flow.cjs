'use strict';
// Builds the Node-RED nodes of the heating control gateway on Loki: one new tab plus one link
// node in the existing "Familien-App" tab (Phase 2A), which forwards the FRITZ! getDevice
// messages it already receives. No other tab is touched (see install.cjs).
//
// Variants:
//   actuator: false (default) - the tab contains no FRITZ! write node at all. Even with every
//             switch set, nothing can reach a radiator. Writes are simulated in core.js.
//   actuator: true            - adds the FRITZ! write node (fritz-write.js) behind a guard that
//             re-checks the local configuration for every message. The write node logs in on
//             its own and never uses the shared "Fritzbox" connection of the other FRITZ! flows:
//             a failing or hanging write cannot stall them, and nothing is ever written twice.
const fs = require('node:fs');
const path = require('node:path');

const TAB = 'fa18dec26b000000';
const PHASE_2A_TAB = 'fa18dec26a000000';
const PHASE_2A_GETDEVICE = 'fa18dec26a000005'; // function "FRITZ! getDevice × 9"
const FRITZ_API = 'b5157899df933f64'; // existing fritz-api config node "Fritzbox"
const LINK_OUT = 'fa18dec26b000100'; // lives in the Phase 2A tab
// Phase 2A telemetry reply node "Antwort und Wartezeit". It lives outside our tab; the installer
// replaces its code, and only that, when it still has exactly one of the two known versions.
const PHASE_2A_REPLY = 'fa18dec26a000013';
const PHASE_2A_REPLY_OLD = "\n const code=Number(msg.statusCode)\n const ok=code===204\n const tries=ok?0:Math.min(5,(flow.get('faErrors')||0)+1)\n const delay=ok?0:code>=400&&code<500&&code!==429?300:Math.min(300,30*2**(tries-1))\n flow.set('faErrors',tries);flow.set('faNext',Date.now()+delay*1000)\n node.status({fill:ok?'green':'red',shape:ok?'dot':'ring',text:ok?'204 · empfangen':(Number.isInteger(code)?'HTTP '+code:'Transportfehler')+' · '+delay+' s'})\n return null\n";
const PHASE_2A_REPLY_FUNC = "\n const code=Number(msg.statusCode)\n const ok=code===204\n const tries=ok?0:Math.min(5,(flow.get('faErrors')||0)+1)\n // One 4xx while Sleipnir recreates the backend comes from forward-auth, not from the app\n // (26.12. 15:09): pause 300 s only when it persists.\n const lasting=code>=400&&code<500&&code!==429&&tries>=4\n const delay=ok?0:lasting?300:Math.min(300,30*2**(tries-1))\n flow.set('faErrors',tries);flow.set('faNext',Date.now()+delay*1000)\n node.status({fill:ok?'green':'red',shape:ok?'dot':'ring',text:ok?'204 · empfangen':(Number.isInteger(code)?'HTTP '+code:'Transportfehler')+' · '+delay+' s'})\n return null\n";
const STATE_DIR = '/data/family-heating-2b';
const id = (n) => 'fa18dec26b0000' + n.toString(16).padStart(2, '0');

const WRITE_WINDOW = 15000; // an actuator message not written within 15 s is dropped
const coreSource = () => fs.readFileSync(path.join(__dirname, 'core.js'), 'utf8');
// The binding limits for manual changes, the same file the backend and the app use.
const RULES_FILE = path.join(__dirname, '..', '..', 'shared', 'constants', 'heatingRules.json');
const rulesSource = () => JSON.stringify(JSON.parse(fs.readFileSync(RULES_FILE, 'utf8')));
const writerSource = () => fs.readFileSync(path.join(__dirname, 'fritz-write.js'), 'utf8');

// "On Start" of the gateway function node: build the gateway, load the persisted state.
function initialize(stateDir = STATE_DIR) {
  return `// Generated from loki/heating-gateway (family_app repository). Do not edit here.
const { createGateway } = (() => {
  const module = { exports: {} };
  const HEATING_RULES = Object.freeze(${rulesSource()});
${coreSource()}
  return module.exports;
})();
const dir = ${JSON.stringify(stateDir)}, file = dir + '/state.json';
const gw = createGateway({ env: (k) => env.get(k) });
let saved = null;
try {
  saved = JSON.parse(fs.readFileSync(file, 'utf8'));
} catch (e) {
  if (e.code !== 'ENOENT') {
    saved = { unreadable: true };
    node.error('Zustandsdatei nicht lesbar: ' + e.message);
  }
}
if (gw.load(saved)) {
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(file + '.tmp', gw.serialize(), { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
    gw.takeDirty();
  } catch (e) {
    gw.persisted(false);
    node.error('Zustand nicht speicherbar: ' + e.message);
  }
}
context.set('gw', gw);
node.status(gw.status());
`;
}

// Message handler. Order matters: the state is written to disk *before* any actuator
// message leaves the node (write-ahead), so a restart can never repeat a write.
const handlerCode = (stateDir = STATE_DIR) => `const gw = context.get('gw');
if (!gw) return null;
const file = ${JSON.stringify(stateDir + '/state.json')};
function save() {
  if (!gw.takeDirty()) return true;
  try {
    fs.writeFileSync(file + '.tmp', gw.serialize(), { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
    gw.persisted(true);
    gw.syncSoon();
    return true;
  } catch (e) {
    gw.persisted(false);
    node.error('Zustand nicht gespeichert, keine Ausgabe: ' + e.message);
    return false;
  }
}
let out = { actuations: [] };
let request = null;
if (msg.topic === 'fritz' || msg.kind === 'fritz') out = gw.observe(msg.ain, msg.payload);
else if (msg.topic === 'readback') out = gw.observe(msg.ain, msg.payload, msg.askedAt);
else if (msg.topic === 'tick') { out = gw.tick(); request = out.sync; }
else if (msg.topic === 'sync') out = gw.response(msg.statusCode, msg.payload);
else if (msg.topic === 'halt') gw.halt();
else if (msg.topic === 'resume') gw.resume();
let acts = out.actuations || [];
if (!save()) {
  if (acts.length) gw.abort(acts);
  save();
  acts = [];
}
if (out.syncSoon) gw.syncSoon();
node.status(gw.status());
const http = request
  ? { topic: 'sync', url: request.url, method: 'POST', headers: request.headers, payload: request.body, requestTimeout: 10000, followRedirects: false }
  : null;
const notAfter = Date.now() + ${WRITE_WINDOW};
const real = acts.filter((a) => !a.simulated).map((a) => ({ deviceId: a.deviceId, ain: a.ain, targetC: a.targetC, kind: a.kind, notAfter }));
return [http, real.length ? real : null];
`;

// Defence in depth in front of the FRITZ! node: the configuration is read again for every
// message, the AIN must belong to a released device and the value must be a sane set point.
const guard = `const ains = ${JSON.stringify(
  Object.fromEntries(Object.entries(require('./core.js').THERMOSTATS).map(([a, i]) => [i, a])),
)};
const s = (k) => String(env.get(k) ?? '').trim();
const released = s('FAMILY_2B_DEVICES').split(',').map((x) => x.trim());
const ok =
  s('FAMILY_2B_ENABLED') === 'true' && s('FAMILY_2B_MODE') === 'full' && s('FAMILY_2B_WRITE') === 'true' &&
  s('FAMILY_2B_ACTUATOR') === 'fritz' && released.includes(msg.deviceId) && ains[msg.deviceId] === msg.ain &&
  Number.isFinite(msg.targetC) && msg.targetC >= 8 && msg.targetC <= 28 && Math.round(msg.targetC * 2) === msg.targetC * 2 &&
  Number.isFinite(msg.notAfter);
if (!ok) {
  node.warn('Aktorausgabe verworfen: ' + msg.deviceId);
  node.status({ fill: 'red', shape: 'ring', text: 'verworfen ' + msg.deviceId });
  return null;
}
node.status({ fill: 'blue', shape: 'dot', text: msg.deviceId + ' → ' + msg.targetC + ' °C' });
return { deviceId: msg.deviceId, ain: msg.ain, targetC: msg.targetC, notAfter: msg.notAfter };
`;

// FRITZ! write node. Contained: the handler returns at once, the write resolves to an outcome
// (see fritz-write.js), the outcome goes to the node status and the log. No retry. The node's
// own read-backs (queried after the write, with their start time) go back to the gateway,
// which decides confirmed/uncertain from them.
const writerInit = () => `// Generated from loki/heating-gateway (family_app repository). Do not edit here.
const { createWriter } = (() => {
  const module = { exports: {} };
${writerSource()}
  return module.exports;
})();
context.set('writer', createWriter({
  env: (k) => env.get(k),
  http,
  https,
  md5: (buf) => crypto.createHash('md5').update(buf).digest('hex'),
  now: () => Date.now(),
  setTimeout,
  clearTimeout,
}));
node.status({});
`;

const writerCode = `const writer = context.get('writer');
if (!writer) {
  node.error('FRITZ!-Schreibpfad nicht bereit, verworfen: ' + msg.deviceId);
  return null;
}
node.status({ fill: 'blue', shape: 'dot', text: msg.deviceId + ' → ' + msg.targetC + ' °C …' });
writer
  .write(msg)
  .then((r) => {
    const text = r.deviceId + ' ' + r.targetC + ' °C: ' + r.outcome + (r.reason ? ' (' + r.reason + ')' : '') + ', ' + r.ms + ' ms';
    node.status({ fill: r.outcome === 'sent' ? 'green' : r.outcome === 'not_sent' ? 'yellow' : 'red', shape: 'dot', text });
    if (r.outcome === 'sent') node.log('FRITZ! ' + text);
    else node.warn('FRITZ! ' + text + ' – keine Wiederholung, die Rückmessung entscheidet');
    for (const b of r.readbacks || []) node.send({ topic: 'readback', ain: msg.ain, payload: b.payload, askedAt: b.askedAt });
  })
  .catch(() => {});
return null;
`;

function nodes({ actuator = false, stateDir = STATE_DIR, fritzUrl = '' } = {}) {
  const libs = [{ var: 'fs', module: 'fs' }];
  const at = (x, y) => ({ x, y });
  const list = [
    {
      id: TAB,
      type: 'tab',
      label: 'Familien-App · Steuerung',
      disabled: false,
      info:
        'Heizungssteuerung der Familien-App (Phase 2B), generiert aus loki/heating-gateway im family_app-Repository.\n\n' +
        'Konfiguration über Umgebungsvariablen des Node-RED-Containers: FAMILY_2B_ENABLED, FAMILY_2B_MODE (p0|full), ' +
        'FAMILY_2B_WRITE, FAMILY_2B_ACTUATOR (simulated|fritz), FAMILY_2B_DEVICES, FAMILY_HEATING_CONTROL_TOKEN; ' +
        'Mit Aktor: FRITZ!-Zugang als Umgebungsvariablen dieses Tabs (FAMILY_2B_FRITZ_USER und ' +
        'FAMILY_2B_FRITZ_PASSWORD verschlüsselt im Node-RED-Zugangsdatenspeicher, Adresse aus der Verbindung ' +
        '"Fritzbox"), eigene Anmeldung je Schreibbefehl.\n\n' +
        'NOTAUS: Knopf "NOTAUS" drücken. Wirkt sofort und bleibt über Neustarts bestehen.\n' +
        (actuator ? 'Variante MIT FRITZ!-Aktor.' : 'Variante OHNE FRITZ!-Aktor: kann keine Heizkörper verstellen.'),
      // FRITZ! login of the write node: the same FRITZ!Box user as the existing "Fritzbox" connection,
      // kept in Node-RED's encrypted credential store (flows_cred.json) as credential-type tab
      // variables; the values never appear in the flow. The address is copied from that connection.
      env: actuator
        ? [
            { name: 'FAMILY_2B_FRITZ_URL', type: 'str', value: fritzUrl },
            { name: 'FAMILY_2B_FRITZ_USER', type: 'cred' },
            { name: 'FAMILY_2B_FRITZ_PASSWORD', type: 'cred' },
          ]
        : [],
    },
    {
      id: id(1),
      type: 'comment',
      z: TAB,
      name: actuator ? 'Steuerung · mit FRITZ!-Aktor' : 'Steuerung · ohne Aktor (nur Status und Simulation)',
      info: 'Nicht von Hand ändern. Änderungen über das Repository und install.cjs.',
      ...at(220, 40),
      wires: [],
    },
    {
      id: id(2),
      type: 'link in',
      z: TAB,
      name: 'Steuerung · FRITZ! getDevice × 9',
      links: [LINK_OUT],
      ...at(160, 120),
      wires: [[id(4)]],
    },
    {
      id: id(3),
      type: 'inject',
      z: TAB,
      name: 'Takt 5 s',
      props: [{ p: 'topic', vt: 'str' }],
      repeat: '5',
      crontab: '',
      once: true,
      onceDelay: '3',
      topic: 'tick',
      ...at(130, 180),
      wires: [[id(4)]],
    },
    {
      id: id(4),
      type: 'function',
      z: TAB,
      name: 'Gateway 2B',
      func: handlerCode(stateDir),
      outputs: 2,
      timeout: 0,
      noerr: 0,
      initialize: initialize(stateDir),
      finalize: '',
      libs,
      ...at(420, 180),
      wires: [[id(5)], [id(8)]],
    },
    {
      id: id(5),
      type: 'http request',
      z: TAB,
      name: 'HTTPS · Steuerung',
      method: 'use',
      ret: 'txt',
      paytoqs: 'ignore',
      url: '',
      tls: '',
      persist: false,
      proxy: '',
      insecureHTTPParser: false,
      authType: '',
      senderr: true,
      headers: [],
      ...at(660, 140),
      wires: [[id(4)]],
    },
    {
      id: id(6),
      type: 'catch',
      z: TAB,
      name: 'Transportfehler',
      scope: [id(5)],
      uncaught: false,
      ...at(660, 80),
      wires: [[id(7)]],
    },
    {
      id: id(7),
      type: 'change',
      z: TAB,
      name: 'als Sync-Antwort',
      rules: [
        { t: 'set', p: 'topic', pt: 'msg', to: 'sync', tot: 'str' },
        { t: 'set', p: 'statusCode', pt: 'msg', to: '0', tot: 'num' },
      ],
      ...at(860, 80),
      wires: [[id(4)]],
    },
    {
      id: id(8),
      type: 'function',
      z: TAB,
      name: actuator ? 'Aktor-Schutz' : 'Aktor-Schutz (kein Aktor angeschlossen)',
      func: guard,
      outputs: 1,
      timeout: 0,
      noerr: 0,
      initialize: '',
      finalize: '',
      libs: [],
      ...at(660, 220),
      wires: [actuator ? [id(9)] : []],
    },
    {
      id: id(10),
      type: 'inject',
      z: TAB,
      name: 'NOTAUS',
      props: [{ p: 'topic', vt: 'str' }],
      repeat: '',
      crontab: '',
      once: false,
      onceDelay: 0.1,
      topic: 'halt',
      ...at(130, 260),
      wires: [[id(4)]],
    },
    {
      id: id(11),
      type: 'inject',
      z: TAB,
      name: 'Notaus aufheben',
      props: [{ p: 'topic', vt: 'str' }],
      repeat: '',
      crontab: '',
      once: false,
      onceDelay: 0.1,
      topic: 'resume',
      ...at(150, 320),
      wires: [[id(4)]],
    },
  ];
  if (actuator)
    list.push({
      id: id(9),
      type: 'function',
      z: TAB,
      name: 'FRITZ! Sollwert schreiben',
      func: writerCode,
      outputs: 1,
      timeout: 0,
      noerr: 0,
      initialize: writerInit(),
      finalize: '',
      libs: [
        { var: 'http', module: 'http' },
        { var: 'https', module: 'https' },
        { var: 'crypto', module: 'crypto' },
      ],
      ...at(880, 220),
      wires: [[id(4)]],
    });
  // In the Phase 2A tab: forwards the existing getDevice messages to this tab.
  const link = {
    id: LINK_OUT,
    type: 'link out',
    z: PHASE_2A_TAB,
    name: '→ Steuerung',
    mode: 'link',
    links: [id(2)],
    x: 560,
    y: 100,
    wires: [],
  };
  return { tab: list, link };
}

module.exports = {
  nodes,
  TAB,
  PHASE_2A_TAB,
  PHASE_2A_GETDEVICE,
  PHASE_2A_REPLY,
  PHASE_2A_REPLY_OLD,
  PHASE_2A_REPLY_FUNC,
  FRITZ_API,
  LINK_OUT,
  STATE_DIR,
  RULES_FILE,
};
