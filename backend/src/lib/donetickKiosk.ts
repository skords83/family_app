import { createHash, randomBytes } from 'node:crypto';
import { parse } from 'cookie';
import { Request, Response } from 'express';
import { pool } from '../db/pool';
import { getSiteSessionMaxAgeMs, verifySiteSessionToken } from '../middleware/auth';

const cookie = '__Host-family-kiosk';
const random = () => randomBytes(32).toString('hex');
// One trusted browser, bound to its current signed site session. Only hashes
// survive restarts. A scan is never persisted, including during re-pairing.
type Kiosk = { device_hash: string; session_hash: string };
let kiosk: Kiosk | undefined;
let grant: { id: string; child: string; expires: number } | undefined;
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
function site(req: Request) {
  const token = parse(req.headers.cookie ?? '').family_session;
  return token && verifySiteSessionToken(token) ? digest(token) : undefined;
}
export async function restoreKiosk() {
  grant = undefined;
  kiosk = undefined;
  await pool.query(`CREATE TABLE IF NOT EXISTS donetick_kiosk (
 singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
 device_hash text NOT NULL, session_hash text NOT NULL)`);
  kiosk = (await pool.query<Kiosk>('SELECT device_hash, session_hash FROM donetick_kiosk WHERE singleton'))
    .rows[0];
}
export const kioskRegistered = () => !!kiosk;
export function paired(req: Request) {
  const key = parse(req.headers.cookie ?? '')[cookie];
  return !!kiosk && !!key && kiosk.device_hash === digest(key) && kiosk.session_hash === site(req);
}
export async function pair(req: Request, res: Response) {
  const session_hash = site(req);
  if (!session_hash) return false;
  const key = random();
  const device_hash = digest(key);
  await pool.query(
    `INSERT INTO donetick_kiosk(device_hash,session_hash) VALUES ($1,$2)
 ON CONFLICT(singleton) DO UPDATE SET device_hash=EXCLUDED.device_hash,session_hash=EXCLUDED.session_hash`,
    [device_hash, session_hash],
  );
  grant = undefined;
  kiosk = { device_hash, session_hash };
  res.cookie(cookie, key, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: '/',
    maxAge: getSiteSessionMaxAgeMs(),
  });
  return true;
}
export async function revokeKiosk(req: Request, res: Response) {
  res.clearCookie(cookie, { httpOnly: true, secure: true, sameSite: 'strict', path: '/' });
  if (!kiosk || !paired(req)) return;
  const previous = kiosk;
  grant = undefined;
  kiosk = undefined;
  await pool.query('DELETE FROM donetick_kiosk WHERE device_hash=$1', [previous.device_hash]);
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
