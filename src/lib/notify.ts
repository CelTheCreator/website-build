/** "New order" push notifications to the owner's devices. Never throws. */
import type { Env } from '../env';
import { getOrderItems, orderNumber, type FinalizeResult, type OrderRow } from './orders';
import { sendPush, type PushSubscriptionRow } from './webpush';

const PAID_RESULTS: FinalizeResult[] = ['paid', 'paid_after_expiry', 'oversold'];

export function pushConfigured(env: Env): boolean {
  return !!(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY);
}

export async function orderNotification(db: D1Database, order: OrderRow) {
  const items = await getOrderItems(db, order.id);
  const where = order.shipping_kind === 'pickup' ? 'Pickup' : [order.ship_city, order.ship_state].filter(Boolean).join(', ');
  const list = items.map((i) => `${i.qty}× ${i.name}`).join(', ');
  return {
    title: `New order #${orderNumber(order.id)} · $${(order.total_cents / 100).toFixed(2)}`,
    body: [list, where].filter(Boolean).join(' · ').slice(0, 200),
    url: '/admin/#orders',
    tag: `order-${order.id}`,
  };
}

/** Sends a notification to every subscribed device; cleans up dead subscriptions. */
export async function notifyAll(env: Env, message: Record<string, unknown>, fetchImpl: typeof fetch = fetch) {
  if (!pushConfigured(env)) return { sent: 0, removed: 0, failed: 0 };
  const keys = {
    publicKey: env.VAPID_PUBLIC_KEY!,
    privateKey: env.VAPID_PRIVATE_KEY!,
    subject: env.VAPID_SUBJECT || 'mailto:hello@goldentwist.example',
  };
  const { results } = await env.DB.prepare('SELECT id, endpoint, p256dh, auth FROM push_subscriptions').all<PushSubscriptionRow>();
  let sent = 0;
  let removed = 0;
  let failed = 0;
  for (const sub of results) {
    let r: Awaited<ReturnType<typeof sendPush>>;
    try {
      r = await sendPush(sub, message, keys, fetchImpl);
    } catch (e) {
      console.error('Push failed', e);
      r = 'failed';
    }
    if (r === 'sent') {
      sent++;
      await env.DB.prepare('UPDATE push_subscriptions SET last_ok_at = ?, fail_count = 0 WHERE id = ?').bind(Date.now(), sub.id).run();
    } else if (r === 'gone') {
      removed++;
      await env.DB.prepare('DELETE FROM push_subscriptions WHERE id = ?').bind(sub.id).run();
    } else {
      failed++;
      // Give up on a device after 10 failures in a row.
      await env.DB.prepare('UPDATE push_subscriptions SET fail_count = fail_count + 1 WHERE id = ?').bind(sub.id).run();
      await env.DB.prepare('DELETE FROM push_subscriptions WHERE id = ? AND fail_count >= 10').bind(sub.id).run();
    }
  }
  return { sent, removed, failed };
}

/** Called after an order is confirmed paid (webhook, thank-you page, or cleanup job). */
export async function notifyIfNewlyPaid(env: Env, result: FinalizeResult, sessionId: string, fetchImpl: typeof fetch = fetch) {
  if (!PAID_RESULTS.includes(result) || !pushConfigured(env)) return;
  try {
    const order = await env.DB.prepare('SELECT * FROM orders WHERE stripe_session_id = ?').bind(sessionId).first<OrderRow>();
    if (order) await notifyAll(env, await orderNotification(env.DB, order), fetchImpl);
  } catch (e) {
    console.error('New-order notification failed', e);
  }
}
