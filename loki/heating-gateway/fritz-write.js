'use strict';
// Controlled FRITZ! write path of the heating gateway. Replaces the setTempTarget action of
// node-red-contrib-fritzapi, which (verified on Loki, 2026-12-24) has no time limit, shares one
// call queue with every other FRITZ! node (a hanging write stalls all FRITZ! flows and can run
// minutes late), repeats the write after a new login, and leaves failures as unhandled
// rejections.
//
// One write = its own fresh login + exactly one sethkrtsoll request. Never repeated, never
// queued, never sent after the command's deadline. write() always resolves, never rejects, and
// no callback can throw (an uncaught exception would end the Node-RED process).
//
// Outcomes (informational; the gateway's read-back decides confirmed/uncertain as before):
//   sent      the FRITZ!Box answered 200 to the write request
//   not_sent  the write request was not sent, or the FRITZ!Box rejected the session (403)
//   unknown   the write request may have reached the box (timeout, reset, HTTP error)
//
// Embedded into a Node-RED function node by flow.cjs (no require(): http, https and md5 are
// passed in). Results never contain the password or the session id.
const LOGIN_TIMEOUT = 5000;
const WRITE_TIMEOUT = 8000;
const MAX_BODY = 65536;
const NO_SID = '0000000000000000';

// AVM login: <challenge>-md5(UTF-16LE("<challenge>-<password>")), characters above U+00FF as ".".
function challengeResponse(md5, challenge, password) {
  const text = (challenge + '-' + password).replace(/[^\u0000-\u00ff]/g, '.');
  return challenge + '-' + md5(Buffer.from(text, 'utf16le'));
}

function readConfig(get) {
  const s = (k) => String(get(k) ?? '').trim();
  const m = /^(https?):\/\/([A-Za-z0-9.-]+|\[[0-9A-Fa-f:]+\])(?::(\d{1,5}))?\/?$/.exec(s('FAMILY_2B_FRITZ_URL'));
  const user = s('FAMILY_2B_FRITZ_USER');
  const password = String(get('FAMILY_2B_FRITZ_PASSWORD') ?? '');
  if (!m || !user || !password) return null;
  return { https: m[1] === 'https', host: m[2].replace(/^\[|\]$/g, ''), port: m[3] ? Number(m[3]) : undefined, user, password };
}

function validCommand(c) {
  return (
    !!c &&
    typeof c === 'object' &&
    typeof c.deviceId === 'string' &&
    /^[a-z_]{1,40}$/.test(c.deviceId) &&
    typeof c.ain === 'string' &&
    /^\d{12}$/.test(c.ain) &&
    typeof c.targetC === 'number' &&
    Number.isFinite(c.targetC) &&
    c.targetC >= 8 &&
    c.targetC <= 28 &&
    Math.round(c.targetC * 2) === c.targetC * 2 &&
    typeof c.notAfter === 'number' &&
    Number.isFinite(c.notAfter)
  );
}

