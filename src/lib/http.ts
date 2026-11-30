import type { MiddlewareHandler } from 'hono';
import type { Env } from '../env';

/**
 * The scheme the visitor actually used. Behind Cloudflare's edge (production,
 * or a cloudflared tunnel to a dev server) it's in CF-Visitor, which
 * Cloudflare sets itself and visitors can't spoof.
 */
export function requestScheme(req: Request): string {
  let scheme = new URL(req.url).protocol.replace(':', '');
  try {
    const v = req.headers.get('cf-visitor');
    if (v) scheme = (JSON.parse(v) as { scheme?: string }).scheme ?? scheme;
  } catch {
    /* ignore malformed header */
  }
  return scheme;
}

/** e.g. https://goldentwist.example (used to build Stripe's return links). */
export function publicOrigin(req: Request): string {
  const url = new URL(req.url);
  return `${requestScheme(req)}://${url.host}`;
}

export function clientIp(req: Request): string {
  return req.headers.get('cf-connecting-ip') ?? req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
}

export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** www.goldentwist.example → goldentwist.example (one address for search engines and cookies). */
export const canonicalHost: MiddlewareHandler = async (c, next) => {
  // Use the Host header (the address the browser actually used): the local dev
  // server rewrites the request URL to the configured route, which can be www.
  const url = new URL(c.req.url);
  const host = (c.req.header('host') ?? url.host).toLowerCase();
  if (host.startsWith('www.')) {
    return c.redirect(`https://${host.slice(4)}${url.pathname}${url.search}`, 301);
  }
  await next();
};

/** Redirect plain HTTP to HTTPS (except on localhost during development). */
export const requireHttps: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  const url = new URL(c.req.url);
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname.endsWith('.local');
  const scheme = requestScheme(c.req.raw);
  if (scheme === 'http' && !local) {
    url.protocol = 'https:';
    return c.redirect(url.toString(), 301);
  }
  await next();
};

/** Security headers for responses produced by the Worker. Static files get theirs from public/_headers. */
export const securityHeaders: MiddlewareHandler = async (c, next) => {
  await next();
  const h = c.res.headers;
  h.set('X-Content-Type-Options', 'nosniff');
  h.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  h.set('Strict-Transport-Security', 'max-age=31536000');
  if (!h.has('X-Frame-Options')) h.set('X-Frame-Options', 'DENY');
};

export const noStore: MiddlewareHandler = async (c, next) => {
  await next();
  c.res.headers.set('Cache-Control', 'no-store');
};
