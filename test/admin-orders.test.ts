import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { csvCell } from '../src/routes/admin-orders';
import { finalizePaidSession, reserveOrder } from '../src/lib/orders';
import { getSettings, saveSettings } from '../src/lib/settings';
import { startNewWeek } from '../src/lib/store';
import { adminClient, openWeek } from './helpers';

/** Creates a paid order the way a real checkout would. */
async function paidOrder(items: [number, number][], shippingOptionId = 1, who = { name: 'Pat Baker', email: 'pat@example.com' }) {
  const r = await reserveOrder(env.DB, { items: items.map(([id, qty]) => ({ id, qty })), shippingOptionId, zip: shippingOptionId === 1 ? '62563' : undefined });
  const session = {
    id: `cs_test_${'x'.repeat(20)}${r.orderId}`,
    client_reference_id: r.token,
    payment_status: 'paid',
    status: 'complete',
    payment_intent: `pi_${r.orderId}`,
    amount_total: r.totalCents,
    total_details: { amount_tax: 0 },
    customer_details: { individual_name: who.name, name: who.name, email: who.email, phone: '+12155550100' },
    collected_information: shippingOptionId === 1
      ? { shipping_details: { name: who.name, address: { line1: '12 Oak Ln', line2: 'Apt 2', city: 'Rochester', state: 'IL', postal_code: '62563' } } }
      : null,
  };
  await finalizePaidSession(env.DB, { refunds: { create: async () => ({}) } } as never, session as never);
  return r.orderId;
}

let a: ReturnType<typeof adminClient>;
beforeEach(async () => {
  await openWeek();
  a = adminClient();
  await a.login();
});
afterEach(() => vi.unstubAllGlobals());

describe('orders list and baking list', () => {
  it("lists this week's paid orders with address and items; hides abandoned checkouts", async () => {
    const id = await paidOrder([[1, 2], [3, 1]]);
    await reserveOrder(env.DB, { items: [{ id: 2, qty: 1 }], shippingOptionId: 1, zip: '62563' }); // still in checkout
    const res = await a.req('/admin/api/orders');
    expect(res.body.orders).toHaveLength(1);
    expect(res.body.inCheckout).toBe(1);
    expect(res.body.orders[0]).toMatchObject({
      id,
      number: String(1000 + id),
      status: 'paid',
      customer: { name: 'Pat Baker', email: 'pat@example.com' },
      address: { line1: '12 Oak Ln', line2: 'Apt 2', city: 'Rochester', state: 'IL', postal: '62563' },
      items: [{ name: 'Cinnamon Buns (4 count)', qty: 2 }, { name: 'Pretzel Rolls (full dozen)', qty: 1 }],
    });
  });

  it('baking list adds up every paid item for the week', async () => {
    await paidOrder([[1, 2], [2, 1]]);
    await paidOrder([[1, 3]], 2);
    const w = (await a.req('/admin/api/week')).body;
    expect(w.bakingList).toEqual([
      { name: 'Cinnamon Buns (4 count)', qty: 5 },
      { name: 'Pretzel Rolls (half dozen)', qty: 1 },
    ]);
    expect(w.totals).toMatchObject({ orders: 2, shipping: 1, pickup: 1 });
  });

  it("previous weeks stay viewable after Start New Week", async () => {
    await paidOrder([[1, 1]]);
    const oldWeek = (await getSettings(env.DB)).current_week;
    await startNewWeek(env.DB);
    expect((await a.req('/admin/api/orders')).body.orders).toHaveLength(0);
    const old = await a.req(`/admin/api/orders?week=${oldWeek}`);
    expect(old.body.orders).toHaveLength(1);
    expect(old.body.weeks).toContain(oldWeek);
  });
});