function createWriter({ env, http, https, md5, now, setTimeout, clearTimeout, loginTimeout = LOGIN_TIMEOUT, writeTimeout = WRITE_TIMEOUT }) {
  let busy = false;

  // One GET request. Resolves { status, body } or { error }; never rejects, never throws.
  function get(cfg, path, timeoutMs) {
    return new Promise((resolve) => {
      let done = false;
      let timer = null;
      let req = null;
      const finish = (r) => {
        if (done) return;
        done = true;
        try {
          if (timer) clearTimeout(timer);
          if (r.error && req) req.destroy();
        } catch (e) {}
        resolve(r);
      };
      try {
        timer = setTimeout(() => finish({ error: 'timeout' }), timeoutMs);
        const opts = { method: 'GET', host: cfg.host, port: cfg.port, path, agent: false, headers: { Accept: 'text/plain, text/xml' } };
        req = (cfg.https ? https : http).request(opts, (res) => {
          try {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (chunk) => {
              try {
                body += chunk;
                if (body.length > MAX_BODY) finish({ error: 'body_too_large' });
              } catch (e) {
                finish({ error: 'internal' });
              }
            });
            res.on('end', () => finish({ status: res.statusCode, body }));
            res.on('error', () => finish({ error: 'response' }));
            res.on('aborted', () => finish({ error: 'aborted' }));
          } catch (e) {
            finish({ error: 'internal' });
          }
        });
        req.on('error', (e) => finish({ error: e && typeof e.code === 'string' ? e.code : 'request' }));
        req.end();
      } catch (e) {
        finish({ error: 'internal' });
      }
    });
  }

  const tag = (xml, name) => {
    const m = new RegExp('<' + name + '>([^<]*)</' + name + '>').exec(typeof xml === 'string' ? xml : '');
    return m ? m[1] : null;
  };

  async function login(cfg) {
    const a = await get(cfg, '/login_sid.lua', loginTimeout);
    if (a.error || a.status !== 200) return { reason: 'login_unreachable' };
    const challenge = tag(a.body, 'Challenge');
    if (!challenge || !/^[0-9A-Za-z]{4,64}$/.test(challenge)) return { reason: 'login_invalid' };
    if (Number(tag(a.body, 'BlockTime') || 0) > 0) return { reason: 'login_blocked' };
    const response = challengeResponse(md5, challenge, cfg.password);
    const b = await get(cfg, '/login_sid.lua?username=' + encodeURIComponent(cfg.user) + '&response=' + response, loginTimeout);
    if (b.error || b.status !== 200) return { reason: 'login_unreachable' };
    const sid = tag(b.body, 'SID');
    if (!sid || !/^[0-9a-f]{16}$/.test(sid) || sid === NO_SID) return { reason: 'login_failed' };
    return { sid };
  }

  async function run(c, cfg, result, state) {
    const session = await login(cfg);
    if (!session.sid) return { ...result, outcome: 'not_sent', reason: session.reason };
    try {
      if (now() >= c.notAfter) return { ...result, outcome: 'not_sent', reason: 'expired' };
      const param = Math.round((c.targetC - 8) * 2) + 16;
      state.sent = true;
      const w = await get(cfg, '/webservices/homeautoswitch.lua?ain=' + c.ain + '&switchcmd=sethkrtsoll&param=' + param + '&sid=' + session.sid, writeTimeout);
      if (w.error) return { ...result, outcome: 'unknown', reason: w.error };
      if (w.status === 403 || /action=".?login\.lua"/.test(w.body)) return { ...result, outcome: 'not_sent', reason: 'session_rejected' };
      if (w.status !== 200) return { ...result, outcome: 'unknown', reason: 'http_' + w.status };
      return { ...result, outcome: 'sent', reason: null };
    } finally {
      // Best effort, result does not depend on it; get() never rejects.
      get(cfg, '/login_sid.lua?logout=1&sid=' + session.sid, loginTimeout);
    }
  }

  async function write(c) {
    const started = now();
    const result = { deviceId: c && typeof c.deviceId === 'string' ? c.deviceId : null, targetC: c && typeof c.targetC === 'number' ? c.targetC : null };
    const state = { sent: false };
    let out;
    try {
      if (!validCommand(c)) return { ...result, outcome: 'not_sent', reason: 'invalid', ms: 0 };
      const cfg = readConfig(env);
      if (!cfg) return { ...result, outcome: 'not_sent', reason: 'config', ms: 0 };
      if (now() >= c.notAfter) return { ...result, outcome: 'not_sent', reason: 'expired', ms: 0 };
      if (busy) return { ...result, outcome: 'not_sent', reason: 'busy', ms: 0 };
      busy = true;
      try {
        out = await run(c, cfg, result, state);
      } finally {
        busy = false;
      }
    } catch (e) {
      out = { ...result, outcome: state.sent ? 'unknown' : 'not_sent', reason: 'internal' };
    }
    let ms = 0;
    try {
      ms = now() - started;
    } catch (e) {}
    return { ...out, ms };
  }

  return { write: (c) => write(c).catch(() => ({ deviceId: null, targetC: null, outcome: 'unknown', reason: 'internal', ms: 0 })) };
}

module.exports = { createWriter, challengeResponse, readConfig, LOGIN_TIMEOUT, WRITE_TIMEOUT };
