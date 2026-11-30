import type { Hono } from 'hono';
import type { Env } from '../env';
import { pushConfigured, notifyAll } from '../lib/notify';
import { getTiers, radiusOf } from '../lib/shipping-rates';
import { fail, int, text } from '../lib/validate';
import { isAllowedPushEndpoint } from '../lib/webpush';

async function jsonBody(c: { req: { json: () => Promise<unknown> } }) {
  const b = await c.req.json().catch(() => null);
  if (!b || typeof b !== 'object') fail('Something went wrong sending that. Please try again.');
  return b as Record<string, unknown>;
}

export function registerContentRoutes(r: Hono<{ Bindings: Env }>) {
  // ---- Distance tiers (the last tier's miles = the delivery radius) ----
  r.get('/admin/api/shipping-tiers', async (c) => {
    const tiers = await getTiers(c.env.DB);
    return c.json({ tiers, radiusMiles: radiusOf(tiers) });
  });

  r.put('/admin/api/shipping-tiers', async (c) => {
    const b = await jsonBody(c);
    if (!Array.isArray(b.tiers) || b.tiers.length < 1 || b.tiers.length > 10) fail('Please have between 1 and 10 price steps.');
    const tiers = (b.tiers as Record<string, unknown>[]).map((t, i) => ({
      maxMiles: int(t?.maxMiles, `Miles in step ${i + 1}`, 1, 3000),
      priceCents: int(t?.priceCents, `Price in step ${i + 1} (in cents)`, 0, 100_000),
    }));
    tiers.sort((a, b) => a.maxMiles - b.maxMiles);
    for (let i = 1; i < tiers.length; i++) if (tiers[i]!.maxMiles === tiers[i - 1]!.maxMiles) fail('Two steps have the same number of miles.');
    // Replace all tiers in one transaction.
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM shipping_tiers'),
      ...tiers.map((t) => c.env.DB.prepare('INSERT INTO shipping_tiers (max_miles, price_cents) VALUES (?, ?)').bind(t.maxMiles, t.priceCents)),
    ]);
    return c.json({ ok: true, tiers, radiusMiles: radiusOf(tiers) });
  });

  // ---- Testimonials (added by the owner) ----
  r.get('/admin/api/testimonials', async (c) => {
    const { results } = await c.env.DB.prepare('SELECT id, name, town, quote, sort_order AS sortOrder, visible FROM testimonials ORDER BY sort_order, id DESC').all();
    return c.json({ testimonials: results.map((t) => ({ ...t, visible: !!t.visible })) });
  });

  const parseTestimonial = (b: Record<string, unknown>) => ({
    name: text(b.name, 'Name', 1, 60),
    town: text(b.town ?? '', 'Town', 0, 60),
    quote: text(b.quote, 'Quote', 3, 600),
    sort: int(b.sortOrder ?? 0, 'Position', -1000, 1000),
    visible: b.visible === false ? 0 : 1,
  });

  r.post('/admin/api/testimonials', async (c) => {
    const t = parseTestimonial(await jsonBody(c));
    await c.env.DB.prepare('INSERT INTO testimonials (name, town, quote, sort_order, visible, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(t.name, t.town, t.quote, t.sort, t.visible, Date.now())
      .run();
    return c.json({ ok: true });
  });

  r.put('/admin/api/testimonials/:id', async (c) => {
    const id = int(c.req.param('id'), 'Testimonial', 1, 1e9);
    const t = parseTestimonial(await jsonBody(c));
    const res = await c.env.DB.prepare('UPDATE testimonials SET name = ?, town = ?, quote = ?, sort_order = ?, visible = ? WHERE id = ?')
      .bind(t.name, t.town, t.quote, t.sort, t.visible, id)
      .run();
    if (!res.meta.changes) return c.json({ error: 'That testimonial no longer exists.' }, 404);
    return c.json({ ok: true });
  });

  r.delete('/admin/api/testimonials/:id', async (c) => {
    await c.env.DB.prepare('DELETE FROM testimonials WHERE id = ?').bind(int(c.req.param('id'), 'Testimonial', 1, 1e9)).run();
    return c.json({ ok: true });
  });

  // ---- Customer reviews (hidden until approved) ----
  r.get('/admin/api/reviews', async (c) => {
    const { results } = await c.env.DB.prepare(
      `SELECT r.id, r.rating, r.body, r.display_name AS name, r.status, r.created_at AS createdAt, r.order_id AS orderId,
              o.customer_name AS customerName
         FROM reviews r JOIN orders o ON o.id = r.order_id
        ORDER BY CASE r.status WHEN 'pending' THEN 0 ELSE 1 END, r.created_at DESC LIMIT 200`,
    ).all();
    return c.json({ reviews: results });
  });

  r.patch('/admin/api/reviews/:id', async (c) => {
    const id = int(c.req.param('id'), 'Review', 1, 1e9);
    const b = await jsonBody(c);
    if (!['approved', 'hidden', 'pending'].includes(b.status as string)) fail('Unknown review status.');
    const res = await c.env.DB.prepare(
      "UPDATE reviews SET status = ?1, approved_at = CASE WHEN ?1 = 'approved' THEN COALESCE(approved_at, ?2) ELSE approved_at END WHERE id = ?3",
    )
      .bind(b.status as string, Date.now(), id)
      .run();
    if (!res.meta.changes) return c.json({ error: 'That review no longer exists.' }, 404);
    return c.json({ ok: true });
  });

  r.delete('/admin/api/reviews/:id', async (c) => {
    await c.env.DB.prepare('DELETE FROM reviews WHERE id = ?').bind(int(c.req.param('id'), 'Review', 1, 1e9)).run();
    return c.json({ ok: true });
  });

  // ---- Push notifications ("Notify me on new orders") ----
  r.get('/admin/api/push', async (c) => {
    const { results } = await c.env.DB.prepare('SELECT id, endpoint, label, created_at AS createdAt, last_ok_at AS lastOkAt FROM push_subscriptions ORDER BY id').all();
    return c.json({ configured: pushConfigured(c.env), publicKey: c.env.VAPID_PUBLIC_KEY ?? null, devices: results });
  });

  r.post('/admin/api/push/subscribe', async (c) => {
    if (!pushConfigured(c.env)) fail('Notifications aren’t set up yet (see SETUP.md).');
    const b = await jsonBody(c);
    const sub = (b.subscription ?? {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
    const endpoint = typeof sub.endpoint === 'string' ? sub.endpoint : '';
    if (!isAllowedPushEndpoint(endpoint) || endpoint.length > 1000) fail('This browser’s notification service isn’t supported.');
    const p256dh = typeof sub.keys?.p256dh === 'string' ? sub.keys.p256dh : '';
    const auth = typeof sub.keys?.auth === 'string' ? sub.keys.auth : '';
    if (!/^[A-Za-z0-9_-]{80,100}$/.test(p256dh) || !/^[A-Za-z0-9_-]{16,32}$/.test(auth)) fail('That notification subscription looks broken. Please try again.');
    const label = text(b.label ?? 'This device', 'Device name', 1, 60);
    await c.env.DB.prepare(
      `INSERT INTO push_subscriptions (endpoint, p256dh, auth, label, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, label = excluded.label, fail_count = 0`,
    )
      .bind(endpoint, p256dh, auth, label, Date.now())
      .run();
    return c.json({ ok: true });
  });

  r.post('/admin/api/push/unsubscribe', async (c) => {
    const b = await jsonBody(c);
    if (typeof b.endpoint === 'string') await c.env.DB.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').bind(b.endpoint).run();
    else if (typeof b.id === 'number') await c.env.DB.prepare('DELETE FROM push_subscriptions WHERE id = ?').bind(b.id).run();
    return c.json({ ok: true });
  });

  r.post('/admin/api/push/test', async (c) => {
    const res = await notifyAll(c.env, { title: 'Test notification 🥨', body: 'Notifications are working! You’ll get one like this for every new order.', url: '/admin/#orders', tag: 'test' });
    return c.json({ ok: true, ...res });
  });
}
