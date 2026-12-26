'use strict';
// Loki side of the heating control contract (docs/Heizung-Phase-2B.md, docs/Heizung-Loki-Gateway.md).
// Pure logic without Node-RED or I/O: the flow wrapper feeds FRITZ! observations, timer ticks
// and HTTP responses in, and carries out what comes back (HTTP request, actuator messages, a
// state write that must complete *before* any actuator message is sent).
//
// Safety rules implemented here:
// - No actuator output unless mode=full, write=true, not halted, state persisted and the device
//   is released locally. In P0 the gateway sends status only and never actuates.
// - A command is executed at most once: its id is journalled and persisted before actuation.
//   Commands issued before this process started, expired or with a future timestamp are rejected.
// - Success is only reported after a FRITZ! read-back that was *requested after* the write
//   started shows the requested set point (the write node reads back itself; regular status
//   polls may have been started before the write and never count as confirmation).
// - Holds the gateway owns (vacation, timed manual) are restored to the observed programme value,
//   and only while the switch point that value belongs to is still the next one.

// Limits shared with the app and the backend (shared/constants/heatingRules.json). In Node-RED
// the flow builder defines HEATING_RULES with the same file's content before this source.
/* global HEATING_RULES */
const RULES = typeof HEATING_RULES !== 'undefined' ? HEATING_RULES : require('../../shared/constants/heatingRules.json');
const THERMOSTATS = {
  '099950291273': 'thermostat_buero',
  '099950287473': 'thermostat_kueche',
  '099950283095': 'thermostat_essecke',
  '099950280121': 'thermostat_buecherecke',
  '099950288527': 'thermostat_schlafzimmer',
  '099950291097': 'thermostat_samu',
  '099950291298': 'thermostat_smilla',
  '099950279651': 'thermostat_sophine',
  '099950288428': 'thermostat_silja',
};
const IDS = Object.values(THERMOSTATS);
const AIN = Object.fromEntries(Object.entries(THERMOSTATS).map(([a, id]) => [id, a]));
// Vacation: comfort is kept on weekdays until this Berlin time. Bedroom never.
const VACATION_END = {
  thermostat_kueche: '13:00',
  thermostat_essecke: '13:00',
  thermostat_buecherecke: '13:00',
  thermostat_samu: '13:30',
  thermostat_smilla: '13:30',
  thermostat_sophine: '13:30',
  thermostat_silja: '13:30',
  thermostat_buero: '15:00',
};
const WINDOW_FROM = 8 * 60,
  WINDOW_TO = 8 * 60 + 15;
const COMFORT_MIN = 21;
const ENDPOINT = 'https://family.skords.de/api/smarthome/v2/heating/sync';
const SYNC_EVERY = 15000,
  SYNC_MIN_GAP = 7000; // at most ~8.6 requests per minute, the app allows 10
// Consecutive 4xx answers before the long pause; the quick retries before it span 15 + 30 + 60 s,
// longer than a backend restart takes to become healthy behind Traefik.
const PERSISTENT_4XX = 4;
const READBACK_TIMEOUT = 150000; // backend treats pending > 210 s as unresolved
const FRESH = RULES.freshMs; // observation age accepted for a decision
const MARGIN = RULES.switchMarginMs,
  AHEAD = RULES.maxSwitchAheadMs;
const EVENTS_MAX = 64;
const JOURNAL_KEEP = 26 * 3600000,
  JOURNAL_MAX = 2048;
const STATE_VERSION = 1;

const iso = (ms) => new Date(ms).toISOString();
const isoOk = (v) =>
  typeof v === 'string' &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v) &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString() === v;
const dayOk = (v) =>
  typeof v === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(v) &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().slice(0, 10) === v;
const tokenOk = (v) => typeof v === 'string' && /^[-_A-Za-z0-9]{43}$/.test(v);
const half = (v) => Number.isFinite(v) && Math.round(v * 2) === v * 2;
const uuidOk = (v) => typeof v === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(v);

const fmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Berlin',
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  weekday: 'short',
});
function berlin(ms) {
  const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const wd = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(p.weekday) + 1;
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    minutes: Number(p.hour) * 60 + Number(p.minute),
    weekday: wd,
    wall: Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second),
  };
}
// Instant of a Berlin wall-clock time on a given date (DST-safe for times away from 02:00-03:00).
function berlinAt(date, hhmm) {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = hhmm.split(':').map(Number);
  const wall = Date.UTC(y, m - 1, d, hh, mm);
  let t = wall;
  for (let i = 0; i < 2; i++) t = wall - (berlin(t).wall - t);
  return t;
}
const today = (ms) => berlin(ms).date;
function planValid(p) {
  if (!p || !dayOk(p.startDate) || !dayOk(p.endDate)) return false;
  const span = Date.parse(p.endDate) - Date.parse(p.startDate);
  return span >= 0 && span < 90 * 86400000;
}
const planActive = (p, ms) => !!p && p.startDate <= today(ms) && p.endDate >= today(ms);

// FRITZ! AHA values: temperatures in 0.5 °C steps (16..56), 253 = off, 254 = on.
function num(v) {
  if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim())) v = Number(v);
  return Number.isFinite(v) ? v : null;
}
const flag = (v) => (v === true || v === 1 || v === '1' ? true : v === false || v === 0 || v === '0' ? false : null);
function setPoint(v) {
  const n = num(v);
  return Number.isInteger(n) && n >= 8 && n <= 56 ? n / 2 : null;
}
function parseDevice(payload, at, askedAt = null) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const reachable = flag(payload.present);
  const h = payload.hkr && typeof payload.hkr === 'object' ? payload.hkr : {};
  const raw = num(h.tsoll);
  const nc = h.nextchange && typeof h.nextchange === 'object' ? h.nextchange : {};
  const end = num(nc.endperiod);
  const code = num(h.errorcode);
  const protectedState =
    flag(h.windowopenactiv) === true ||
    flag(h.boostactive) === true ||
    flag(h.holidayactive) === true ||
    flag(h.summeractive) === true ||
    raw === 253 ||
    raw === 254;
  return {
    observedAt: at,
    // When the FRITZ! query was started, if known (own read-back after a write), else null.
    askedAt: Number.isFinite(askedAt) && askedAt <= Date.parse(at) ? askedAt : null,
    reachable,
    targetC: reachable === true ? setPoint(h.tsoll) : null,
    nextAt: reachable === true && Number.isInteger(end) && end > 0 ? iso(end * 1000) : null,
    nextC: reachable === true ? setPoint(nc.tchange) : null,
    fault: reachable === true && code !== 0,
    protected: reachable === true && protectedState,
  };
}

function readConfig(get) {
  const s = (k) => String(get(k) ?? '').trim();
  const errors = [];
  const enabled = s('FAMILY_2B_ENABLED');
  const mode = s('FAMILY_2B_MODE') || 'p0';
  const write = s('FAMILY_2B_WRITE') || 'false';
  const actuator = s('FAMILY_2B_ACTUATOR') || 'simulated';
  const devices = s('FAMILY_2B_DEVICES')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  const url = s('FAMILY_2B_URL') || ENDPOINT;
  const token = s('FAMILY_HEATING_CONTROL_TOKEN');
  if (!['true', 'false', ''].includes(enabled)) errors.push('FAMILY_2B_ENABLED');
  if (!['p0', 'full'].includes(mode)) errors.push('FAMILY_2B_MODE');
  if (!['true', 'false'].includes(write)) errors.push('FAMILY_2B_WRITE');
  if (!['simulated', 'fritz'].includes(actuator)) errors.push('FAMILY_2B_ACTUATOR');
  if (devices.some((d) => !IDS.includes(d)) || new Set(devices).size !== devices.length)
    errors.push('FAMILY_2B_DEVICES');
  if (write === 'true' && mode !== 'full') errors.push('FAMILY_2B_WRITE ohne MODE=full');
  if (url !== ENDPOINT && !/^http:\/\/127\.0\.0\.1:\d+\/api\/smarthome\/v2\/heating\/sync$/.test(url))
    errors.push('FAMILY_2B_URL');
  if (enabled === 'true' && !tokenOk(token)) errors.push('FAMILY_HEATING_CONTROL_TOKEN');
  if (tokenOk(token) && token === s('FAMILY_TELEMETRY_TOKEN')) errors.push('Token = v1-Token');
  return {
    enabled: enabled === 'true',
    mode,
    write: write === 'true',
    actuator,
    devices: new Set(devices),
    url,
    token,
    errors,
  };
}

