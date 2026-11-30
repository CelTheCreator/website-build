import { Hono } from 'hono';
import type { Env } from '../env';
import {
  attemptLogin,
  currentPasswordHash,
  destroyOtherSessions,
  destroySession,
  hasValidSession,
  requireAdmin,
  sameOriginOnly,
} from '../lib/auth';
import { hashPassword, verifyPassword } from '../lib/password';
import { getSettings, saveSettings } from '../lib/settings';
import { computeStatus, listProducts, scheduleFor, startNewWeek, type ProductRow } from '../lib/store';
import { isTestMode } from '../lib/stripe';
import { InputError, fail, int, text } from '../lib/validate';
import { registerContentRoutes } from './admin-content';
import { registerOrderRoutes } from './admin-orders';
import { registerSettingsRoutes } from './admin-settings';

export const adminRoutes = new Hono<{ Bindings: Env }>();

// ---------------------------------------------------------------------------
// Small validation helpers. Every admin input is checked here on the server.
// ---------------------------------------------------------------------------

const PHOTO_URL = /^\/photos\/[A-Za-z0-9_-]+\.(webp|jpg|jpeg|png)$/;
const SAMPLE_URL = /^\/img\/(sample\/)?[a-z0-9-]+\.svg$/;

function photoUrl(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v !== 'string' || !(PHOTO_URL.test(v) || SAMPLE_URL.test(v))) fail('That photo is not valid. Please upload it again.');
  return v as string;
}

interface ProductInput {
  name: string;
  description: string;
  price_cents: number;
  batch_qty: number;
  sort_order: number;
  visible: number;
  photo_url: string | null;
}

function parseProduct(b: Record<string, unknown>): ProductInput {
  return {
    name: text(b.name, 'Name', 1, 80),
    description: text(b.description ?? '', 'Description', 0, 500),
    price_cents: int(b.priceCents, 'Price (in cents)', 0, 100_000),
    batch_qty: int(b.batchQty, 'How many you bake each week', 0, 1000),
    sort_order: int(b.sortOrder ?? 0, 'Position', -1000, 1000),
    visible: b.visible === false || b.visible === 0 ? 0 : 1,
    photo_url: photoUrl(b.photoUrl),
  };
}

