/**
 * Optional "your order has shipped" email, sent with Resend (free tier: 3,000
 * emails/month). Turned on only when the RESEND_API_KEY secret is set AND the
 * owner has it switched on in Settings. Payment receipts come from Stripe.
 */
import type { Env } from '../env';
import type { OrderItemRow, OrderRow } from './orders';
import { orderNumber } from './orders';
import type { Settings } from './settings';

export type EmailOutcome = 'sent' | 'off' | 'not_set_up' | 'no_email' | 'pickup' | 'already_sent' | 'failed';

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

export function trackingUrl(tracking: string): string {
  return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${encodeURIComponent(tracking.replace(/\s+/g, ''))}`;
}

export function shippedEmail(order: OrderRow, items: OrderItemRow[], s: Settings, review?: string) {
  const num = orderNumber(order.id);
  const first = order.customer_name?.split(/\s+/)[0] ?? 'there';
  const list = items.map((i) => `${i.qty} × ${i.name}`);
  const track = order.tracking_number ? trackingUrl(order.tracking_number) : null;
  const subject = `Your ${s.store_name} order #${num} is on its way!`;
  const text = [
    `Hi ${first},`,
    '',
    `Good news! Your fresh-baked order #${num} shipped today with ${order.shipping_label}.`,
    '',
    ...list,
    '',
    track ? `Track your package: ${track}` : 'Your package should arrive in 1–3 days.',
    '',
    'Enjoy them warm: a few minutes in a 300°F oven makes them taste fresh from ours.',
    '',
    ...(review ? ['Once you’ve tried them, we’d love a quick review:', review, ''] : []),
    `Questions? Just reply to this email or write to ${s.contact_email}.`,
    '',
    `Thank you!`,
    s.store_name,
  ].join('\n');
  const html = `<!doctype html><html><body style="margin:0;background:#fbf5ec;font-family:Georgia,serif;color:#2f2118">
<div style="max-width:560px;margin:0 auto;padding:24px">
  <h1 style="color:#7a3e1d;font-size:26px;margin:0 0 12px">Your order is on its way!</h1>
  <p style="font-size:17px;line-height:1.5">Hi ${esc(first)},</p>
  <p style="font-size:17px;line-height:1.5">Good news! Your fresh-baked order <strong>#${num}</strong> shipped today with ${esc(order.shipping_label)}.</p>
  <ul style="font-size:17px;line-height:1.6">${list.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>
  ${
    track
      ? `<p><a href="${esc(track)}" style="display:inline-block;background:#a94b22;color:#fff;text-decoration:none;font-family:Arial,sans-serif;font-weight:bold;padding:12px 20px;border-radius:999px">Track your package</a></p>
         <p style="font-size:14px;color:#6a5444">Tracking number: ${esc(order.tracking_number!)}</p>`
      : '<p style="font-size:17px">Your package should arrive in 1–3 days.</p>'
  }
  <p style="font-size:17px;line-height:1.5">Enjoy them warm: a few minutes in a 300°F oven makes them taste fresh from ours.</p>
  ${review ? `<p style="font-size:17px;line-height:1.5">Once you’ve tried them, we’d love a quick review: <a href="${esc(review)}" style="color:#a94b22;font-weight:bold">Leave a review ★</a></p>` : ''}
  <p style="font-size:15px;color:#6a5444">Questions? Just reply to this email or write to ${esc(s.contact_email)}.</p>
  <p style="font-size:17px">Thank you!<br>${esc(s.store_name)}</p>
</div></body></html>`;
  return { subject, text, html };
}

/** Sends the shipped email once. Never throws: problems are reported, not fatal. */
export async function sendShippedEmail(
  env: Env,
  order: OrderRow,
  items: OrderItemRow[],
  s: Settings,
  fetchImpl: typeof fetch = fetch,
  review?: string,
): Promise<EmailOutcome> {
  if (!s.shipped_email_enabled) return 'off';
  if (!env.RESEND_API_KEY) return 'not_set_up';
  if (order.shipping_kind !== 'ship') return 'pickup';
  if (!order.customer_email) return 'no_email';
  if (order.shipped_email_sent_at) return 'already_sent';
  const msg = shippedEmail(order, items, s, review);
  try {
    const res = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': `shipped-${order.id}`,
      },
      body: JSON.stringify({
        from: env.EMAIL_FROM,
        to: [order.customer_email],
        reply_to: s.contact_email,
        subject: msg.subject,
        text: msg.text,
        html: msg.html,
      }),
    });
    if (!res.ok) {
      console.error('Resend error', res.status, await res.text().catch(() => ''));
      return 'failed';
    }
    await env.DB.prepare('UPDATE orders SET shipped_email_sent_at = ? WHERE id = ?').bind(Date.now(), order.id).run();
    return 'sent';
  } catch (e) {
    console.error('Resend request failed', e);
    return 'failed';
  }
}
