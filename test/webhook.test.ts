import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { saveSettings } from '../src/lib/settings';
import { startNewWeek } from '../src/lib/store';
import { call, openWeek, orderRow, resetStripe, sendWebhook, setStock, stock, useFakeStripe } from './helpers';

let stripe: ReturnType<typeof useFakeStripe>;
beforeEach(async () => {
  await openWeek();
  stripe = useFakeStripe();
});
afterEach(resetStripe);

async function startCheckout(items: { id: number; qty: number }[], shippingOptionId = 1) {
  const res = await call('/api/checkout', { method: 'POST', json: { items, shippingOptionId, zip: shippingOptionId === 1 ? '62629' : undefined } });
  expect(res.status).toBe(200);
  return res.body.sessionId as string;
}

describe('webhook signature', () => {
  it('rejects a missing or wrong signature and changes nothing', async () => {
    const id = await startCheckout([{ id: 1, qty: 2 }]);
    const session = stripe.pay(id);
    const noSig = await call('/api/stripe/webhook', {
      method: 'POST',
      body: JSON.stringify({ id: 'evt_x', type: 'checkout.session.completed', data: { object: session } }),
    });
    expect(noSig.status).toBe(400);
    const wrong = await sendWebhook('checkout.session.completed', session, { secret: 'whsec_attacker' });
    expect(wrong.status).toBe(400);
    expect((await orderRow(1))!.status).toBe('pending');
    const events = await env.DB.prepare('SELECT COUNT(*) AS n FROM processed_events').first<{ n: number }>();
    expect(events!.n).toBe(0);
  });
});

describe('checkout.session.completed', () => {
  it('marks the order paid with customer and shipping details', async () => {
    const id = await startCheckout([{ id: 1, qty: 2 }]);
    const res = await sendWebhook('checkout.session.completed', stripe.pay(id, { name: 'Pat Baker' }));
    expect(res.status).toBe(200);
    expect(await orderRow(1)).toMatchObject({
      status: 'paid',
      customer_name: 'Pat Baker',
      customer_email: 'pat@example.com',
      customer_phone: '+12155550123',
      ship_line1: '1 Main St',
      ship_city: 'Chatham',
      ship_state: 'IL',
      ship_postal: '62629',
      total_cents: 4000,
      stripe_payment_intent: expect.stringMatching(/^pi_/),
    });
    expect(await stock()).toEqual([22, 20, 12]); // stock stays taken
  });

  it('is idempotent: the same event twice does nothing the second time', async () => {
    const id = await startCheckout([{ id: 1, qty: 2 }]);
    const session = stripe.pay(id);
    const first = await sendWebhook('checkout.session.completed', session, { id: 'evt_dupe' });
    const second = await sendWebhook('checkout.session.completed', session, { id: 'evt_dupe' });
    expect(first.body).toEqual({ received: true });
    expect(second.body).toEqual({ received: true, duplicate: true });
    expect((await orderRow(1))!.status).toBe('paid');
    expect(await stock()).toEqual([22, 20, 12]);
  });

  it('a different event for an already-paid order changes nothing', async () => {
    const id = await startCheckout([{ id: 1, qty: 2 }]);
    const session = stripe.pay(id);
    await sendWebhook('checkout.session.completed', session);
    await env.DB.prepare("UPDATE orders SET status = 'shipped' WHERE id = 1").run();
    await sendWebhook('checkout.session.completed', session);
    expect((await orderRow(1))!.status).toBe('shipped');
  });

  it('payment that lands after the hold expired re-takes the stock if available', async () => {
    const id = await startCheckout([{ id: 1, qty: 2 }]);
    await sendWebhook('checkout.session.expired', { ...stripe.sessions.get(id), status: 'expired' });
    expect(await stock()).toEqual([24, 20, 12]);
    await sendWebhook('checkout.session.completed', stripe.pay(id));
    const o = await orderRow(1);
    expect(o!.status).toBe('paid');
    expect(o!.admin_note).toContain('Stock was taken again');
    expect(await stock()).toEqual([22, 20, 12]);
  });

  it('…and if the stock is gone, keeps the paid order but flags it for the owner', async () => {
    const id = await startCheckout([{ id: 1, qty: 2 }]);
    await sendWebhook('checkout.session.expired', { ...stripe.sessions.get(id), status: 'expired' });
    await setStock(0, 20, 12);
    await sendWebhook('checkout.session.completed', stripe.pay(id));
    const o = await orderRow(1);
    expect(o!.status).toBe('paid');
    expect(o!.admin_note).toMatch(/^ATTENTION/);
    expect(await stock()).toEqual([0, 20, 12]);
  });

  it('auto-refunds an address outside the allowed states and returns the stock', async () => {
    await saveSettings(env.DB, { allowed_states: ['IL'] });
    const res = await call('/api/checkout', { method: 'POST', json: { items: [{ id: 1, qty: 2 }], shippingOptionId: 1, state: 'IL', zip: '62629' } });
    // Customer picked IL in our cart but typed a California address on Stripe's page.
    await sendWebhook('checkout.session.completed', stripe.pay(res.body.sessionId, { state: 'CA' }));
    expect(stripe.refundCalls).toHaveLength(1);
    expect(stripe.refundCalls[0]!.payment_intent).toMatch(/^pi_/);
    const o = await orderRow(1);
    expect(o!.status).toBe('refunded');
    expect(o!.admin_note).toContain("don't ship to CA");
    expect(await stock()).toEqual([24, 20, 12]);
  });

  it('does not refund anything when all states are allowed (the default)', async () => {
    const id = await startCheckout([{ id: 1, qty: 1 }]);
    await sendWebhook('checkout.session.completed', stripe.pay(id, { state: 'CA' }));
    expect(stripe.refundCalls).toHaveLength(0);
    expect((await orderRow(1))!.status).toBe('paid');
  });
});

