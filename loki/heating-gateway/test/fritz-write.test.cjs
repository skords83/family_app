'use strict';
// The controlled FRITZ! write path (fritz-write.js) against a fake FRITZ!Box over real HTTP.
// Requirements: every failure ends in an outcome (never a rejection or an exception that could
// take Node-RED down), at most one write request per command, a hard time limit, no write
// after the deadline, and nothing secret in results.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const { createWriter, challengeResponse, parseDeviceInfo } = require('../fritz-write.js');
const { parseDevice } = require('../core.js');

const SID = '0123456789abcdef';
const AIN = '099950291273';
const md5 = (buf) => crypto.createHash('md5').update(buf).digest('hex');

// getdeviceinfos answer as a FRITZ!Box 7590 (FRITZ!OS 7.5x) gives it for a FRITZ!DECT 301.
const deviceXml = (tsoll, o = {}) =>
  `<?xml version="1.0"?><device identifier="${o.ident ?? '09995 0291273'}" id="16" functionbitmask="320" fwversion="05.35" manufacturer="AVM" productname="FRITZ!Smart Thermo 301"><present>${o.present ?? 1}</present><txbusy>0</txbusy><name>Büro</name><battery>40</battery><batterylow>0</batterylow><temperature><celsius>215</celsius><offset>0</offset></temperature><hkr><tist>43</tist><tsoll>${tsoll}</tsoll><absenk>35</absenk><komfort>42</komfort><lock>0</lock><devicelock>0</devicelock><errorcode>0</errorcode><windowopenactiv>${o.window ?? 0}</windowopenactiv><windowopenactiveendtime>0</windowopenactiveendtime><boostactive>0</boostactive><boostactiveendtime>0</boostactiveendtime><batterylow>0</batterylow><battery>40</battery><nextchange><endperiod>1798326000</endperiod><tchange>35</tchange></nextchange><summeractive>0</summeractive><holidayactive>0</holidayactive><adaptiveHeatingActive>1</adaptiveHeatingActive><adaptiveHeatingRunning>0</adaptiveHeatingRunning></hkr></device>`;