describe('status changes', () => {
  it('Paid → Baked → Shipped with tracking, and back if he taps by mistake', async () => {
    const id = await paidOrder([[1, 1]]);
    expect((await a.req(`/admin/api/orders/${id}`, { method: 'PATCH', json: { status: 'baked' } })).body.order.status).toBe('baked');
    const shipped = await a.req(`/admin/api/orders/${id}`, { method: 'PATCH', json: { status: 'shipped', trackingNumber: ' 9400 1000 0000 0000 0000 00 ' } });
    expect(shipped.body.order).toMatchObject({ status: 'shipped', trackingNumber: '9400 1000 0000 0000 0000 00' });
    expect(shipped.body.email).toBe('not_set_up'); // no RESEND_API_KEY in tests
    const back = await a.req(`/admin/api/orders/${id}`, { method: 'PATCH', json: { status: 'baked' } });
    expect(back.body.order.status).toBe('baked');
    const row = await env.DB.prepare('SELECT shipped_at, baked_at FROM orders WHERE id = ?').bind(id).first<{ shipped_at: number | null; baked_at: number }>();
    expect(row!.shipped_at).toBeNull();
    expect(row!.baked_at).toBeGreaterThan(0);
  });

  it('Mark all as baked only touches paid orders this week', async () => {
    const a1 = await paidOrder([[1, 1]]);
    const a2 = await paidOrder([[2, 1]]);
    await a.req(`/admin/api/orders/${a2}`, { method: 'PATCH', json: { status: 'shipped' } });
    const res = await a.req('/admin/api/orders/mark-baked', { method: 'POST' });
    expect(res.body.count).toBe(1);
    const st = async (id: number) => (await env.DB.prepare('SELECT status FROM orders WHERE id = ?').bind(id).first<{ status: string }>())!.status;
    expect(await st(a1)).toBe('baked');
    expect(await st(a2)).toBe('shipped');
  });

  it('rejects bad statuses and tracking numbers, and leaves refunded orders alone', async () => {
    const id = await paidOrder([[1, 1]]);
    expect((await a.req(`/admin/api/orders/${id}`, { method: 'PATCH', json: { status: 'pending' } })).status).toBe(400);
    expect((await a.req(`/admin/api/orders/${id}`, { method: 'PATCH', json: { trackingNumber: '<script>' } })).status).toBe(400);
    await env.DB.prepare("UPDATE orders SET status = 'refunded' WHERE id = ?").bind(id).run();
    expect((await a.req(`/admin/api/orders/${id}`, { method: 'PATCH', json: { status: 'shipped' } })).status).toBe(400);
    expect((await a.req('/admin/api/orders/99999', { method: 'PATCH', json: { status: 'baked' } })).status).toBe(404);
  });

  it('saves a private note', async () => {
    const id = await paidOrder([[1, 1]]);
    const res = await a.req(`/admin/api/orders/${id}`, { method: 'PATCH', json: { note: 'Extra icing please' } });
    expect(res.body.order.note).toBe('Extra icing please');
  });
});

