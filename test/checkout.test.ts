import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sweepStalePending } from '../src/lib/orders';
import { call, openWeek, orderRow, resetStripe, setStock, stock, useFakeStripe } from './helpers';

let stripe: ReturnType<typeof useFakeStripe>;
beforeEach(async () => {
  await openWeek();
  stripe = useFakeStripe();
});
afterEach(resetStripe);

const checkout = (json: unknown, ip?: string) =>
  call('/api/checkout', { method: 'POST', json, headers: ip ? { 'cf-connecting-ip': ip } : {} });

describe('POST /api/checkout', () => {
  it('creates a Stripe Checkout session from database prices and returns its URL', async () => {
    const res = await checkout({ items: [{ id: 1, qty: 2 }, { id: 3, qty: 1 }], shippingOptionId: 1, zip: '62629' });
    expect(res.status).toBe(200);
    expect(res.body.url).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    const p = stripe.created[0]!;
    expect(p.mode).toBe('payment');
    expect(p.allowed_payment_method_types).toEqual(['card', 'link']);
    expect(p.line_items).toEqual([
      expect.objectContaining({ quantity: 2, price_data: expect.objectContaining({ currency: 'usd', unit_amount: 1600 }) }),
      expect.objectContaining({ quantity: 1, price_data: expect.objectContaining({ unit_amount: 1800 }) }),
    ]);
    expect(p.shipping_options[0].shipping_rate_data).toMatchObject({ display_name: 'USPS Priority Mail', fixed_amount: { amount: 800 } });
    expect(p.shipping_address_collection).toEqual({ allowed_countries: ['US'] });
    expect(p.phone_number_collection).toEqual({ enabled: true });
    expect(p.success_url).toBe('https://goldentwist.example/thanks?session_id={CHECKOUT_SESSION_ID}');
    expect(p.automatic_tax).toEqual({ enabled: false });
    const now = Date.now() / 1000;
    expect(p.expires_at - now).toBeGreaterThan(30 * 60);
    expect(p.expires_at - now).toBeLessThan(32 * 60);
    expect(await stock()).toEqual([22, 20, 11]);
    const order = await env.DB.prepare('SELECT * FROM orders').first<Record<string, unknown>>();
    expect(order).toMatchObject({ status: 'pending', stripe_session_id: res.body.sessionId, total_cents: 5800 });
  });

  it('pickup orders skip the address form', async () => {
    await checkout({ items: [{ id: 1, qty: 1 }], shippingOptionId: 2 });
    expect(stripe.created[0]!.shipping_address_collection).toBeUndefined();
    expect(stripe.created[0]!.shipping_options[0].shipping_rate_data.fixed_amount.amount).toBe(0);
  });

  it('returns a friendly 409 naming the short item', async () => {
    await setStock(1, 20, 12);
    const res = await checkout({ items: [{ id: 1, qty: 3 }], shippingOptionId: 1, zip: '62629' });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: 'short',
      error: "Sorry! Only 1 Cinnamon Buns (4 count) is left. We've updated your cart.",
      shortages: [{ productId: 1, available: 1, requested: 3 }],
    });
    expect(stripe.created).toHaveLength(0);
  });

  it('rejects junk input with a 400', async () => {
    expect((await checkout({ items: 'lots' })).status).toBe(400);
    expect((await call('/api/checkout', { method: 'POST', body: 'not json' })).status).toBe(400);
  });

  it('gives the stock back if Stripe is down', async () => {
    stripe.failCreate = true;
    const res = await checkout({ items: [{ id: 1, qty: 2 }], shippingOptionId: 1, zip: '62629' });
    expect(res.status).toBe(502);
    expect(await stock()).toEqual([24, 20, 12]);
    expect((await orderRow(1))!.status).toBe('cancelled');
  });

  it('checking out again (after pressing Back on Stripe) releases the earlier hold first', async () => {
    const first = await checkout({ items: [{ id: 1, qty: 5 }], shippingOptionId: 1, zip: '62629' });
    expect(await stock()).toEqual([19, 20, 12]);
    const second = await checkout({ items: [{ id: 1, qty: 2 }], shippingOptionId: 1, zip: '62629', previousSessionId: first.body.sessionId });
    expect(second.status).toBe(200);
    expect(await stock()).toEqual([22, 20, 12]);
    expect(stripe.sessions.get(first.body.sessionId)!.status).toBe('expired');
  });

  it('caps open checkouts per visitor', async () => {
    for (let i = 0; i < 3; i++) expect((await checkout({ items: [{ id: 1, qty: 1 }], shippingOptionId: 1, zip: '62629' }, '198.51.100.9')).status).toBe(200);
    expect((await checkout({ items: [{ id: 1, qty: 1 }], shippingOptionId: 1, zip: '62629' }, '198.51.100.9')).status).toBe(429);
    expect((await checkout({ items: [{ id: 1, qty: 1 }], shippingOptionId: 1, zip: '62629' }, '198.51.100.10')).status).toBe(200);
  });
});

