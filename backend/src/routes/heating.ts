import { timingSafeEqual } from 'node:crypto';
import { parse } from 'cookie';
import { Router, json, RequestHandler, ErrorRequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import { verifySiteSessionToken } from '../middleware/auth';
import { readHeating, saveHeating, validBatch } from '../lib/heating';

const source = () => process.env.HEATING_SOURCE ?? 'homeassistant';
export const allowHA: RequestHandler = (_req, res, next) => {
  if (source() !== 'homeassistant') return res.sendStatus(404);
  next();
};
const technical: RequestHandler = (req, res, next) => {
  const token = process.env.FAMILY_TELEMETRY_TOKEN;
  if (source() !== 'loki' || !token || !/^[-_a-zA-Z0-9]{43}$/.test(token)) return res.sendStatus(503);
  const candidate = /^Bearer ([-_a-zA-Z0-9]{43})$/.exec(req.get('Authorization') ?? '');
  if (!candidate || !timingSafeEqual(Buffer.from(token), Buffer.from(candidate[1])))
    return res.sendStatus(401);
  next();
};
export function heatingRouter() {
  const router = Router({ strict: true, caseSensitive: true });
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  });
  router.get('/', async (req, res) => {
    if (!verifySiteSessionToken(parse(req.headers.cookie ?? '').family_session ?? ''))
      return res.sendStatus(401);
    if (source() === 'homeassistant') return res.json({ source: 'homeassistant' });
    if (source() !== 'loki') return res.sendStatus(503);
    try {
      res.json(await readHeating());
    } catch {
      res.sendStatus(503);
    }
  });
  // One authenticated gateway for this installation, irrespective of client IP.
  router.post(
    '/',
    technical,
    rateLimit({
      windowMs: 60000,
      limit: 10,
      keyGenerator: () => 'loki',
      standardHeaders: true,
      legacyHeaders: false,
    }),
    json({ limit: '32kb', inflate: false }),
    async (req, res) => {
      if (!req.is('application/json')) return res.sendStatus(415);
      if (req.body?.gatewayId && req.body.gatewayId !== 'loki') return res.sendStatus(403);
      if (!validBatch(req.body)) return res.sendStatus(422);
      try {
        await saveHeating(req.body);
        res.status(204).end();
      } catch {
        res.sendStatus(503);
      }
    },
  );
  const parseFailure: ErrorRequestHandler = (error, _req, res, _next) => {
    res.sendStatus([400, 413, 415].includes(error.status) ? error.status : 500);
  };
  router.use(parseFailure);
  return router;
}