describe('checkout.session.expired', () => {
  it('releases the hold, once, even if delivered twice with different event ids', async () => {
    const id = await startCheckout([{ id: 2, qty: 5 }, { id: 3, qty: 2 }]);
    expect(await stock()).toEqual([24, 15, 10]);
    const s = { ...stripe.sessions.get(id), status: 'expired' };
    await sendWebhook('checkout.session.expired', s);
    await sendWebhook('checkout.session.expired', s);
    expect(await stock()).toEqual([24, 20, 12]);
    expect((await orderRow(1))!.status).toBe('expired');
  });

  it('does not release stock for an order that was paid', async () => {
    const id = await startCheckout([{ id: 2, qty: 5 }]);
    await sendWebhook('checkout.session.completed', stripe.pay(id));
    await sendWebhook('checkout.session.expired', stripe.sessions.get(id));
    expect(await stock()).toEqual([24, 15, 12]);
    expect((await orderRow(1))!.status).toBe('paid');
  });

  it("an old week's expiry doesn't add stock to the new week", async () => {
    const id = await startCheckout([{ id: 1, qty: 4 }]);
    await startNewWeek(env.DB);
    await sendWebhook('checkout.session.expired', { ...stripe.sessions.get(id), status: 'expired' });
    expect(await stock()).toEqual([24, 20, 12]);
  });
});

describe('charge.refunded', () => {
  it('marks a fully refunded order as refunded (without restocking)', async () => {
    const id = await startCheckout([{ id: 1, qty: 2 }]);
    const s = stripe.pay(id);
    await sendWebhook('checkout.session.completed', s);
    await sendWebhook('charge.refunded', { id: 'ch_1', object: 'charge', payment_intent: s.payment_intent, amount: 4700, amount_refunded: 4700, refunded: true });
    expect((await orderRow(1))!.status).toBe('refunded');
    expect(await stock()).toEqual([22, 20, 12]);
  });

  it('notes a partial refund but keeps the order active', async () => {
    const id = await startCheckout([{ id: 1, qty: 2 }]);
    const s = stripe.pay(id);
    await sendWebhook('checkout.session.completed', s);
    await sendWebhook('charge.refunded', { id: 'ch_1', object: 'charge', payment_intent: s.payment_intent, amount: 4700, amount_refunded: 1000, refunded: false });
    const o = await orderRow(1);
    expect(o!.status).toBe('paid');
    expect(o!.admin_note).toContain('Partly refunded in Stripe: $10.00');
  });
});

it('ignores event types we do not use, but still says 200', async () => {
  const res = await sendWebhook('customer.created', { id: 'cus_1' });
  expect(res.status).toBe(200);
});