function freshState() {
  return { version: STATE_VERSION, revision: 0, plan: null, halted: false, journal: [], events: [], devices: {} };
}
function validState(s) {
  return (
    s &&
    typeof s === 'object' &&
    s.version === STATE_VERSION &&
    Number.isSafeInteger(s.revision) &&
    s.revision >= 0 &&
    (s.plan === null || planValid(s.plan)) &&
    typeof s.halted === 'boolean' &&
    Array.isArray(s.journal) &&
    s.journal.every((r) => r && uuidOk(r.commandId) && isoOk(r.at) && typeof r.status === 'string') &&
    (s.events === undefined || (Array.isArray(s.events) && s.events.every((e) => e && typeof e.id === 'string' && isoOk(e.at)))) &&
    s.devices &&
    typeof s.devices === 'object' &&
    Object.keys(s.devices).every((k) => IDS.includes(k))
  );
}

function createGateway({ env, now = Date.now, bootAt = now() }) {
  const cfg = readConfig(env);
  let state = null; // persisted
  let corrupt = false;
  let persistOk = true;
  const obs = {}; // deviceId -> latest observation (real FRITZ! data)
  const prev = {}; // deviceId -> previous real observation
  let nextSync = 0,
    lastSync = 0,
    errors = 0,
    lastStatus = '',
    syncInFlight = false;
  let dirty = false;

  const dev = (id) => (state.devices[id] ||= { last: null, lastAt: null, lastKind: null, hold: null, pending: null, vac: null, sim: null, trans: null });
  const full = () => cfg.mode === 'full';
  function writeEnabled() {
    return (
      cfg.enabled &&
      full() &&
      cfg.write &&
      !cfg.errors.length &&
      !!state &&
      !corrupt &&
      persistOk &&
      !state.halted &&
      state.journal.length < JOURNAL_MAX
    );
  }
  // Observation as the app should see it: the simulator overlays its set point until the
  // programme moves on to a new switch point, as a FRITZ! manual change would.
  function view(id) {
    const o = obs[id];
    if (!o) return null;
    const d = state && state.devices[id];
    if (cfg.actuator === 'simulated' && d && d.sim && o.reachable === true && o.nextAt === d.sim.nextAt && Date.parse(o.observedAt) > d.sim.at)
      return { ...o, targetC: d.sim.targetC };
    return o;
  }
  function blocked(id, t) {
    const o = view(id);
    if (!cfg.devices.has(id)) return 'unverified';
    if (!o) return 'no_data'; // nothing read since the start: not a fault, just not known yet
    if (o.reachable === null) return 'fault_or_unknown';
    if (o.reachable === false) return 'offline';
    if (o.fault) return 'fault_or_unknown';
    if (o.protected) return 'protected_or_unknown';
    return null;
  }
  // Same rule as the app (backend manualBlock), re-checked locally before any output.
  function manualBlock(id, t) {
    const b = blocked(id, t);
    if (b) return b;
    const d = dev(id),
      o = view(id);
    if (d.pending) return 'busy';
    if (t - Date.parse(o.observedAt) > FRESH || t < Date.parse(o.observedAt)) return 'stale';
    if (o.targetC === null) return 'unknown_value';
    const gap = o.nextAt ? Date.parse(o.nextAt) - t : 0;
    if (o.nextC === null || gap <= MARGIN || gap > AHEAD) return 'next_unknown_or_close';
    return null;
  }

  // System event for the central log, tied to the order that started the hold (none for vacation).
  function event(id, type, h, t) {
    const e = {
      id: type + ':' + id + ':' + t,
      at: iso(t),
      deviceId: id,
      commandId: h && uuidOk(h.commandId) ? h.commandId : null,
      kind: h && h.kind === 'vacation' ? 'vacation' : 'manual',
      type,
      targetC: h && half(h.targetC) ? h.targetC : null,
      programC: h && half(h.programC) ? h.programC : null,
    };
    if (!state.events.some((x) => x.id === e.id)) state.events.push(e);
    if (state.events.length > EVENTS_MAX) state.events = state.events.slice(-EVENTS_MAX);
    dirty = true;
  }

  function record(commandId, status, reason, t) {
    const at = iso(t);
    const i = state.journal.findIndex((r) => r.commandId === commandId);
    const entry = { commandId, at, status, reason: reason ?? null };
    if (i >= 0) {
      // Strictly later timestamps for each transition (the app rejects equal ones).
      if (Date.parse(state.journal[i].at) >= t) entry.at = iso(Date.parse(state.journal[i].at) + 1);
      state.journal[i] = entry;
    } else state.journal.push(entry);
    dirty = true;
  }
  const known = (id) => state.journal.some((r) => r.commandId === id);

  // Start an actuator write. Returns the actuator message; the wrapper must persist first.
  function actuate(id, targetC, kind, t, extra) {
    const d = dev(id),
      o = view(id);
    d.pending = { targetC, before: o.targetC, nextAt: o.nextAt, at: t, kind, commandId: extra.commandId ?? null, hold: extra.hold ?? null };
    d.last = 'pending';
    d.lastAt = iso(t);
    d.lastKind = kind;
    dirty = true;
    if (cfg.actuator === 'simulated') {
      d.sim = { targetC, nextAt: o.nextAt, at: t };
      return { simulated: true, deviceId: id, targetC, kind };
    }
    return { simulated: false, deviceId: id, ain: AIN[id], targetC, kind };
  }

  function finishPending(id, status, t) {
    const d = dev(id),
      p = d.pending;
    d.pending = null;
    d.last = status;
    d.lastAt = iso(t);
    if (p.commandId) record(p.commandId, status, null, t);
    else if (p.kind === 'restore') event(id, status === 'confirmed' ? 'restored' : 'restore_uncertain', p.hold, t);
    if (status === 'confirmed') {
      if (p.kind === 'restore') d.hold = null;
      else if (d.hold && d.hold.pendingStart) delete d.hold.pendingStart;
    } else if (p.kind === 'restore') {
      // No second attempt: leave the device as it is and say so.
      d.hold = null;
      d.vac = { date: today(t), reason: 'restore_unverified', done: true };
    } else if (d.hold && d.hold.pendingStart) d.hold = null; // never confirmed: nothing to restore
    dirty = true;
  }

  // Read-back of the requested set point. Only a query started after the write began counts:
  // the write node's own read-back carries that start time. A regular poll that was already
  // running when the write started could otherwise be mistaken for a confirmation.
  function readback(id, t) {
    const d = dev(id),
      p = d.pending,
      o = view(id);
    if (!p || !o) return;
    const seenAfter =
      o.askedAt !== null ? o.askedAt > p.at : cfg.actuator === 'simulated' && Date.parse(o.observedAt) > p.at;
    if (seenAfter && o.reachable === true && o.targetC === p.targetC && o.nextAt === p.nextAt) finishPending(id, 'confirmed', t);
    else if (seenAfter && o.reachable === true && o.nextAt !== p.nextAt) finishPending(id, 'uncertain', t);
    else if (t - p.at >= READBACK_TIMEOUT)
      finishPending(id, o.reachable === true && o.targetC !== p.before && o.targetC !== p.targetC ? 'overridden' : 'uncertain', t);
  }

  // A confirmed hold that is no longer visible on the device was changed by someone else.
  // Only after two different observations disagree: a status poll that was already running
  // during the write may still deliver the value from before it.
  function watchHold(id, t) {
    const d = dev(id),
      h = d.hold,
      o = view(id);
    if (!h || d.pending || h.pendingStart || !o || o.reachable !== true) return;
    if (o.nextAt !== h.nextAt) {
      d.hold = null; // FRITZ! moved on to the next switch point; the programme is in charge again
      event(id, 'program_took_over', h, t);
    } else if (o.targetC !== h.targetC) {
      if (!h.mismatchAt) {
        h.mismatchAt = o.observedAt;
        dirty = true;
      } else if (h.mismatchAt !== o.observedAt) {
        d.hold = null;
        d.last = 'overridden';
        d.lastAt = iso(t);
        event(id, 'overridden', h, t);
      }
    } else if (h.mismatchAt) {
      delete h.mismatchAt;
      dirty = true;
    }
  }

  function trackTransition(id, o) {
    const p = prev[id],
      d = dev(id);
    if (!p || p.reachable !== true || o.reachable !== true || p.targetC === null || o.targetC === null) return;
    if (o.targetC === p.targetC) return;
    const day = today(Date.parse(o.observedAt));
    const own = d.pending || (d.sim && d.sim.at >= Date.parse(p.observedAt));
    if (own) return;
    const gap = Date.parse(o.observedAt) - Date.parse(p.observedAt);
    if (p.targetC >= COMFORT_MIN && o.targetC < p.targetC && gap <= 300000 && today(Date.parse(p.observedAt)) === day)
      d.trans = { date: day, comfortC: p.targetC, programC: o.targetC, at: o.observedAt, nextAt: o.nextAt };
    else if (d.trans && d.trans.date === day) d.trans = { ...d.trans, broken: true };
    dirty = true;
  }

  function vacationStep(id, t, out) {
    const d = dev(id),
      b = berlin(t);
    const endHhmm = VACATION_END[id];
    const setVac = (r) => {
      if (d.vac?.reason !== r) dirty = true;
      d.vac = { date: b.date, reason: r, done: d.vac?.date === b.date ? d.vac.done : false };
    };
    if (!endHhmm) return; // bedroom
    if (!state.plan || !planActive(state.plan, t) || b.weekday > 5) {
      if (d.vac && d.vac.reason !== null) {
        d.vac = null;
        dirty = true;
      }
      return;
    }
    if (d.vac?.date === b.date && d.vac.done) return;
    if (b.minutes < WINDOW_FROM) return;
    if (b.minutes >= WINDOW_TO) {
      setVac('window_missed');
      d.vac.done = true;
      return;
    }
    if (!writeEnabled()) return setVac('disabled');
    if (d.hold && d.hold.kind === 'manual') {
      setVac('manual_priority');
      d.vac.done = true;
      return;
    }
    const why = manualBlock(id, t);
    if (why) return setVac(why === 'next_unknown_or_close' ? 'schedule_unverified' : why === 'unverified' ? 'unverified' : why);
    const o = view(id),
      tr = d.trans;
    if (!tr || tr.date !== b.date || tr.broken || o.targetC !== tr.programC || o.nextAt !== tr.nextAt)
      return setVac('no_transition_proof');
    if (berlin(Date.parse(tr.at)).minutes < WINDOW_FROM - 60) return setVac('no_transition_proof');
    const end = berlinAt(b.date, endHhmm);
    const next = Date.parse(o.nextAt);
    if (end <= t) return setVac('window_missed');
    d.hold = {
      kind: 'vacation',
      targetC: tr.comfortC,
      programC: tr.programC,
      nextAt: o.nextAt,
      restoreAt: end < next ? iso(end) : null,
      pendingStart: true,
    };
    d.vac = { date: b.date, reason: null, done: true };
    out.actuations.push(actuate(id, tr.comfortC, 'vacation', t, {}));
  }

  function restoreStep(id, t, out) {
    const d = dev(id),
      h = d.hold;
    if (!h || d.pending || h.pendingStart) return;
    const planGone = h.kind === 'vacation' && (!state.plan || !planActive(state.plan, t));
    const due = (h.restoreAt && Date.parse(h.restoreAt) <= t) || planGone;
    // Without write access (emergency stop, restart, release withdrawn) the hold stays recorded;
    // FRITZ! itself returns to the programme at the next switch point at the latest.
    if (!due || !writeEnabled()) return;
    const o = view(id);
    if (blocked(id, t) || !o || t - Date.parse(o.observedAt) > FRESH || o.targetC !== h.targetC || o.nextAt !== h.nextAt) {
      // Do not guess: leave the device as it is and say so.
      d.hold = null;
      d.vac = { date: today(t), reason: 'restore_unverified', done: true };
      event(id, 'restore_unverified', h, t);
      return;
    }
    if (Date.parse(h.nextAt) - t <= MARGIN) {
      d.hold = null; // the programme takes over by itself
      event(id, 'program_took_over', h, t);
      return;
    }
    out.actuations.push(actuate(id, h.programC, 'restore', t, { hold: h }));
  }

  function prune(t) {
    const before = state.journal.length;
    state.journal = state.journal.filter((r) => r.status === 'pending' || t - Date.parse(r.at) < JOURNAL_KEEP);
    const events = state.events.length;
    state.events = state.events.filter((e) => t - Date.parse(e.at) < JOURNAL_KEEP);
    if (state.journal.length !== before || state.events.length !== events) dirty = true;
  }

  function automation(t) {
    const out = { actuations: [] };
    if (!state || corrupt || !full()) return out;
    prune(t);
    for (const id of IDS) {
      readback(id, t);
      watchHold(id, t);
      restoreStep(id, t, out);
      vacationStep(id, t, out);
    }
    if (!writeEnabled()) {
      // Never actuate without write access; holds stay recorded for a later restore.
      for (const a of out.actuations) {
        const d = dev(a.deviceId);
        d.pending = null;
        d.last = null;
      }
      out.actuations = [];
    }
    return out;
  }

  function payload(t) {
    const p0 = !full();
    return {
      schemaVersion: 1,
      gatewayId: 'loki',
      sentAt: iso(t),
      revision: p0 ? 0 : state.revision,
      plan: p0 ? null : state.plan,
      active: p0 ? false : planActive(state.plan, t),
      eveningExtension: false,
      writeEnabled: p0 ? false : writeEnabled(),
      devices: IDS.map((id) => {
        const o = view(id),
          d = state.devices[id] || {};
        const owned = d.hold && d.hold.restoreAt && Date.parse(d.hold.restoreAt) > t && !d.hold.pendingStart ? d.hold.restoreAt : null;
        return {
          deviceId: id,
          observedAt: o ? o.observedAt : null,
          targetC: o ? o.targetC : null,
          nextAt: o ? o.nextAt : null,
          nextC: o ? o.nextC : null,
          blocked: blocked(id, t),
          vacationBlocked: p0 ? null : d.vac && d.vac.date === today(t) ? d.vac.reason : null,
          last: p0 ? null : d.last ?? null,
          lastAt: p0 ? null : d.lastAt ?? null,
          lastKind: p0 ? null : d.lastKind ?? null,
          ownedUntil: p0 ? null : owned,
        };
      }),
      results: p0 ? [] : state.journal.slice(0, JOURNAL_MAX),
      ...(p0 ? {} : { events: state.events.slice(-EVENTS_MAX) }),
    };
  }

  function validCommand(c) {
    if (!c || typeof c !== 'object' || !uuidOk(c.commandId) || !isoOk(c.issuedAt) || !isoOk(c.expiresAt)) return false;
    if (!Number.isSafeInteger(c.expectedRevision) || c.expectedRevision < 0) return false;
    if (c.type === 'setTarget' || c.type === 'restoreProgram') {
      if (!IDS.includes(c.deviceId) || !half(c.expectedTargetC) || !isoOk(c.expectedNextAt) || !half(c.expectedNextC)) return false;
      if (c.type === 'setTarget') {
        if (!half(c.targetC) || c.targetC < RULES.minC || c.targetC > RULES.maxC) return false;
        if (c.untilAt !== undefined && !isoOk(c.untilAt)) return false;
      }
      return true;
    }
    if (c.type === 'setVacation') return planValid({ startDate: c.startDate, endDate: c.endDate });
    return c.type === 'cancelVacation';
  }

  // Decide about one command offered by the app. Returns actuator messages (after persisting).
  function command(c, t) {
    const out = { actuations: [] };
    if (!full()) return out; // P0: the app never offers; ignore if it did
    if (!c || !uuidOk(c.commandId)) return out; // cannot be journalled; the app sees it expire
    if (known(c.commandId)) return out; // offered again: executed or decided before
    const reject = (r) => (record(c.commandId, 'rejected', r, t), out);
    if (!validCommand(c)) return reject('invalid');
    if (Date.parse(c.issuedAt) < bootAt || Date.parse(c.issuedAt) > t + 5000 || Date.parse(c.expiresAt) <= t)
      return reject('expired_or_clock');
    if (!writeEnabled()) return reject('disabled');
    if (c.expectedRevision !== state.revision) return reject('revision_conflict');
    if (c.type === 'setVacation') {
      if (c.startDate < today(t) || !planValid(c)) return reject('invalid');
      state.plan = { startDate: c.startDate, endDate: c.endDate };
      state.revision++;
      record(c.commandId, 'stored', null, t);
      return out;
    }
    if (c.type === 'cancelVacation') {
      if (!state.plan || state.plan.endDate < today(t)) return reject('no_plan');
      state.plan = null;
      state.revision++;
      record(c.commandId, 'stored', null, t);
      return out; // vacation holds are restored by the next automation step
    }
    const id = c.deviceId,
      d = dev(id);
    const why = manualBlock(id, t);
    if (why) return reject(why);
    const o = view(id);
    if (o.targetC !== c.expectedTargetC || o.nextAt !== c.expectedNextAt || o.nextC !== c.expectedNextC) return reject('state_conflict');
    if (c.type === 'restoreProgram') {
      const h = d.hold;
      if (!h || h.kind !== 'manual' || h.targetC !== o.targetC || h.nextAt !== o.nextAt) return reject('restore_unverified');
      if (h.programC === o.targetC) {
        d.hold = null;
        record(c.commandId, 'confirmed', 'already_set', t);
        return out;
      }
      record(c.commandId, 'pending', null, t);
      out.actuations.push(actuate(id, h.programC, 'restore', t, { commandId: c.commandId }));
      return out;
    }
    let until = null;
    if (c.untilAt !== undefined) {
      const u = Date.parse(c.untilAt);
      if (u - t < RULES.minDurationMs || u > Date.parse(o.nextAt) - MARGIN) return reject('invalid');
      until = c.untilAt;
    }
    // Programme value to return to: the one under an earlier hold if there is one.
    const programC = d.hold && d.hold.nextAt === o.nextAt ? d.hold.programC : o.targetC;
    if (c.targetC === o.targetC) {
      // Nothing to write. With an end time the gateway still takes over the return.
      if (until && programC !== o.targetC)
        d.hold = { kind: 'manual', targetC: c.targetC, programC, nextAt: o.nextAt, restoreAt: until, commandId: c.commandId };
      record(c.commandId, 'confirmed', 'already_set', t);
      return out;
    }
    d.hold = { kind: 'manual', targetC: c.targetC, programC, nextAt: o.nextAt, restoreAt: until, pendingStart: true, commandId: c.commandId };
    record(c.commandId, 'pending', null, t);
    out.actuations.push(actuate(id, c.targetC, 'manual', t, { commandId: c.commandId }));
    return out;
  }

  const api = {
    config: cfg,
    load(saved) {
      if (saved === null || saved === undefined) {
        state = freshState();
        dirty = true;
        return true;
      }
      if (!validState(saved)) {
        corrupt = true;
        return false;
      }
      state = saved;
      if (!Array.isArray(state.events)) state.events = []; // state files from before system events
      // Pending writes from before a restart cannot be confirmed reliably.
      const t = now();
      for (const id of Object.keys(state.devices)) {
        const d = state.devices[id];
        if (d.pending) {
          finishPending(id, 'uncertain', t);
        }
      }
      return true;
    },
    serialize: () => JSON.stringify(state),
    takeDirty() {
      const was = dirty;
      dirty = false;
      return was;
    },
    persisted(ok) {
      persistOk = !!ok;
    },
    // Failed write-ahead: the actuations were not sent. Report them as not executed.
    abort(actuations) {
      const t = now();
      for (const a of actuations) {
        const d = dev(a.deviceId);
        if (d.pending && d.pending.commandId) record(d.pending.commandId, 'rejected', 'persistence', t);
        d.pending = null;
        d.last = null;
        if (d.hold && d.hold.pendingStart) d.hold = null;
        if (a.simulated) d.sim = null;
      }
      persistOk = false;
    },
    // askedAt: start of the FRITZ! query if known (write node's own read-back), else omitted.
    observe(ain, payload, askedAt) {
      const id = THERMOSTATS[String(ain ?? '').replace(/\s/g, '')];
      if (!id || !state) return { actuations: [] };
      const t = now();
      const o = parseDevice(payload, iso(t), askedAt);
      if (!o) return { actuations: [] };
      prev[id] = obs[id];
      obs[id] = o;
      if (full() && !corrupt) trackTransition(id, o);
      return automation(t);
    },
    tick() {
      const t = now();
      if (!state || corrupt) return { actuations: [], sync: null };
      const out = automation(t);
      out.sync = api.syncDue(t) ? api.startSync(t) : null;
      return out;
    },
    syncDue(t = now()) {
      if (syncInFlight && t - lastSync > 30000) syncInFlight = false; // response lost
      return cfg.enabled && !cfg.errors.length && !corrupt && !!state && !syncInFlight && t >= nextSync && t - lastSync >= SYNC_MIN_GAP;
    },
    startSync(t = now()) {
      syncInFlight = true;
      lastSync = t;
      return {
        url: cfg.url,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.token },
        body: JSON.stringify(payload(t)),
      };
    },
    payload,
    response(statusCode, body) {
      const t = now();
      syncInFlight = false;
      const code = Number(statusCode);
      const out = { actuations: [], syncSoon: false };
      if (code === 200) {
        errors = 0;
        nextSync = t + SYNC_EVERY;
        let r;
        try {
          r = typeof body === 'string' ? JSON.parse(body) : body;
        } catch {
          r = null;
        }
        if (!r || r.schemaVersion !== 1 || r.gatewayId !== 'loki' || !('command' in r)) {
          lastStatus = 'Antwort ungültig';
          return out;
        }
        lastStatus = '200';
        if (r.command) {
          const res = command(r.command, t);
          out.actuations = res.actuations;
          out.syncSoon = true;
        }
        return out;
      }
      errors = Math.min(5, errors + 1);
      // Transport and server errors usually heal, and an open receipt should reach the app soon
      // after a reconnect. A 4xx is only treated as a lasting contract or authentication error
      // once it persists: while Sleipnir recreates the backend, Traefik drops the sync router and
      // the request lands on the login-protected frontend router, whose forward-auth answers 401
      // for a few seconds (26.12. 15:09). Pausing 300 s on that single answer hid all heating
      // data and the controls for five minutes.
      const lasting = code >= 400 && code < 500 && code !== 429 && errors >= PERSISTENT_4XX;
      const delay = lasting ? 300 : Math.min(60, 15 * 2 ** (errors - 1));
      nextSync = t + delay * 1000;
      lastStatus = Number.isInteger(code) && code > 0 ? 'HTTP ' + code : 'Transportfehler';
      return out;
    },
    syncSoon() {
      nextSync = Math.min(nextSync, now() + SYNC_MIN_GAP);
    },
    halt() {
      if (!state) return;
      state.halted = true;
      dirty = true;
    },
    resume() {
      if (!state || corrupt) return;
      state.halted = false;
      persistOk = true;
      dirty = true;
    },
    status() {
      if (cfg.errors.length) return { fill: 'red', shape: 'ring', text: 'Konfiguration: ' + cfg.errors.join(', ') };
      if (corrupt) return { fill: 'red', shape: 'ring', text: 'Zustandsdatei ungültig · kein Versand' };
      if (!state) return { fill: 'grey', shape: 'ring', text: 'Lädt' };
      const seen = IDS.filter((id) => obs[id]).length;
      const mode = !full() ? 'P0' : writeEnabled() ? 'Schreiben ' + (cfg.actuator === 'simulated' ? 'simuliert' : 'FRITZ!') : state.halted ? 'NOTAUS' : 'nur Status';
      if (!cfg.enabled) return { fill: 'grey', shape: 'ring', text: `Aus · ${seen}/9 Thermostate` };
      return {
        fill: lastStatus === '200' ? (state.halted ? 'yellow' : 'green') : 'red',
        shape: 'dot',
        text: `${mode} · ${lastStatus || 'wartet'} · ${seen}/9 · Rev ${state.revision}`,
      };
    },
    state: () => state,
  };
  return api;
}

const exported = { createGateway, readConfig, parseDevice, berlin, berlinAt, THERMOSTATS, IDS, ENDPOINT, RULES };
if (typeof module !== 'undefined') module.exports = exported;
