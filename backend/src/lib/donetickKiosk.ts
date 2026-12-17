import { randomBytes } from 'node:crypto';
import { parse } from 'cookie';
import { Request, Response } from 'express';
import { verifySiteSessionToken } from '../middleware/auth';

const cookie = '__Host-family-kiosk';
const random = () => randomBytes(32).toString('hex');
// One trusted wall display and one reader. A process restart revokes the pairing.
let kiosk: { key: string; site: string } | undefined;
let grant: { id: string; child: string; expires: number } | undefined;
function site(req: Request) {
  const token = parse(req.headers.cookie ?? '').family_session;
  return token && verifySiteSessionToken(token) ? token : undefined;
}
export function paired(req: Request) {
  return !!kiosk && kiosk.key === parse(req.headers.cookie ?? '')[cookie] && kiosk.site === site(req);
}
export function pair(req: Request, res: Response) {
  const token = site(req);
  if (!token) return false;
  grant = undefined;
  kiosk = { key: random(), site: token };
  res.cookie(cookie, kiosk.key, { httpOnly: true, secure: true, sameSite: 'strict', path: '/' });
  return true;
}
export function revokeKiosk(req: Request) {
  if (paired(req)) {
    grant = undefined;
    kiosk = undefined;
  }
}
let sequence = 0;
export function beginScan() {
  const reader = ++sequence,
    target = kiosk;
  grant = undefined;
  return (child: string) => {
    if (!target || target !== kiosk || reader !== sequence) return;
    grant = { id: random(), child, expires: Date.now() + 30000 };
  };
}
export function currentGrant(req: Request) {
  if (!grant || grant.expires <= Date.now() || !paired(req)) return;
  return grant;
}
export function release(req: Request) {
  if (currentGrant(req)?.id === req.body?.grant && paired(req)) grant = undefined;
}
