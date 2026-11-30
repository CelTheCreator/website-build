import { Hono } from 'hono';
import type Stripe from 'stripe';
import type { Env } from '../env';
import { finalizePaidSession, getOrderBySession, getOrderByToken, markRefundedFromCharge, releaseOrder } from '../lib/orders';
import { notifyIfNewlyPaid } from '../lib/notify';
import { getStripe, verifyWebhook } from '../lib/stripe';

export const webhookRoutes = new Hono<{ Bindings: Env }>();

/**
 * Stripe webhook endpoint. Add it in Stripe as
 *   https://goldentwist.example/api/stripe/webhook
 * with these events: checkout.session.completed, checkout.session.expired, charge.refunded.
 */
webhookRoutes.post('/api/stripe/webhook', async (c) => {
  const raw = await c.req.text();
  let event: Stripe.Event;
  try {
    event = await verifyWebhook(c.env, raw, c.req.header('stripe-signature'));
  } catch (e) {
    console.warn('Rejected webhook: bad signature', (e as Error).message);
    return c.json({ error: 'Invalid signature' }, 400);
  }

  const db = c.env.DB;
  const seen = await db.prepare('SELECT 1 FROM processed_events WHERE event_id = ?').bind(event.id).first();
  if (seen) return c.json({ received: true, duplicate: true });

  try {
    switch (event.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded': {
        const result = await finalizePaidSession(db, getStripe(c.env), event.data.object);
        console.log(`Webhook ${event.type} → ${result}`, event.data.object.id);
        // In the background: a slow or failed notification never delays Stripe's webhook.
        c.executionCtx.waitUntil(notifyIfNewlyPaid(c.env, result, event.data.object.id));
        break;
      }
      case 'checkout.session.expired': {
        const s = event.data.object;
        const order = (s.client_reference_id && (await getOrderByToken(db, s.client_reference_id))) || (await getOrderBySession(db, s.id));
        if (order) await releaseOrder(db, order.id, { to: 'expired' });
        break;
      }
      case 'charge.refunded':
        await markRefundedFromCharge(db, event.data.object);
        break;
      default:
        // Not an event we use. Acknowledge so Stripe doesn't retry.
        break;
    }
  } catch (e) {
    console.error('Webhook handling failed; Stripe will retry', event.id, e);
    return c.json({ error: 'Temporary problem, please retry' }, 500);
  }

  // Recorded only after success, so a failed attempt is retried. The handlers
  // themselves are also safe to repeat.
  await db
    .prepare('INSERT INTO processed_events (event_id, type, processed_at) VALUES (?, ?, ?) ON CONFLICT (event_id) DO NOTHING')
    .bind(event.id, event.type, Date.now())
    .run();
  return c.json({ received: true });
});
