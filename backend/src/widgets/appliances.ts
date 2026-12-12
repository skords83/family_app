import { Router, Request, Response } from 'express';
import { timingSafeEqual } from 'crypto';
import { emitSSE } from '../sse';

export const appliancesRouter = Router();

// POST /api/widgets/appliances/notify
// Called by Home Assistant automation when washer/dryer finishes (power < 5W for 5 min).
// Body: { appliance: "washer" | "dryer", secret: string }
// Ohne gesetztes APPLIANCE_WEBHOOK_SECRET ist der Endpunkt geschlossen (503),
// statt wie früher für jeden offen zu sein.
function isValidSecret(provided: unknown, expected: string): boolean {
  if (typeof provided !== 'string') return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

appliancesRouter.post('/notify', (req: Request, res: Response) => {
  const secret = process.env.APPLIANCE_WEBHOOK_SECRET;
  if (!secret) {
    return res.status(503).json({ error: 'APPLIANCE_WEBHOOK_SECRET nicht konfiguriert' });
  }
  if (!isValidSecret(req.body?.secret, secret)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const appliance = req.body?.appliance as string | undefined;
  if (appliance !== 'washer' && appliance !== 'dryer') {
    return res.status(400).json({ error: 'appliance must be "washer" or "dryer"' });
  }

  emitSSE({ type: 'appliance_done', data: { appliance } });
  return res.json({ ok: true });
});