describe('POST /api/checkout/cancel', () => {
  it('ends the Stripe session and frees the stock', async () => {
    const { body } = await checkout({ items: [{ id: 2, qty: 4 }], shippingOptionId: 1, zip: '62629' });
    expect(await stock()).toEqual([24, 16, 12]);
    const res = await call('/api/checkout/cancel', { method: 'POST', json: { sessionId: body.sessionId } });
    expect(res.body).toEqual({ ok: true, released: true });
    expect(await stock()).toEqual([24, 20, 12]);
  });

  it('does NOT free stock if the customer actually paid', async () => {
    const { body } = await checkout({ items: [{ id: 2, qty: 4 }], shippingOptionId: 1, zip: '62629' });
    stripe.pay(body.sessionId);
    const res = await call('/api/checkout/cancel', { method: 'POST', json: { sessionId: body.sessionId } });
    expect(res.body.released).toBe(false);
    expect(await stock()).toEqual([24, 16, 12]);
    expect((await orderRow(1))!.status).toBe('paid');
  });
});

describe('GET /api/order (thank-you page)', () => {
  it('confirms with Stripe directly if the webhook has not arrived yet', async () => {
    const { body } = await checkout({ items: [{ id: 1, qty: 2 }], shippingOptionId: 1, zip: '62629' });
    stripe.pay(body.sessionId, { name: 'Pat Baker' });
    const res = await call(`/api/order?session_id=${body.sessionId}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      orderNumber: '1001',
      status: 'paid',
      firstName: 'Pat',
      totalCents: 4000,
      shipTo: 'Chatham, IL',
      items: [{ name: 'Cinnamon Buns (4 count)', qty: 2, unitPriceCents: 1600 }],
    });
    expect(res.body.bakeDate).toMatch(/^Monday, /);
    expect(res.body.shipDate).toMatch(/^Tuesday, /);
    // No full street address on this page.
    expect(JSON.stringify(res.body)).not.toContain('1 Main St');
  });

  it('404s for unknown or malformed session ids', async () => {
    expect((await call('/api/order?session_id=cs_test_doesnotexist123')).status).toBe(404);
    expect((await call("/api/order?session_id=' OR 1=1")).status).toBe(404);
  });
});

describe('cleanup job (safety net when a webhook is missed)', () => {
  it('releases abandoned holds after expiry, and finalizes ones that were paid', async () => {
    const a = await checkout({ items: [{ id: 1, qty: 3 }], shippingOptionId: 1, zip: '62629' });
    const b = await checkout({ items: [{ id: 2, qty: 2 }], shippingOptionId: 1, zip: '62629' });
    stripe.pay(b.body.sessionId);
    expect(await stock()).toEqual([21, 18, 12]);

    // Not yet past expiry + grace: nothing happens.
    expect(await sweepStalePending(env.DB, stripe as never, Date.now() + 35 * 60_000)).toEqual({ released: 0, finalized: 0 });
    const later = Date.now() + 45 * 60_000;
    expect(await sweepStalePending(env.DB, stripe as never, later)).toEqual({ released: 1, finalized: 1 });
    expect(await stock()).toEqual([24, 18, 12]);
    expect((await orderRow(1))!.status).toBe('expired');
    expect((await orderRow(2))!.status).toBe('paid');
    expect(stripe.sessions.get(a.body.sessionId)!.status).toBe('expired');
  });
});
