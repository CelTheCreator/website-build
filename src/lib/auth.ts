/**
 * Admin login: password check, rate limiting, and session cookies.
 *
 * - The password hash lives in D1 (settings.admin_password_hash) once the owner
 *   changes it; until then the ADMIN_PASSWORD_HASH secret is used.
 * - Sessions are random tokens; only their SHA-256 is stored, so a database
 *   copy can't be used to log in.
 * - Cookie: __Host- prefix, HttpOnly, Secure, SameSite=Strict.
 */
import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { Env } from '../env';
import { clientIp, sha256Hex } from './http';
import { verifyPassword } from './password';
import { getSettings } from './settings';

/** Sent as __Host-pm_admin (Hono adds the __Host- prefix). */
export const SESSION_COOKIE = 'pm_admin';
export const SESSION_DAYS = 30;
export const MAX_FAILS_PER_IP = 5;
export const MAX_FAILS_GLOBAL = 50;
export const FAIL_WINDOW_MS = 15 * 60_000;

type C = Context<{ Bindings: Env }>;

export async function currentPasswordHash(env: Env): Promise<string> {
  const s = await getSettings(env.DB);
  return s.admin_password_hash || env.ADMIN_PASSWORD_HASH || '';
}

export async function isRateLimited(db: D1Database, ip: string, now = Date.now()): Promise<boolean> {
  const since = now - FAIL_WINDOW_MS;
  const row = await db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM login_attempts WHERE ip = ? AND attempted_at > ?) AS mine,
              (SELECT COUNT(*) FROM login_attempts WHERE attempted_at > ?) AS everyone`,
    )
    .bind(ip, since, since)
    .first<{ mine: number; everyone: number }>();
  return (row?.mine ?? 0) >= MAX_FAILS_PER_IP || (row?.everyone ?? 0) >= MAX_FAILS_GLOBAL;
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function createSession(c: C, now = Date.now()): Promise<void> {
  const token = randomToken();
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM admin_sessions WHERE expires_at < ?').bind(now),
    c.env.DB.prepare('INSERT INTO admin_sessions (token_hash, created_at, expires_at) VALUES (?, ?, ?)').bind(
      await sha256Hex(token),
      now,
      now + SESSION_DAYS * 86_400_000,
    ),
  ]);
  setCookie(c, SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    secure: true,
    sameSite: 'Strict',
    maxAge: SESSION_DAYS * 86_400,
    prefix: 'host',
  });
}

export async function hasValidSession(c: C, now = Date.now()): Promise<boolean> {
  const token = getCookie(c, SESSION_COOKIE, 'host');
  if (!token || token.length > 100) return false;
  const row = await c.env.DB.prepare('SELECT expires_at FROM admin_sessions WHERE token_hash = ?')
    .bind(await sha256Hex(token))
    .first<{ expires_at: number }>();
  return !!row && row.expires_at > now;
}

export async function destroySession(c: C): Promise<void> {
  const token = getCookie(c, SESSION_COOKIE, 'host');
  if (token) await c.env.DB.prepare('DELETE FROM admin_sessions WHERE token_hash = ?').bind(await sha256Hex(token)).run();
  deleteCookie(c, SESSION_COOKIE, { path: '/', secure: true, prefix: 'host' });
}

/** Signs out every device (used after a password change, except the current one). */
export async function destroyOtherSessions(c: C): Promise<void> {
  const token = getCookie(c, SESSION_COOKIE, 'host');
  await c.env.DB.prepare('DELETE FROM admin_sessions WHERE token_hash != ?').bind(token ? await sha256Hex(token) : '').run();
}

export type LoginResult = 'ok' | 'wrong' | 'limited' | 'not_set_up';

export async function attemptLogin(c: C, password: string, now = Date.now()): Promise<LoginResult> {
  const ip = clientIp(c.req.raw);
  if (await isRateLimited(c.env.DB, ip, now)) return 'limited';
  const hash = await currentPasswordHash(c.env);
  if (!hash) return 'not_set_up';
  if (typeof password === 'string' && password.length <= 200 && (await verifyPassword(password, hash))) {
    await c.env.DB.prepare('DELETE FROM login_attempts WHERE ip = ? OR attempted_at < ?').bind(ip, now - FAIL_WINDOW_MS).run();
    await createSession(c, now);
    return 'ok';
  }
  await c.env.DB.prepare('INSERT INTO login_attempts (ip, attempted_at) VALUES (?, ?)').bind(ip, now).run();
  return 'wrong';
}

/**
 * Blocks cross-site requests to the admin API: changes must come from our own
 * pages (same Origin), in addition to the SameSite=Strict cookie.
 */
export const sameOriginOnly: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
    // Compare host names only: the local dev server rewrites https Origins to http
    // when reached through a tunnel. The __Host- cookie can't travel over http anyway.
    const origin = c.req.header('origin');
    let originHost = '';
    try {
      originHost = origin ? new URL(origin).host : '';
    } catch {
      /* malformed Origin */
    }
    if (!originHost || originHost !== new URL(c.req.url).host) {
      return c.json({ error: 'Please reload the page and try again.' }, 403);
    }
  }
  await next();
};

export const requireAdmin: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  if (!(await hasValidSession(c))) return c.json({ error: 'Please log in again.', code: 'login' }, 401);
  await next();
};
