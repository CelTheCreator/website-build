import { Hono } from 'hono';
import type Stripe from 'stripe';
import type { Env } from '../env';
import { ensureReviewToken, reviewUrl } from '../lib/content';
import { clientIp, publicOrigin, sha256Hex } from '../lib/http';
import {
  CheckoutError,
  finalizePaidSession,
  getOrderBySession,
  orderNumber,
  orderSummary,
  parseCheckoutInput,
  releaseOrder,
  reserveOrder,
  type Reservation,
} from '../lib/orders';
import { notifyIfNewlyPaid } from '../lib/notify';
import { getStripe } from '../lib/stripe';

export const checkoutRoutes = new Hono<{ Bindings: Env }>();

const SESSION_ID = /^cs_(test|live)_[A-Za-z0-9]{10,200}$/;

export function buildSessionParams(r: Reservation, origin: string): Stripe.Checkout.SessionCreateParams {
  const s = r.settings;
  const absPhoto = (url: string | null) =>
    url && url.startsWith('/photos/') && origin.startsWith('https://') ? [`${origin}${url}`] : undefined;
  const shipNote =
    r.shipping.kind === 'pickup'
      ? 'Pickup is on Tuesday. We\'ll email you the address and time.'
      : 'Baked fresh Monday and shipped Tuesday with tracking.';

  return {
    mode: 'payment',
    // Card includes Apple Pay and Google Pay (turned on in Stripe Dashboard → Settings →
    // Payment methods); Link is Stripe's one-click saved checkout. This list filters
    // out slow bank-transfer methods, so "checkout completed" always means "paid".
    allowed_payment_method_types: ['card', 'link'],
    line_items: r.lines.map((l) => ({
      quantity: l.qty,
      price_data: {
        currency: 'usd',
        unit_amount: l.unitPriceCents,
        product_data: {
          name: l.name,
          ...(l.description ? { description: l.description.slice(0, 500) } : {}),
          ...(absPhoto(l.photoUrl) ? { images: absPhoto(l.photoUrl) } : {}),
        },
      },
    })),
    shipping_options: [
      {
        shipping_rate_data: {
          type: 'fixed_amount',
          display_name: r.shipping.label,
          // Computed on the server from the ZIP (distance tiers), never from the browser.
          fixed_amount: { amount: r.shippingCents, currency: 'usd' },
        },
      },
    ],
    // Pickup orders don't need an address.
    ...(r.shipping.kind === 'ship' ? { shipping_address_collection: { allowed_countries: ['US'] } } : {}),
    phone_number_collection: { enabled: true },
    // Always ask for the customer's name (pickup orders have no shipping name).
    name_collection: { individual: { enabled: true, optional: false } },
    billing_address_collection: 'auto',
    // ---- SALES TAX (Stripe Tax) ----
    // To collect sales tax later: set up Stripe Tax in the Stripe Dashboard
    // (Settings → Tax: add your origin address and state registration), then turn on
    // "Collect sales tax" in /admin → Settings. Stripe charges a fee per transaction for Stripe Tax.
    automatic_tax: { enabled: s.stripe_tax_enabled },
    client_reference_id: r.token,
    metadata: { order_id: String(r.orderId), order_number: orderNumber(r.orderId), week: String(r.week) },
    payment_intent_data: {
      description: `${s.store_name} order #${orderNumber(r.orderId)}`,
      metadata: { order_id: String(r.orderId), order_number: orderNumber(r.orderId) },
    },
    custom_text: {
      submit: { message: `${shipNote} Order #${orderNumber(r.orderId)}.` },
      ...(r.shipping.kind === 'ship'
        ? { shipping_address: { message: 'We ship within the US with USPS Priority Mail.' } }
        : {}),
    },
    submit_type: 'pay',
    expires_at: Math.floor(r.expiresAt / 1000),
    success_url: `${origin}/thanks?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/cart?canceled=1`,
    locale: 'en',
  };
}

