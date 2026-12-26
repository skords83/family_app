import { p0, validMode, writing } from '../lib/heatingPolicy';
import { Router, json, RequestHandler, ErrorRequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import { parse } from 'cookie';
import { randomUUID, createHmac, timingSafeEqual } from 'node:crypto';
import { commandKey, heatingAction, heatingRules, heatingSync } from '@family/shared';
import { verifySiteSessionToken } from '../middleware/auth';
import { pinAttemptLimiter } from '../middleware/rateLimit';
import { verifyParentAuth } from '../lib/auth';
import { paired } from '../lib/donetickKiosk';
import { pool } from '../db/pool';
import { ControlError, enqueue, needsParent, synchronize, viewControl } from '../lib/heatingControl';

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
  if (e instanceof ControlError) {
    res.locals.reason = e.message;
    return res.status(e.status).json({ error: e.message });
  }
  res.locals.reason ??= [400, 413, 415].includes(e.status) ? 'body' : 'error';
  res.sendStatus([400, 413, 415].includes(e.status) ? e.status : 503);
};
// One line per order attempt. Records outcome, reason and the requested change; never
// the PIN, CSRF proof, idempotency key, cookies or any other request header.
export function auditCommand(entry: {
  status: number;
  reason: string | null;
  user: string | null;
  action: unknown;
}) {
  const a = entry.action as Record<string, unknown> | undefined;
  const action =
    a && typeof a === 'object'
      ? Object.fromEntries(
          ['type', 'deviceId', 'targetC', 'untilAt', 'expectedTargetC', 'expectedRevision', 'startDate', 'endDate']
            .filter((k) => a[k] !== undefined)
            .map((k) => [k, a[k]]),
        )
      : null;
  const line = JSON.stringify({
    at: new Date().toISOString(),
    outcome: entry.status === 202 ? 'accepted' : 'rejected',
    status: entry.status,
    reason: entry.reason ?? (entry.status === 429 ? 'rate_limit' : entry.status === 202 ? null : 'unknown'),
    user: entry.user,
    action,
  });
  if (entry.status === 202) console.info('[heating] command', line);
  else console.warn('[heating] command', line);
}
const audit: RequestHandler = (_req, res, next) => {
  res.on('finish', () =>
    auditCommand({
      status: res.statusCode,
      reason: res.locals.reason ?? null,
      user: res.locals.userId ?? null,
      action: res.locals.action,
    }),
  );
  next();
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
    if (!session) {
      res.locals.reason = 'session';
      return res.sendStatus(401);
    }
    try {
      const user = await pool.query('SELECT role FROM users WHERE id=$1', [session.userId]);
      if (!user.rows.length) {
        res.locals.reason = 'session';
        return res.sendStatus(401);
      }
      res.locals.session = cookie;
      res.locals.userId = session.userId;
      res.locals.member = ['parent', 'child'].includes(user.rows[0].role);
      // Vacation plans: a parent's own session or the paired kitchen display, plus the parent PIN.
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
        until = Date.now() + heatingRules.approvalMs;
      const approval =
        res.locals.member && configured() && writing()
          ? { key, until, proof: csrf(res.locals.session, key, until) }
          : null;
      res.json({ ...data, approval, canPlan: !!res.locals.interactive, rules: heatingRules });
    } catch (e) {
      next(e);
    }
  });
  router.post(
    '/heating/commands',
    audit,
    family,
    (req, res, next) => {
      const refuse = (status: number, reason: string) => {
        res.locals.reason = reason;
        return res.status(status).json({ error: reason });
      };
      // Every lock comes first: nothing is parsed, checked or stored while control is off.
      if (!writing() || !configured()) return refuse(403, 'disabled');
      if (!res.locals.member) return refuse(403, 'member');
      if (req.get('Origin') !== origin || req.get('Sec-Fetch-Site') === 'cross-site')
        return refuse(403, 'origin');
      if (!req.is('application/json')) return refuse(415, 'content_type');
      const key = req.get('Idempotency-Key') ?? '',
        until = Number(req.get('X-Approval-Until'));
      if (
        !commandKey.safeParse(key).success ||
        !Number.isSafeInteger(until) ||
        until <= Date.now() ||
        until > Date.now() + heatingRules.approvalMs ||
        !equal(req.get('X-Heating-CSRF') ?? '', csrf(res.locals.session, key, until))
      )
        return refuse(403, until <= Date.now() ? 'approval_expired' : 'approval');
      res.locals.key = key;
      res.locals.until = until;
      next();
    },
    json({ limit: 4096, inflate: false }),
    (req, res, next) => {
      const action = heatingAction.safeParse(req.body?.action);
      if (action.success) res.locals.action = action.data;
      const keys = req.body && typeof req.body === 'object' ? Object.keys(req.body).sort().join() : '';
      const plan = action.success && needsParent(action.data);
      // Device changes need no PIN (an outdated page may still send one; it is ignored).
      // Vacation plans need exactly the action and the parent PIN.
      if (!action.success || (plan ? keys !== 'action,pin' : keys !== 'action' && keys !== 'action,pin')) {
        res.locals.reason = !action.success ? 'invalid_action' : 'invalid_body';
        return res.sendStatus(400);
      }
      if (plan && !res.locals.interactive) {
        res.locals.reason = 'not_interactive';
        return res.sendStatus(403);
      }
      res.locals.plan = plan;
      next();
    },
    (req, res, next) => (res.locals.plan ? pinAttemptLimiter(req, res, next) : next()),
    async (req, res, next) => {
      try {
        let actor: string = res.locals.userId;
        if (res.locals.plan) {
          const pin = req.body.pin;
          if (typeof pin !== 'string' || !/^\d{4,12}$/.test(pin)) {
            res.locals.reason = 'invalid_body';
            return res.sendStatus(400);
          }
          const auth = await verifyParentAuth(pin);
          if (!auth.valid || !auth.userId || res.locals.until <= Date.now()) {
            res.locals.reason = auth.valid && auth.userId ? 'approval_expired' : 'parent';
            return res.status(403).json({ error: 'parent' });
          }
          actor = auth.userId;
        } else if (res.locals.until <= Date.now()) {
          res.locals.reason = 'approval_expired';
          return res.sendStatus(403);
        }
        const accepted = await enqueue(actor, res.locals.key, res.locals.action, res.locals.until);
        res.locals.reason = accepted?.status ?? null;
        res.status(202).json(accepted);
      } catch (e) {
        next(e);
      }
    },
  );
  router.use(errors);
  return router;
}
