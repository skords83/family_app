import { isIP } from 'node:net';
import type { Express, RequestHandler } from 'express';

// No hop counts, CIDR ranges or DNS. Accept the immediate Traefik peer only.
export function proxyPolicy(address = process.env.TRUSTED_PROXY_IP ?? '') {
  if (address && (!isIP(address) || address.includes('%'))) throw Error('Invalid TRUSTED_PROXY_IP');
  const canonical = (x: string) => {
    if (isIP(x) === 4) return new URL('http://[::ffff:' + x + ']').hostname;
    if (isIP(x) === 6 && !x.includes('%')) return new URL('http://[' + x + ']').hostname;
    return '';
  };
  const expected = canonical(address);
  return (ip: string, hop: number) => hop === 0 && !!expected && canonical(ip) === expected;
}
export function configureHttp(app: Express, address?: string, strict = false) {
  const trust = proxyPolicy(address);
  app.set('trust proxy', trust);
  app.set('query parser', 'simple');
  app.disable('x-powered-by');
  const guard: RequestHandler = (req, res, next) => {
    const peer = trust(req.socket.remoteAddress ?? '', 0);
    if (strict && !peer) {
      const local = ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '');
      if (!local || req.method !== 'GET' || req.path !== '/api/health') return res.sendStatus(403);
    }
    // ForwardAuth is an internal Traefik endpoint. Never take its URI from a direct client.
    if (req.path.toLowerCase().replace(/\/+$/, '') === '/api/auth/verify' && !peer)
      return res.sendStatus(403);
    if (!peer) {
      for (const key of Object.keys(req.headers))
        if (key === 'forwarded' || key.startsWith('x-forwarded-')) delete req.headers[key];
    }
    next();
  };
  app.use(guard);
}

export function browserOrigin(env = process.env) {
  const origin = env.CORS_ORIGIN;
  if (env.NODE_ENV !== 'production') return origin || '*';
  if (!origin || new URL(origin).origin !== origin || !origin.startsWith('https://'))
    throw Error('CORS_ORIGIN requires a single HTTPS origin');
  return origin;
}