async function body(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown>> {
  const b = await c.req.json().catch(() => null);
  if (!b || typeof b !== 'object' || Array.isArray(b)) fail('Something went wrong sending that. Please try again.');
  return b as Record<string, unknown>;
}

async function deletePhotoIfOurs(env: Env, url: string | null | undefined) {
  if (url && PHOTO_URL.test(url)) await env.IMAGES.delete(url.slice('/photos/'.length)).catch(() => {});
}

adminRoutes.onError((err, c) => {
  if (err instanceof InputError) return c.json({ error: err.message }, 400);
  console.error('Admin error', err);
  return c.json({ error: 'Something went wrong. Please try again in a minute.' }, 500);
});

// ---------------------------------------------------------------------------
// Login (no session needed)
// ---------------------------------------------------------------------------

adminRoutes.use('/admin/api/*', sameOriginOnly);

adminRoutes.get('/admin/api/me', async (c) => {
  return c.json({
    loggedIn: await hasValidSession(c),
    setUp: !!(await currentPasswordHash(c.env)),
    testMode: isTestMode(c.env),
  });
});

adminRoutes.post('/admin/api/login', async (c) => {
  const b = (await c.req.json().catch(() => ({}))) as { password?: unknown };
  const result = await attemptLogin(c, typeof b.password === 'string' ? b.password : '');
  switch (result) {
    case 'ok':
      return c.json({ ok: true });
    case 'limited':
      return c.json({ error: 'Too many wrong tries. Please wait 15 minutes and try again.' }, 429);
    case 'not_set_up':
      return c.json({ error: 'The admin password has not been set up yet. See SETUP.md.' }, 503);
    default:
      return c.json({ error: "That password didn't work. Please try again." }, 401);
  }
});

adminRoutes.post('/admin/api/logout', async (c) => {
  await destroySession(c);
  return c.json({ ok: true });
});

// Everything below needs a logged-in session.
adminRoutes.use('/admin/api/*', async (c, next) => {
  const open = ['/admin/api/me', '/admin/api/login', '/admin/api/logout'];
  if (open.includes(c.req.path)) return next();
  return requireAdmin(c, next);
});

// ---------------------------------------------------------------------------
// This week
// ---------------------------------------------------------------------------

async function productsWithCounts(db: D1Database, week: number) {
  const { results } = await db
    .prepare(
      `SELECT p.*,
         COALESCE((SELECT SUM(oi.qty) FROM order_items oi JOIN orders o ON o.id = oi.order_id
                   WHERE oi.product_id = p.id AND o.week = ?1 AND o.status IN ('paid', 'baked', 'shipped')), 0) AS sold,
         COALESCE((SELECT SUM(oi.qty) FROM order_items oi JOIN orders o ON o.id = oi.order_id
                   WHERE oi.product_id = p.id AND o.week = ?1 AND o.status = 'pending'), 0) AS held
       FROM products p ORDER BY p.sort_order, p.id`,
    )
    .bind(week)
    .all<ProductRow & { sold: number; held: number }>();
  return results.map((p) => ({
    id: p.id,
    name: p.name,
    description: p.description,
    priceCents: p.price_cents,
    photoUrl: p.photo_url,
    batchQty: p.batch_qty,
    remainingQty: p.remaining_qty,
    sortOrder: p.sort_order,
    visible: !!p.visible,
    sold: p.sold,
    held: p.held,
  }));
}

adminRoutes.get('/admin/api/week', async (c) => {
  const db = c.env.DB;
  const s = await getSettings(db);
  const now = Date.now();
  const visible = await listProducts(db);
  const status = computeStatus(now, s, visible);
  const sched = scheduleFor(now, s);
  const unshipped = await db
    .prepare("SELECT COUNT(*) AS n FROM orders WHERE week = ? AND status IN ('paid', 'baked')")
    .bind(s.current_week)
    .first<{ n: number }>();
  const products = await productsWithCounts(db, s.current_week);
  const totals = await db
    .prepare(
      `SELECT COUNT(*) AS orders, SUM(shipping_kind = 'ship') AS shipping, SUM(shipping_kind = 'pickup') AS pickup,
              SUM(total_cents) AS revenue
       FROM orders WHERE week = ? AND status IN ('paid', 'baked', 'shipped')`,
    )
    .bind(s.current_week)
    .first<{ orders: number; shipping: number | null; pickup: number | null; revenue: number | null }>();
  return c.json({
    week: s.current_week,
    weekStartedAt: s.week_started_at || null,
    status,
    paused: s.paused,
    pauseMessage: s.pause_message,
    autoReset: s.auto_reset,
    nextCutoff: sched.nextCutoff,
    unshippedOrders: unshipped?.n ?? 0,
    products,
    // Monday's baking list: everything paid for this week (including hidden products).
    bakingList: products.filter((p) => p.sold > 0).map((p) => ({ name: p.name, qty: p.sold })),
    totals: {
      orders: totals?.orders ?? 0,
      shipping: totals?.shipping ?? 0,
      pickup: totals?.pickup ?? 0,
      revenueCents: totals?.revenue ?? 0,
    },
    testMode: isTestMode(c.env),
  });
});

adminRoutes.post('/admin/api/week/start', async (c) => {
  await startNewWeek(c.env.DB);
  return c.json({ ok: true });
});

adminRoutes.post('/admin/api/pause', async (c) => {
  const b = await body(c);
  if (typeof b.paused !== 'boolean') fail('Please choose pause or open.');
  const update: { paused: boolean; pause_message?: string } = { paused: b.paused as boolean };
  if (b.message !== undefined) update.pause_message = text(b.message, 'Message', 1, 300);
  await saveSettings(c.env.DB, update);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------

adminRoutes.get('/admin/api/products', async (c) => {
  const s = await getSettings(c.env.DB);
  return c.json({ products: await productsWithCounts(c.env.DB, s.current_week) });
});

adminRoutes.post('/admin/api/products', async (c) => {
  const b = await body(c);
  const p = parseProduct(b);
  // A new product starts with this week's full batch, unless a number is given.
  const remaining = b.remainingQty === undefined || b.remainingQty === '' ? p.batch_qty : int(b.remainingQty, 'How many are left', 0, 1000);
  const now = Date.now();
  const row = await c.env.DB.prepare(
    `INSERT INTO products (name, description, price_cents, photo_url, batch_qty, remaining_qty, sort_order, visible, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
  )
    .bind(p.name, p.description, p.price_cents, p.photo_url, p.batch_qty, remaining, p.sort_order, p.visible, now, now)
    .first<{ id: number }>();
  return c.json({ ok: true, id: row!.id });
});

adminRoutes.put('/admin/api/products/:id', async (c) => {
  const id = int(c.req.param('id'), 'Product', 1, 1e9);
  const b = await body(c);
  const p = parseProduct(b);
  const db = c.env.DB;
  const existing = await db.prepare('SELECT * FROM products WHERE id = ?').bind(id).first<ProductRow>();
  if (!existing) return c.json({ error: 'That product no longer exists.' }, 404);

  const now = Date.now();
  const stmts = [
    db
      .prepare(
        `UPDATE products SET name = ?, description = ?, price_cents = ?, photo_url = ?, batch_qty = ?,
           sort_order = ?, visible = ?, updated_at = ? WHERE id = ?`,
      )
      .bind(p.name, p.description, p.price_cents, p.photo_url, p.batch_qty, p.sort_order, p.visible, now, id),
  ];

  // "How many are left" only changes if he edited it, and only if nobody bought
  // one while the form was open (otherwise we'd overwrite a sale).
  let remainingChanged = false;
  if (b.remainingQty !== undefined && b.remainingQty !== '') {
    const next = int(b.remainingQty, 'How many are left', 0, 1000);
    const was = int(b.remainingWas, 'Previous number left', 0, 1000);
    if (next !== was) {
      remainingChanged = true;
      stmts.push(
        db.prepare('UPDATE products SET remaining_qty = ?, updated_at = ? WHERE id = ? AND remaining_qty = ?').bind(next, now, id, was),
      );
    }
  }
  const results = await db.batch(stmts);
  if (remainingChanged && results[1]!.meta.changes === 0) {
    const fresh = await db.prepare('SELECT remaining_qty FROM products WHERE id = ?').bind(id).first<{ remaining_qty: number }>();
    return c.json(
      {
        error: `Someone just placed an order, so "left" is now ${fresh?.remaining_qty}. Your other changes were saved. Please check the number and save again.`,
        code: 'stock_changed',
        remainingQty: fresh?.remaining_qty,
      },
      409,
    );
  }
  if (existing.photo_url !== p.photo_url) await deletePhotoIfOurs(c.env, existing.photo_url);
  return c.json({ ok: true });
});

adminRoutes.delete('/admin/api/products/:id', async (c) => {
  const id = int(c.req.param('id'), 'Product', 1, 1e9);
  const db = c.env.DB;
  const existing = await db.prepare('SELECT photo_url FROM products WHERE id = ?').bind(id).first<{ photo_url: string | null }>();
  if (!existing) return c.json({ ok: true });
  const held = await db
    .prepare("SELECT COUNT(*) AS n FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE oi.product_id = ? AND o.status = 'pending'")
    .bind(id)
    .first<{ n: number }>();
  if ((held?.n ?? 0) > 0) {
    return c.json({ error: 'Someone is checking out with this item right now. Hide it instead, or try again in 30 minutes.' }, 409);
  }
  // Past orders keep their own copy of the name and price, so deleting is safe.
  await db.prepare('DELETE FROM products WHERE id = ?').bind(id).run();
  await deletePhotoIfOurs(c.env, existing.photo_url);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Photos (already resized and compressed in the browser)
// ---------------------------------------------------------------------------

const MAX_PHOTO_BYTES = 3 * 1024 * 1024;

function sniffImage(bytes: Uint8Array): { ext: string; type: string } | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { ext: 'jpg', type: 'image/jpeg' };
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return { ext: 'png', type: 'image/png' };
  const ascii = (a: number, b: number) => String.fromCharCode(...bytes.slice(a, b));
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return { ext: 'webp', type: 'image/webp' };
  return null;
}

adminRoutes.post('/admin/api/photos', async (c) => {
  const len = Number(c.req.header('content-length') ?? 0);
  if (len > MAX_PHOTO_BYTES + 10_000) fail('That photo is too big. Please try a different one.');
  const form = await c.req.formData().catch(() => null);
  const file = form?.get('photo');
  if (!file || typeof file === 'string') fail('Please choose a photo.');
  const f = file as File;
  if (f.size > MAX_PHOTO_BYTES) fail('That photo is too big. Please try a different one.');
  const bytes = new Uint8Array(await f.arrayBuffer());
  const kind = sniffImage(bytes);
  if (!kind) fail("That file doesn't look like a photo (JPEG, PNG or WebP).");
  const key = `${crypto.randomUUID()}.${kind!.ext}`;
  await c.env.IMAGES.put(key, bytes, { httpMetadata: { contentType: kind!.type, cacheControl: 'public, max-age=31536000, immutable' } });
  return c.json({ ok: true, url: `/photos/${key}` });
});

// ---------------------------------------------------------------------------
// Change password
// ---------------------------------------------------------------------------

adminRoutes.post('/admin/api/password', async (c) => {
  const b = await body(c);
  const current = typeof b.current === 'string' ? b.current : '';
  const next = typeof b.next === 'string' ? b.next : '';
  if (!(await verifyPassword(current, await currentPasswordHash(c.env)))) {
    return c.json({ error: 'Your current password is not right.' }, 400);
  }
  if (next.length < 10) fail('Please choose a new password with at least 10 characters.');
  if (next.length > 200) fail('That password is too long.');
  if (next === current) fail('The new password is the same as the old one.');
  await saveSettings(c.env.DB, { admin_password_hash: await hashPassword(next) });
  await destroyOtherSessions(c); // sign out other phones/computers
  return c.json({ ok: true });
});

registerOrderRoutes(adminRoutes);
registerSettingsRoutes(adminRoutes);
registerContentRoutes(adminRoutes);

// ---------------------------------------------------------------------------
// The admin app itself (static files in public/admin), never cached, never indexed.
// ---------------------------------------------------------------------------

adminRoutes.get('/admin', (c) => c.redirect('/admin/', 301));
adminRoutes.get('/admin/*', async (c) => {
  if (c.req.path.startsWith('/admin/api/')) return c.json({ error: 'Not found' }, 404);
  const res = await c.env.ASSETS.fetch(c.req.raw);
  const out = new Response(res.body, res);
  out.headers.set('Cache-Control', 'no-store');
  out.headers.set('X-Robots-Tag', 'noindex, nofollow');
  out.headers.set(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  );
  return out;
});
