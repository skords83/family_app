import { p0, validMode, writing } from '../lib/heatingPolicy';
import { Router, json, RequestHandler, ErrorRequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import { parse } from 'cookie';
import { randomUUID, createHmac, timingSafeEqual } from 'node:crypto';
import { commandKey, heatingAction, heatingSync } from '@family/shared';
import { verifySiteSessionToken } from '../middleware/auth';
import { pinAttemptLimiter } from '../middleware/rateLimit';
import { verifyParentAuth } from '../lib/auth';
import { paired } from '../lib/donetickKiosk';
import { pool } from '../db/pool';
import { ControlError, enqueue, synchronize, viewControl } from '../lib/heatingControl';

const origin = 'https://family.skords.de';
const enabled = () => process.env.HEATING_SOURCE === 'loki' && process.env.HEATING_CONTROL_ENABLED === 'true';
function equal(a: string, b: string) {
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
function configured() {
  const token = process.env.FAMILY_HEATING_CONTROL_TOKEN;
  const telemetry = process.env.FAMILY_TELEMETRY_TOKEN;
  if (!validMode() || !telemetry || !/^[-_a-zA-Z0-9]{43}$/.test(telemetry)) return null;
  return token && /^[-_a-zA-Z0-9]{43}$/.test(token) && !equal(token, process.env.FAMILY_TELEMETRY_TOKEN ?? '')
    ? token
    : null;
}
function csrf(session: string, key: string, until: number) {
  return createHmac('sha256', process.env.JWT_SECRET!)
    .update(JSON.stringify(['heating', session, key, until]))
    .digest('base64url');
}
const errors: ErrorRequestHandler = (e, _req, res, _next) => {
  if (e instanceof ControlError) return res.status(e.status).json({ error: e.message });
  res.sendStatus([400, 413, 415].includes(e.status) ? e.status : 503);
};
const noStore: RequestHandler = (_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
};
const technical: RequestHandler = (req, res, next) => {
  const token = configured();
  if (!enabled() || !token) return res.sendStatus(503);
  if (!equal(req.get('Authorization') ?? '', 'Bearer ' + token)) return res.sendStatus(401);
  if (!req.is('application/json')) return res.sendStatus(415);
  next();
};
export function controlRouter() {
  const router = Router({ strict: true, caseSensitive: true });
  router.use(['/heating', '/smarthome/v2/heating'], noStore);
  router.post(
    '/smarthome/v2/heating/sync',
    technical,
    rateLimit({
      windowMs: 60000,
      limit: 10,
      keyGenerator: () => 'local:loki',
      standardHeaders: true,
      legacyHeaders: false,
    }),
    (req, res, next) => {
      if (req.originalUrl.includes('?')) return res.sendStatus(400);
      return json({ limit: p0() ? 16384 : 524288, inflate: false })(req, res, next);
    },
    async (req, res, next) => {
      try {
        if (req.body?.gatewayId && req.body.gatewayId !== 'loki') return res.sendStatus(403);
        // Reject cardinality violations before allocating per-element schema issues.
        if (
          !Array.isArray(req.body?.devices) ||
          req.body.devices.length !== 9 ||
          !Array.isArray(req.body.results) ||
          req.body.results.length > (p0() ? 0 : 2048)
        )
          return res.sendStatus(400);
        const parsed = heatingSync.safeParse(req.body);
        if (!parsed.success) return res.sendStatus(400);
        const command = await synchronize(parsed.data);
        res.json({ schemaVersion: 1, gatewayId: 'loki', command });
      } catch (e) {
        next(e);
      }
    },
  );
  const family: RequestHandler = async (req, res, next) => {
    if (!enabled()) return res.sendStatus(req.method === 'GET' ? 204 : 404);
    const cookie = parse(req.headers.cookie ?? '').family_session ?? '';
    const session = verifySiteSessionToken(cookie);
    if (!session) return res.sendStatus(401);
    try {
      const user = await pool.query('SELECT role FROM users WHERE id=$1', [session.userId]);
      if (!user.rows.length) return res.sendStatus(401);
      res.locals.session = cookie;
      res.locals.interactive = user.rows[0].role === 'parent' || paired(req);
      next();
    } catch (e) {
      next(e);
    }
  };
  router.get('/heating/control', family, async (_req, res, next) => {
    try {
      const data = await viewControl();
      if (!configured()) data.blocked = 'disabled';
      const key = randomUUID(),
        until = Date.now() + 120000;
      const approval =
        res.locals.interactive && configured() && writing()
          ? { key, until, proof: csrf(res.locals.session, key, until) }
          : null;
      res.json({ ...data, approval });
    } catch (e) {
      next(e);
    }
  });
  router.post(
    '/heating/commands',
    family,
    (req, res, next) => {
      if (!res.locals.interactive || !writing() || !configured()) return res.sendStatus(403);
      if (req.get('Origin') !== origin || req.get('Sec-Fetch-Site') === 'cross-site')
        return res.sendStatus(403);
      if (!req.is('application/json')) return res.sendStatus(415);
      const key = req.get('Idempotency-Key') ?? '',
        until = Number(req.get('X-Approval-Until'));
      if (
        !commandKey.safeParse(key).success ||
        !Number.isSafeInteger(until) ||
        until <= Date.now() ||
        until > Date.now() + 120000 ||
        !equal(req.get('X-Heating-CSRF') ?? '', csrf(res.locals.session, key, until))
      )
        return res.sendStatus(403);
      res.locals.key = key;
      res.locals.until = until;
      next();
    },
    json({ limit: 4096, inflate: false }),
    pinAttemptLimiter,
    async (req, res, next) => {
      try {
        const action = heatingAction.safeParse(req.body?.action);
        const pin = req.body?.pin;
        if (
          !action.success ||
          Object.keys(req.body).length !== 2 ||
          typeof pin !== 'string' ||
          !/^\d{4,12}$/.test(pin)
        )
          return res.sendStatus(400);
        const auth = await verifyParentAuth(pin);
        if (!auth.valid || !auth.userId || res.locals.until <= Date.now())
          return res.status(403).json({ error: 'parent' });
        res.status(202).json(await enqueue(auth.userId, res.locals.key, action.data, res.locals.until));
      } catch (e) {
        next(e);
      }
    },
  );
  router.use(errors);
  return router;
}