describe('shipped email (Resend)', () => {
  it('sends once when marked shipped, with tracking link, if a key is set and it is switched on', async () => {
    const fetchSpy = vi.fn(async () => new Response('{"id":"em_1"}', { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    (env as { RESEND_API_KEY?: string }).RESEND_API_KEY = 're_test_key';
    try {
      const id = await paidOrder([[1, 2]]);
      const res = await a.req(`/admin/api/orders/${id}`, { method: 'PATCH', json: { status: 'shipped', trackingNumber: '9400111' } });
      expect(res.body.email).toBe('sent');
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe('https://api.resend.com/emails');
      const sent = JSON.parse(init.body as string);
      expect(sent.to).toEqual(['pat@example.com']);
      expect(sent.subject).toBe(`Your Golden Twist Bakery order #${1000 + id} is on its way!`);
      expect(sent.text).toContain('https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111');
      expect(sent.reply_to).toBe('hello@goldentwist.example');
      expect((init.headers as Record<string, string>)['Idempotency-Key']).toBe(`shipped-${id}`);

      // Back to baked and shipped again: no second email.
      await a.req(`/admin/api/orders/${id}`, { method: 'PATCH', json: { status: 'baked' } });
      const again = await a.req(`/admin/api/orders/${id}`, { method: 'PATCH', json: { status: 'shipped' } });
      expect(again.body.email).toBe('already_sent');
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      delete (env as { RESEND_API_KEY?: string }).RESEND_API_KEY;
    }
  });

  it('is skipped for pickup orders and when switched off; a failure never blocks shipping', async () => {
    const fetchSpy = vi.fn(async () => new Response('nope', { status: 500 }));
    vi.stubGlobal('fetch', fetchSpy);
    (env as { RESEND_API_KEY?: string }).RESEND_API_KEY = 're_test_key';
    try {
      const pickup = await paidOrder([[1, 1]], 2);
      expect((await a.req(`/admin/api/orders/${pickup}`, { method: 'PATCH', json: { status: 'shipped' } })).body.email).toBe('pickup');
      const failed = await paidOrder([[1, 1]]);
      const res = await a.req(`/admin/api/orders/${failed}`, { method: 'PATCH', json: { status: 'shipped' } });
      expect(res.body.email).toBe('failed');
      expect(res.body.order.status).toBe('shipped');
      await saveSettings(env.DB, { shipped_email_enabled: false });
      const off = await paidOrder([[1, 1]]);
      expect((await a.req(`/admin/api/orders/${off}`, { method: 'PATCH', json: { status: 'shipped' } })).body.email).toBe('off');
    } finally {
      delete (env as { RESEND_API_KEY?: string }).RESEND_API_KEY;
    }
  });
});

describe('CSV export', () => {
  it('downloads a spreadsheet of the week', async () => {
    await paidOrder([[1, 2]], 1, { name: 'Pat "PJ" Baker', email: 'pat@example.com' });
    const res = await a.req('/admin/api/orders.csv');
    expect(res.headers.get('content-type')).toContain('text/csv');
    expect(res.headers.get('content-disposition')).toMatch(/attachment; filename="goldentwist-orders-week-\d+\.csv"/);
    const text = await res.res.text();
    const lines = text.replace(/^﻿/, '').trim().split('\r\n');
    expect(lines[0]).toMatch(/^Order,Status,Paid on,Name,Email,Phone,Method/);
    expect(lines[1]).toContain('"Pat ""PJ"" Baker"');
    expect(lines[1]).toContain('2 x Cinnamon Buns (4 count)');
    expect(lines[1]).toContain('32.00,8.00,0.00,40.00');
  });

  it('neutralizes spreadsheet formulas in customer-entered text', () => {
    expect(csvCell('=HYPERLINK("http://evil")')).toBe(`"'=HYPERLINK(""http://evil"")"`);
    expect(csvCell('+1 215 555')).toBe("'+1 215 555");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('Normal')).toBe('Normal');
  });

  it('needs a login', async () => {
    const res = await adminClient('192.0.2.77').req('/admin/api/orders.csv');
    expect(res.status).toBe(401);
  });
});

describe('settings', () => {
  it('reads and saves settings with validation', async () => {
    const got = (await a.req('/admin/api/settings')).body;
    expect(got.settings).toMatchObject({ cutoff_day: 6, cutoff_time: '23:59', reopen_day: 2, auto_reset: false, allowed_states: [] });
    expect(got.settings.admin_password_hash).toBeUndefined();
    expect(got.shipping).toHaveLength(2);
    expect(got.states).toHaveLength(51);

    const ok = await a.req('/admin/api/settings', { method: 'PUT', json: { cutoff_day: 5, cutoff_time: '20:00', auto_reset: true, allowed_states: ['il', 'MO', 'IL'] } });
    expect(ok.status).toBe(200);
    const s = await getSettings(env.DB);
    expect(s).toMatchObject({ cutoff_day: 5, cutoff_time: '20:00', auto_reset: true, allowed_states: ['IL', 'MO'] });
  });

  it('refuses bad values and anything not editable (like the password hash or week number)', async () => {
    const bad: Record<string, unknown>[] = [
      { cutoff_day: 7 }, { cutoff_time: '25:00' }, { contact_email: 'not-an-email' }, { allowed_states: ['ZZ'] },
      { admin_password_hash: 'pbkdf2$...' }, { current_week: 99 }, { week_started_at: 0 }, { auto_reset: 'yes' },
      { cutoff_day: 2, cutoff_time: '18:00' }, // same as reopen
    ];
    for (const b of bad) expect((await a.req('/admin/api/settings', { method: 'PUT', json: b })).status, JSON.stringify(b)).toBe(400);
  });

  it('changes show up on the public site', async () => {
    await a.req('/admin/api/settings', { method: 'PUT', json: { about_text: '## New story\nHello!', contact_email: 'hi@goldentwist.example', cutoff_day: 5, cutoff_time: '20:00' } });
    const { call } = await import('./helpers');
    expect((await call('/api/content')).body).toMatchObject({ about: '## New story\nHello!', store: { contactEmail: 'hi@goldentwist.example' } });
    expect((await call('/api/store')).body.status.cutoffLabel).toBe('Friday 8:00 PM');
  });

  it('shipping options: add, edit, and keep at least one', async () => {
    expect((await a.req('/admin/api/shipping', { method: 'POST', json: { label: 'UPS Ground', priceCents: 1200, kind: 'ship', enabled: true, sortOrder: 3 } })).status).toBe(200);
    const edit = await a.req('/admin/api/shipping/1', { method: 'PUT', json: { label: 'USPS Priority Mail', description: 'Fast', priceCents: 1695, kind: 'ship', enabled: true, sortOrder: 1 } });
    expect(edit.status).toBe(200);
    expect((await env.DB.prepare('SELECT price_cents FROM shipping_options WHERE id = 1').first<{ price_cents: number }>())!.price_cents).toBe(1695);
    expect((await a.req('/admin/api/shipping', { method: 'POST', json: { label: '', priceCents: 1, kind: 'ship' } })).status).toBe(400);
    expect((await a.req('/admin/api/shipping', { method: 'POST', json: { label: 'Drone', priceCents: 1, kind: 'air' } })).status).toBe(400);
    await a.req('/admin/api/shipping/2', { method: 'DELETE' });
    await a.req('/admin/api/shipping/3', { method: 'DELETE' });
    expect((await a.req('/admin/api/shipping/1', { method: 'DELETE' })).status).toBe(400);
  });

  it('warns when every shipping option is turned off', async () => {
    await a.req('/admin/api/shipping/2', { method: 'PUT', json: { label: 'Pickup', priceCents: 0, kind: 'pickup', enabled: false } });
    const res = await a.req('/admin/api/shipping/1', { method: 'PUT', json: { label: 'USPS', priceCents: 1500, kind: 'ship', enabled: false } });
    expect(res.body.warning).toContain('can’t check out');
  });
});