// Fake FRITZ!Box: login_sid.lua (MD5 challenge) and homeautoswitch.lua. `mode` selects the
// behaviour of the write request; `login` the behaviour of the login; `lag` how many read-backs
// still show the old set point; `read` the behaviour of getdeviceinfos.
async function fakeBox(t) {
  const box = { mode: 'ok', login: 'ok', read: 'ok', lag: 0, tsoll: 42, writes: [], reads: [], requests: [], logouts: 0 };
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    box.requests.push(u.pathname + u.search);
    if (u.pathname === '/login_sid.lua') {
      if (u.searchParams.get('logout')) {
        box.logouts++;
        return res.end('<SessionInfo><SID>0000000000000000</SID><Challenge>a1b2c3d4</Challenge><BlockTime>0</BlockTime></SessionInfo>');
      }
      if (box.login === 'hang') return;
      if (box.login === 'http500') {
        res.statusCode = 500;
        return res.end('x');
      }
      if (box.login === 'garbage') return res.end('<html>kein XML</html>');
      const block = box.login === 'blocked' ? 16 : 0;
      const resp = u.searchParams.get('response');
      const ok = resp === challengeResponse(md5, 'a1b2c3d4', 'geheim-ä') && u.searchParams.get('username') === 'heizung';
      const sid = resp && ok && box.login === 'ok' ? SID : '0000000000000000';
      return res.end(`<?xml version="1.0"?><SessionInfo><SID>${sid}</SID><Challenge>a1b2c3d4</Challenge><BlockTime>${block}</BlockTime></SessionInfo>`);
    }
    if (u.pathname === '/webservices/homeautoswitch.lua' && u.searchParams.get('switchcmd') === 'getdeviceinfos') {
      box.reads.push({ ...Object.fromEntries(u.searchParams), at: Date.now() });
      if (u.searchParams.get('sid') !== SID) {
        res.statusCode = 403;
        return res.end('Forbidden');
      }
      if (box.read === 'hang') return;
      if (box.read === 'garbage') return res.end('<html>x</html>');
      if (box.read === 'other') return res.end(deviceXml(box.tsoll, { ident: '09995 0287473' }));
      return res.end(deviceXml(box.lag-- > 0 ? box.before : box.tsoll));
    }
    if (u.pathname === '/webservices/homeautoswitch.lua') {
      box.writes.push({ ...Object.fromEntries(u.searchParams), at: Date.now() });
      box.before = box.tsoll;
      if (box.mode === 'ok') box.tsoll = Number(u.searchParams.get('param'));
      if (u.searchParams.get('sid') !== SID) {
        res.statusCode = 403;
        return res.end('Forbidden');
      }
      if (box.mode === 'hang') return;
      if (box.mode === 'reset') return req.socket.destroy();
      if (box.mode === 'http500') {
        res.statusCode = 500;
        return res.end('Internal Server Error');
      }
      if (box.mode === 'forbidden') {
        res.statusCode = 403;
        return res.end('Forbidden');
      }
      if (box.mode === 'loginpage') return res.end('<html><form action="/login.lua"></form></html>');
      if (box.mode === 'huge') return res.end('9'.repeat(200000));
      if (box.mode === 'slowdrip') {
        res.write('4');
        const iv = setInterval(() => res.write('3'), 200);
        req.on('close', () => clearInterval(iv));
        return;
      }
      return res.end(u.searchParams.get('param') + '\n');
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  box.url = 'http://127.0.0.1:' + server.address().port;
  return box;
}

function writer(box, extra = {}) {
  const env = {
    FAMILY_2B_FRITZ_URL: box.url,
    FAMILY_2B_FRITZ_USER: 'heizung',
    FAMILY_2B_FRITZ_PASSWORD: 'geheim-ä',
    ...extra.env,
  };
  return createWriter({
    env: (k) => env[k],
    http,
    https,
    md5,
    now: extra.now || Date.now,
    setTimeout,
    clearTimeout,
    loginTimeout: extra.loginTimeout ?? 1500,
    writeTimeout: extra.writeTimeout ?? 1500,
    readbackWaits: extra.readbackWaits ?? [0, 0, 0],
  });
}

const cmd = (o = {}) => ({ deviceId: 'thermostat_buero', ain: AIN, targetC: 21.5, notAfter: Date.now() + 15000, ...o });

// No result may ever carry the password or the session id, and nothing may escape as an
// unhandled rejection or uncaught exception (Node-RED would log it or, for exceptions, exit).
function noLeaks(t) {
  const seen = [];
  const onRej = (e) => seen.push(['unhandledRejection', e]);
  const onExc = (e) => seen.push(['uncaughtException', e]);
  process.on('unhandledRejection', onRej);
  process.on('uncaughtException', onExc);
  t.after(() => {
    process.off('unhandledRejection', onRej);
    process.off('uncaughtException', onExc);
    assert.deepEqual(seen, [], 'nothing escaped the writer');
  });
}
const clean = (r) => {
  const s = JSON.stringify(r);
  assert.ok(!s.includes('geheim') && !s.includes(SID), 'no secret in the result: ' + s);
  return r;
};

test('AVM challenge-response (example from the AVM login documentation)', () => {
  assert.equal(challengeResponse(md5, '1234567z', 'äbc'), '1234567z-9e224a41eeefa284df7bb0f26c2913e2');
  // Characters above U+00FF are replaced by "." before hashing.
  assert.equal(challengeResponse(md5, 'abc', 'x€y'), challengeResponse(md5, 'abc', 'x.y'));
});

test('success: fresh login, exactly one sethkrtsoll request with the right AIN and value', async (t) => {
  noLeaks(t);
  const box = await fakeBox(t);
  const r = clean(await writer(box).write(cmd()));
  assert.equal(r.outcome, 'sent');
  assert.equal(r.deviceId, 'thermostat_buero');
  assert.equal(r.targetC, 21.5);
  assert.equal(box.writes.length, 1);
  const { at, ...request } = box.writes[0];
  assert.deepEqual(request, { ain: AIN, switchcmd: 'sethkrtsoll', param: '43', sid: SID });
});

test('read-back: same session, started after the write, read-only, stops once the value matches', async (t) => {
  noLeaks(t);
  const box = await fakeBox(t);
  const r = clean(await writer(box).write(cmd()));
  assert.equal(r.outcome, 'sent');
  assert.equal(box.writes.length, 1, 'reading back never writes again');
  assert.equal(box.reads.length, 1, 'stops at the first matching reading');
  assert.equal(r.readbacks.length, 1);
  const { askedAt, payload } = r.readbacks[0];
  assert.ok(askedAt >= box.writes[0].at, 'the query starts after the write');
  assert.equal(box.reads[0].ain, AIN);
  // The gateway reads it exactly like a regular status message.
  const o = parseDevice(payload, new Date(askedAt + 5).toISOString(), askedAt);
  assert.deepEqual([o.reachable, o.targetC, o.nextC, o.nextAt, o.fault, o.protected, o.askedAt], [true, 21.5, 17.5, '2026-12-26T23:00:00.000Z', false, false, askedAt]);
  // The box shows the new value only on the third query: three readings, then no more.
  const slow = await fakeBox(t);
  slow.lag = 2;
  const late = clean(await writer(slow).write(cmd()));
  assert.deepEqual(late.readbacks.map((x) => x.payload.hkr.tsoll), ['42', '42', '43']);
  assert.ok(late.readbacks.every((x, i) => i === 0 || x.askedAt >= late.readbacks[i - 1].askedAt));
  slow.lag = 5;
  const never = clean(await writer(slow).write(cmd({ targetC: 22 })));
  assert.equal(never.readbacks.length, 3, 'at most three read-backs');
  assert.equal(slow.writes.length, 2);
});

test('read-back failures only mean fewer readings: foreign device, garbage, hang, unclear write', async (t) => {
  noLeaks(t);
  const box = await fakeBox(t);
  for (const read of ['other', 'garbage', 'hang']) {
    box.read = read;
    box.writes = [];
    const r = clean(await writer(box, { writeTimeout: 400 }).write(cmd()));
    assert.equal(r.outcome, 'sent', read);
    assert.deepEqual(r.readbacks, [], read);
    assert.equal(box.writes.length, 1, read);
  }
  box.read = 'ok';
  box.mode = 'http500';
  const unclear = clean(await writer(box).write(cmd({ targetC: 23 })));
  assert.equal(unclear.outcome, 'unknown');
  assert.equal(unclear.readbacks.length, 3, 'an unclear write is still read back');
  box.mode = 'forbidden';
  assert.deepEqual(clean(await writer(box).write(cmd())).readbacks, [], 'no read-back without a session');
  assert.equal(parseDeviceInfo(deviceXml(43, { present: 0 }).replace('<tsoll>43</tsoll>', '<tsoll></tsoll>'), AIN), null);
  assert.equal(parseDeviceInfo(deviceXml(43), '099950287473'), null);
  assert.equal(parseDeviceInfo('<devicelist>' + deviceXml(43) + '</devicelist>', AIN), null);
});

test('value encoding: 8 °C -> 16, 28 °C -> 56 (0.5 °C steps)', async (t) => {
  const box = await fakeBox(t);
  const w = writer(box);
  await w.write(cmd({ targetC: 8 }));
  await w.write(cmd({ targetC: 28 }));
  assert.deepEqual(
    box.writes.map((x) => x.param),
    ['16', '56'],
  );
});

test('login failures: nothing written, outcome not_sent, no retry', async (t) => {
  noLeaks(t);
  const box = await fakeBox(t);
  for (const login of ['wrongpw', 'blocked', 'http500', 'garbage', 'hang']) {
    box.login = login;
    const r = clean(await writer(box, { loginTimeout: 300 }).write(cmd()));
    assert.equal(r.outcome, 'not_sent', login);
    assert.ok(r.reason, login);
  }
  assert.equal(box.writes.length, 0, 'no write request without a valid session');
  // One challenge request plus at most one response request per attempt, never more.
  assert.ok(box.requests.filter((p) => p.startsWith('/login_sid.lua?username=')).length <= 5);
});

test('FRITZ!Box unreachable: not_sent, no exception', async (t) => {
  noLeaks(t);
  const box = await fakeBox(t);
  const r = clean(await writer(box, { env: { FAMILY_2B_FRITZ_URL: 'http://127.0.0.1:1' } }).write(cmd()));
  assert.equal(r.outcome, 'not_sent');
});

test('unclear write results: outcome unknown, exactly one write request, never repeated', async (t) => {
  noLeaks(t);
  const box = await fakeBox(t);
  for (const mode of ['http500', 'reset', 'hang', 'huge', 'slowdrip']) {
    box.writes = [];
    box.mode = mode;
    const started = Date.now();
    const r = clean(await writer(box, { writeTimeout: 600 }).write(cmd()));
    assert.equal(r.outcome, 'unknown', mode);
    assert.equal(box.writes.length, 1, mode + ': exactly one write request');
    assert.ok(Date.now() - started < 3000, mode + ': bounded by the time limit');
  }
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(box.writes.length, 1, 'nothing sent afterwards');
});

test('session rejected on the write (403, login page): not_sent, the write is not repeated', async (t) => {
  noLeaks(t);
  const box = await fakeBox(t);
  for (const mode of ['forbidden', 'loginpage']) {
    box.writes = [];
    box.mode = mode;
    const r = clean(await writer(box).write(cmd()));
    assert.equal(r.outcome, 'not_sent', mode);
    assert.equal(r.reason, 'session_rejected', mode);
    assert.equal(box.writes.length, 1, mode + ': no second attempt after a new login');
  }
});

test('deadline: no write request after notAfter, also when the login was slow', async (t) => {
  noLeaks(t);
  const box = await fakeBox(t);
  const expired = clean(await writer(box).write(cmd({ notAfter: Date.now() - 1 })));
  assert.equal(expired.outcome, 'not_sent');
  assert.equal(expired.reason, 'expired');
  assert.equal(box.requests.length, 0, 'not even a login');
  // Clock jumps past the deadline while logging in.
  let offset = 0;
  const w = writer(box, { now: () => Date.now() + offset });
  const p = w.write(cmd({ notAfter: Date.now() + 5000 }));
  offset = 10000;
  const late = clean(await p);
  assert.equal(late.outcome, 'not_sent');
  assert.equal(late.reason, 'expired');
  assert.equal(box.writes.length, 0);
});

test('one write at a time: a second command while busy is refused, not queued', async (t) => {
  noLeaks(t);
  const box = await fakeBox(t);
  box.mode = 'hang';
  const w = writer(box, { writeTimeout: 500 });
  const first = w.write(cmd());
  const second = clean(await w.write(cmd({ targetC: 22 })));
  assert.equal(second.outcome, 'not_sent');
  assert.equal(second.reason, 'busy');
  assert.equal((await first).outcome, 'unknown');
  assert.equal(box.writes.length, 1);
  box.mode = 'ok';
  assert.equal((await w.write(cmd({ targetC: 22 }))).outcome, 'sent', 'free again afterwards');
});

test('invalid commands and configuration: refused without any request', async (t) => {
  noLeaks(t);
  const box = await fakeBox(t);
  for (const bad of [
    cmd({ targetC: 7.5 }),
    cmd({ targetC: 28.5 }),
    cmd({ targetC: 21.3 }),
    cmd({ targetC: '21' }),
    cmd({ ain: '0999502912' }),
    cmd({ ain: '099950291273&switchcmd=setswitchon' }),
    cmd({ notAfter: undefined }),
    cmd({ deviceId: undefined }),
    null,
    'x',
  ]) {
    const r = clean(await writer(box).write(bad));
    assert.equal(r.outcome, 'not_sent', JSON.stringify(bad));
    assert.equal(r.reason, 'invalid');
  }
  for (const env of [
    { FAMILY_2B_FRITZ_URL: '' },
    { FAMILY_2B_FRITZ_URL: 'ftp://10.99.1.1' },
    { FAMILY_2B_FRITZ_URL: 'http://10.99.1.1/pfad' },
    { FAMILY_2B_FRITZ_USER: '' },
    { FAMILY_2B_FRITZ_PASSWORD: '' },
  ]) {
    const r = clean(await writer(box, { env }).write(cmd()));
    assert.equal(r.outcome, 'not_sent', JSON.stringify(env));
    assert.equal(r.reason, 'config');
  }
  assert.equal(box.requests.length, 0);
});

test('broken HTTP library (throws synchronously or in callbacks): never rejects or throws', async (t) => {
  noLeaks(t);
  const box = await fakeBox(t);
  const env = { FAMILY_2B_FRITZ_URL: box.url, FAMILY_2B_FRITZ_USER: 'heizung', FAMILY_2B_FRITZ_PASSWORD: 'geheim-ä' };
  const make = (lib, extra = {}) =>
    createWriter({ env: (k) => env[k], http: lib, https: lib, md5, now: Date.now, setTimeout, clearTimeout, loginTimeout: 300, writeTimeout: 300, ...extra });
  const throwing = { request: () => { throw new Error('boom'); } };
  assert.equal((await make(throwing).write(cmd())).outcome, 'not_sent');
  const badMd5 = make(http, { md5: () => { throw new Error('md5'); } });
  assert.equal((await badMd5.write(cmd())).outcome, 'not_sent');
  // Response object whose methods throw inside the response callback.
  const evil = {
    request: (opts, cb) => {
      const req = http.request(opts, (res) => {
        res.setEncoding = () => { throw new Error('evil'); };
        cb(res);
      });
      return req;
    },
  };
  assert.equal((await make(evil).write(cmd())).outcome, 'not_sent');
  assert.equal(box.writes.length, 0);
});