/** Ends an unpaid checkout early (shopper came back to the cart) and frees its stock. */
export async function cancelCheckoutSession(env: Env, sessionId: string): Promise<boolean> {
  const order = await getOrderBySession(env.DB, sessionId);
  if (!order || order.status !== 'pending') return false;
  const stripe = getStripe(env);
  try {
    await stripe.checkout.sessions.expire(sessionId);
  } catch (e) {
    // Already completed? Then it was paid. Leave it for the webhook.
    const session = await stripe.checkout.sessions.retrieve(sessionId);
    if (session.status === 'complete') {
      await finalizePaidSession(env.DB, stripe, session);
      return false;
    }
    if (session.status !== 'expired') throw e;
  }
  return releaseOrder(env.DB, order.id, { to: 'expired' });
}

checkoutRoutes.post('/api/checkout', async (c) => {
  try {
    const input = parseCheckoutInput(await c.req.json().catch(() => null));

    // Shopper went back from Stripe and is checking out again: free the old hold first.
    if (input.previousSessionId) {
      await cancelCheckoutSession(c.env, input.previousSessionId).catch((e) => console.warn('Could not cancel previous session', e));
    }

    const visitorHash = (await sha256Hex(`goldentwist-visitor:${clientIp(c.req.raw)}`)).slice(0, 32);
    const reservation = await reserveOrder(c.env.DB, input, { visitorHash });

    let session: Stripe.Checkout.Session;
    try {
      session = await getStripe(c.env).checkout.sessions.create(buildSessionParams(reservation, publicOrigin(c.req.raw)), {
        idempotencyKey: `checkout-${reservation.token}`,
      });
    } catch (e) {
      console.error('Stripe checkout session failed', e);
      await releaseOrder(c.env.DB, reservation.orderId, { to: 'cancelled', note: 'Stripe checkout could not be started.' });
      throw new CheckoutError(502, "We couldn't open the payment page. Please try again in a minute.", 'stripe');
    }

    await c.env.DB.prepare('UPDATE orders SET stripe_session_id = ? WHERE id = ?').bind(session.id, reservation.orderId).run();
    return c.json({ url: session.url, sessionId: session.id });
  } catch (e) {
    if (e instanceof CheckoutError) return c.json({ error: e.message, code: e.code, ...e.details }, e.status);
    throw e;
  }
});

checkoutRoutes.post('/api/checkout/cancel', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { sessionId?: unknown };
  if (typeof body.sessionId !== 'string' || !SESSION_ID.test(body.sessionId)) return c.json({ ok: false }, 400);
  const released = await cancelCheckoutSession(c.env, body.sessionId).catch((e) => {
    console.warn('Cancel failed', e);
    return false;
  });
  return c.json({ ok: true, released });
});

/** Thank-you page data. The session id in the link acts as the (unguessable) key. */
checkoutRoutes.get('/api/order', async (c) => {
  const sessionId = c.req.query('session_id') ?? '';
  if (!SESSION_ID.test(sessionId)) return c.json({ error: 'Order not found.' }, 404);
  let order = await getOrderBySession(c.env.DB, sessionId);
  if (!order) return c.json({ error: 'Order not found.' }, 404);

  // If Stripe's webhook hasn't arrived yet, ask Stripe directly so the customer
  // sees their confirmed order right away.
  if (order.status === 'pending') {
    try {
      const stripe = getStripe(c.env);
      const session = await stripe.checkout.sessions.retrieve(sessionId);
      if (session.status === 'complete') {
        const result = await finalizePaidSession(c.env.DB, stripe, session);
        c.executionCtx.waitUntil(notifyIfNewlyPaid(c.env, result, sessionId));
        order = (await getOrderBySession(c.env.DB, sessionId))!;
      }
    } catch (e) {
      console.warn('Could not check session with Stripe', e);
    }
  }
  const summary = await orderSummary(c.env.DB, order);
  const paid = ['paid', 'baked', 'shipped'].includes(order.status);
  return c.json({
    ...summary,
    shipZip: order.ship_zip,
    distanceMiles: order.distance_miles,
    // Private review link: works once the order has shipped (the page explains that).
    reviewUrl: paid ? reviewUrl(publicOrigin(c.req.raw), await ensureReviewToken(c.env.DB, order.id)) : null,
    canReview: order.status === 'shipped',
  });
});
