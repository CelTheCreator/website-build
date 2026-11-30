import { Hono } from 'hono';
import type { Env } from '../env';
import { REVIEW_TOKEN, approvedReviews, defaultReviewerName, meetCard, visibleTestimonials } from '../lib/content';
import { orderNumber, type OrderRow } from '../lib/orders';
import { getSettings } from '../lib/settings';
import { ORIGIN_LABEL, ORIGIN_ZIP, getTiers, quoteShipping, radiusOf } from '../lib/shipping-rates';
import type { ShippingOptionRow } from '../lib/store';

export const contentRoutes = new Hono<{ Bindings: Env }>();

/** Cart: "How much is shipping to this ZIP?" (the price is computed again at checkout). */
contentRoutes.get('/api/shipping-quote', async (c) => {
  const optionId = Number(c.req.query('option'));
  const option = Number.isInteger(optionId)
    ? await c.env.DB.prepare("SELECT * FROM shipping_options WHERE id = ? AND enabled = 1 AND kind = 'ship'").bind(optionId).first<ShippingOptionRow>()
    : null;
  if (!option) return c.json({ ok: false, message: 'Please choose a shipping option.' }, 400);
  const q = await quoteShipping(c.env.DB, { zip: c.req.query('zip'), option });
  return c.json(q.ok ? { ok: true, zip: q.zip, miles: q.miles, priceCents: q.priceCents, radiusMiles: q.radiusMiles } : { ok: false, reason: q.reason, message: q.message, radiusMiles: q.radiusMiles });
});

/** Delivery area summary for the cart and policies. */
contentRoutes.get('/api/delivery', async (c) => {
  const tiers = await getTiers(c.env.DB);
  return c.json({ originZip: ORIGIN_ZIP, originLabel: ORIGIN_LABEL, radiusMiles: radiusOf(tiers), tiers });
});

/** Home page extras: Meet Sam, a few testimonials and reviews. */
contentRoutes.get('/api/home', async (c) => {
  const s = await getSettings(c.env.DB);
  const [testimonials, reviews] = await Promise.all([visibleTestimonials(c.env.DB, 3), approvedReviews(c.env.DB, 3)]);
  return c.json({ meet: meetCard(s), testimonials, reviews });
});

contentRoutes.get('/api/reviews', async (c) => {
  const [testimonials, reviews] = await Promise.all([visibleTestimonials(c.env.DB), approvedReviews(c.env.DB)]);
  return c.json({ testimonials, reviews });
});

async function orderForToken(db: D1Database, token: string | undefined) {
  if (!token || !REVIEW_TOKEN.test(token)) return null;
  return db.prepare('SELECT * FROM orders WHERE review_token = ?').bind(token).first<OrderRow>();
}

/** Review form: what order is this, and can it be reviewed yet? */
contentRoutes.get('/api/review', async (c) => {
  const order = await orderForToken(c.env.DB, c.req.query('t'));
  if (!order || !['paid', 'baked', 'shipped'].includes(order.status)) return c.json({ error: 'This review link isn’t valid.' }, 404);
  const { results: items } = await c.env.DB.prepare('SELECT name, qty FROM order_items WHERE order_id = ?').bind(order.id).all<{ name: string; qty: number }>();
  const existing = await c.env.DB.prepare('SELECT id FROM reviews WHERE order_id = ?').bind(order.id).first();
  return c.json({
    orderNumber: orderNumber(order.id),
    firstName: order.customer_name?.split(/\s+/)[0] ?? null,
    items,
    canReview: order.status === 'shipped' && !existing,
    alreadyReviewed: !!existing,
    notYet: order.status !== 'shipped',
    defaultName: defaultReviewerName(order.customer_name, order.shipping_kind === 'ship' ? order.ship_city : null),
  });
});

contentRoutes.post('/api/review', async (c) => {
  const b = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const order = await orderForToken(c.env.DB, typeof b.t === 'string' ? b.t : undefined);
  if (!order || !['paid', 'baked', 'shipped'].includes(order.status)) return c.json({ error: 'This review link isn’t valid.' }, 404);
  if (order.status !== 'shipped') return c.json({ error: 'Come back once your order arrives. Then we’d love to hear what you think!' }, 409);

  const rating = b.rating;
  if (typeof rating !== 'number' || !Number.isInteger(rating) || rating < 1 || rating > 5) return c.json({ error: 'Please pick 1 to 5 stars.' }, 400);
  const body = typeof b.body === 'string' ? b.body.replace(/\r\n?/g, '\n').trim() : '';
  if (body.length < 3) return c.json({ error: 'Please write a few words about your order.' }, 400);
  if (body.length > 1000) return c.json({ error: 'Please keep your review under 1,000 characters.' }, 400);
  const name = typeof b.displayName === 'string' ? b.displayName.replace(/\s+/g, ' ').trim() : '';
  if (name.length < 1 || name.length > 60) return c.json({ error: 'Please enter the name to show (up to 60 characters).' }, 400);

  // UNIQUE(order_id) makes "one review per order" a database rule, not just a check here.
  const res = await c.env.DB.prepare(
    "INSERT INTO reviews (order_id, rating, body, display_name, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?) ON CONFLICT (order_id) DO NOTHING",
  )
    .bind(order.id, rating, body, name, Date.now())
    .run();
  if (!res.meta.changes) return c.json({ error: 'You’ve already reviewed this order. Thank you!' }, 409);
  return c.json({ ok: true });
});
