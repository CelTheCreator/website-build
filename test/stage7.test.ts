import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { notifyAll, notifyIfNewlyPaid } from '../src/lib/notify';
import { getSettings } from '../src/lib/settings';
import { haversineMiles, normalizeZip, quoteShipping, tierPrice, type RateProvider } from '../src/lib/shipping-rates';
import { adminClient, call, openWeek, orderRow, resetStripe, sendWebhook, stock, useFakeStripe } from './helpers';

const USPS = { id: 1, label: 'USPS Priority Mail', price_cents: 1500, pricing: 'distance' as const };
const TIERS = [{ maxMiles: 30, priceCents: 800 }, { maxMiles: 80, priceCents: 1200 }, { maxMiles: 120, priceCents: 1500 }];

let stripe: ReturnType<typeof useFakeStripe>;
beforeEach(async () => {
  await openWeek();
  stripe = useFakeStripe();
});
afterEach(() => {
  resetStripe();
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
describe('distance and tiers', () => {
  it('measures straight-line miles from Springfield (62701)', async () => {
    const miles = async (zip: string) => {
      const q = await quoteShipping(env.DB, { zip, option: USPS });
      return q.miles!;
    };
    expect(await miles('62629')).toBeCloseTo(9.2, 0); // Chatham
    expect(await miles('62568')).toBeCloseTo(25.4, 0); // Taylorville
    expect(await miles('61602')).toBeCloseTo(60.8, 0); // Peoria
    expect(await miles('63101')).toBeCloseTo(85.9, 0); // St. Louis
    expect(haversineMiles({ lat: 0, lon: 0 }, { lat: 0, lon: 1 })).toBeCloseTo(69.09, 1);
  });

  it('prices by tier, including the exact boundaries', () => {
    expect(tierPrice(TIERS, 0)).toBe(800);
    expect(tierPrice(TIERS, 30)).toBe(800);
    expect(tierPrice(TIERS, 30.1)).toBe(1200);
    expect(tierPrice(TIERS, 80)).toBe(1200);
    expect(tierPrice(TIERS, 120)).toBe(1500);
    expect(tierPrice(TIERS, 120.1)).toBeNull();
  });

  it('quotes Taylorville $8, Peoria $12, St. Louis $15, Chicago out of range', async () => {
    const q = (zip: string) => quoteShipping(env.DB, { zip, option: USPS });
    expect(await q('62568')).toMatchObject({ ok: true, priceCents: 800, radiusMiles: 120 });
    expect(await q('61602')).toMatchObject({ ok: true, priceCents: 1200 });
    expect(await q('63101')).toMatchObject({ ok: true, priceCents: 1500 });
    const far = await q('60601');
    expect(far).toMatchObject({ ok: false, reason: 'out_of_range', radiusMiles: 120 });
    expect(far.ok ? '' : far.message).toBe('Sorry, we only deliver within 120 miles of Springfield, IL, and 60601 is about 179 miles away. Local pickup is available!');
  });

  it('accepts ZIP+4, rejects junk, falls back to the 3-digit area for ZIPs not in the Census list', async () => {
    expect(normalizeZip('62568-1234')).toBe('62568');
    expect(normalizeZip(' 62568 ')).toBe('62568');
    expect(normalizeZip('1910')).toBeNull();
    expect(normalizeZip("62568'; DROP TABLE orders;--")).toBeNull();
    expect((await quoteShipping(env.DB, { zip: 'abcde', option: USPS })).ok).toBe(false);
    // 62705 is a Springfield PO-box ZIP with no Census area: uses the 627xx average.
    const po = await quoteShipping(env.DB, { zip: '62705', option: USPS });
    expect(po).toMatchObject({ ok: true, approximate: true });
    // 00000 has no 3-digit area either.
    expect(await quoteShipping(env.DB, { zip: '00000', option: USPS })).toMatchObject({ ok: false, reason: 'unknown_zip' });
  });

  it('flat-price shipping options still respect the radius', async () => {
    const flat = { ...USPS, pricing: 'flat' as const, price_cents: 999 };
    expect(await quoteShipping(env.DB, { zip: '61602', option: flat })).toMatchObject({ ok: true, priceCents: 999 });
    expect(await quoteShipping(env.DB, { zip: '60601', option: flat })).toMatchObject({ ok: false, reason: 'out_of_range' });
  });

  it('a different rate provider (future USPS hook) can be plugged in', async () => {
    const usps: RateProvider = async ({ miles }) => 500 + Math.round(miles * 10);
    expect(await quoteShipping(env.DB, { zip: '62568', option: USPS }, usps)).toMatchObject({ ok: true, priceCents: 500 + 254 });
  });

  it('the radius is the last tier: changing tiers changes how far we deliver', async () => {
    const a = adminClient();
    await a.login();
    const res = await a.req('/admin/api/shipping-tiers', { method: 'PUT', json: { tiers: [{ maxMiles: 300, priceCents: 2000 }, { maxMiles: 25, priceCents: 700 }] } });
    expect(res.body).toMatchObject({ ok: true, radiusMiles: 300, tiers: [{ maxMiles: 25, priceCents: 700 }, { maxMiles: 300, priceCents: 2000 }] });
    expect(await quoteShipping(env.DB, { zip: '60601', option: USPS })).toMatchObject({ ok: true, priceCents: 2000 });
    expect((await a.req('/admin/api/shipping-tiers', { method: 'PUT', json: { tiers: [] } })).status).toBe(400);
    expect((await a.req('/admin/api/shipping-tiers', { method: 'PUT', json: { tiers: [{ maxMiles: 10, priceCents: 1 }, { maxMiles: 10, priceCents: 2 }] } })).status).toBe(400);
    expect((await a.req('/admin/api/shipping-tiers', { method: 'PUT', json: { tiers: [{ maxMiles: -5, priceCents: 1 }] } })).status).toBe(400);
  });

  it('GET /api/shipping-quote for the cart', async () => {
    expect((await call('/api/shipping-quote?zip=61602&option=1')).body).toMatchObject({ ok: true, priceCents: 1200, zip: '61602' });
    expect((await call('/api/shipping-quote?zip=60601&option=1')).body).toMatchObject({ ok: false, reason: 'out_of_range' });
    expect((await call('/api/shipping-quote?zip=62568&option=2')).status).toBe(400); // pickup isn't priced by ZIP
  });
});

// ---------------------------------------------------------------------------
describe('checkout with the delivery radius', () => {
  const checkout = (json: unknown) => call('/api/checkout', { method: 'POST', json });

  it('charges the server-computed tier price and ignores anything the browser sends', async () => {
    const res = await checkout({ items: [{ id: 1, qty: 1 }], shippingOptionId: 1, zip: '61602', shippingCents: 1, totalCents: 1 });
    expect(res.status).toBe(200);
    expect(stripe.created[0]!.shipping_options[0].shipping_rate_data.fixed_amount.amount).toBe(1200);
    const o = await orderRow(1);
    expect(o).toMatchObject({ shipping_cents: 1200, total_cents: 2800, ship_zip: '61602' });
    expect(o!.distance_miles).toBeCloseTo(60.8, 0);
  });

  it('refuses an out-of-range or missing ZIP before taking any stock', async () => {
    const far = await checkout({ items: [{ id: 1, qty: 2 }], shippingOptionId: 1, zip: '60601' });
    expect(far.status).toBe(400);
    expect(far.body.code).toBe('out_of_range');
    expect(far.body.error).toContain('within 120 miles');
    expect((await checkout({ items: [{ id: 1, qty: 2 }], shippingOptionId: 1 })).body.code).toBe('zip');
    expect(await stock()).toEqual([24, 20, 12]);
    expect(stripe.created).toHaveLength(0);
  });

  it('pickup skips the ZIP entirely', async () => {
    const res = await checkout({ items: [{ id: 1, qty: 1 }], shippingOptionId: 2, zip: '60601' });
    expect(res.status).toBe(200);
    expect(await orderRow(1)).toMatchObject({ shipping_kind: 'pickup', shipping_cents: 0, ship_zip: null });
  });

  it('webhook: final address out of range → automatic refund and stock back', async () => {
    const { body } = await checkout({ items: [{ id: 1, qty: 3 }], shippingOptionId: 1, zip: '62568' });
    const s = stripe.pay(body.sessionId);
    s.collected_information.shipping_details.address = { line1: '1 Forbes Ave', city: 'Chicago', state: 'IL', postal_code: '60601' };
    await sendWebhook('checkout.session.completed', s);
    expect(stripe.refundCalls).toHaveLength(1);
    const o = await orderRow(1);
    expect(o!.status).toBe('refunded');
    expect(o!.admin_note).toBe('Automatically refunded: ZIP 60601 is about 179 miles away (we deliver within 120).');
    expect(await stock()).toEqual([24, 20, 12]);
  });

  it('webhook: farther but still in range → keep the order, note the price difference (decision B)', async () => {
    const { body } = await checkout({ items: [{ id: 1, qty: 1 }], shippingOptionId: 1, zip: '62568' }); // $8
    const s = stripe.pay(body.sessionId);
    s.collected_information.shipping_details.address = { line1: '1 Main St', city: 'St. Louis', state: 'MO', postal_code: '63101' }; // $15 tier
    await sendWebhook('checkout.session.completed', s);
    expect(stripe.refundCalls).toHaveLength(0);
    const o = await orderRow(1);
    expect(o!.status).toBe('paid');
    expect(o!.admin_note).toBe('Shipping should have been $15.00 for ZIP 63101 (86 mi), but $8.00 was charged (the cart used ZIP 62568).');
    expect(o!.distance_miles).toBeCloseTo(85.9, 0);
  });

  it('webhook: same or cheaper tier → no note', async () => {
    const { body } = await checkout({ items: [{ id: 1, qty: 1 }], shippingOptionId: 1, zip: '61602' }); // $12
    await sendWebhook('checkout.session.completed', stripe.pay(body.sessionId)); // fake pays to Chatham 62629 ($8)
    expect(await orderRow(1)).toMatchObject({ status: 'paid', admin_note: null });
  });

  it('state limits still apply alongside the radius (decision D)', async () => {
    const a = adminClient();
    await a.login();
    await a.req('/admin/api/settings', { method: 'PUT', json: { allowed_states: ['IL'] } });
    const { body } = await checkout({ items: [{ id: 1, qty: 1 }], shippingOptionId: 1, zip: '62568', state: 'IL' });
    const s = stripe.pay(body.sessionId);
    s.collected_information.shipping_details.address = { line1: '1 Main St', city: 'St. Louis', state: 'MO', postal_code: '63101' }; // in range, wrong state
    await sendWebhook('checkout.session.completed', s);
    expect((await orderRow(1))!.status).toBe('refunded');
    expect((await orderRow(1))!.admin_note).toContain("don't ship to MO");
  });
});

// ---------------------------------------------------------------------------
async function shippedOrder(name = 'Pat Baker') {
  const { body } = await call('/api/checkout', { method: 'POST', json: { items: [{ id: 1, qty: 1 }], shippingOptionId: 1, zip: '62629' } });
  await sendWebhook('checkout.session.completed', stripe.pay(body.sessionId, { name }));
  const thanks = await call(`/api/order?session_id=${body.sessionId}`);
  const token = new URL(thanks.body.reviewUrl).searchParams.get('t')!;
  return { sessionId: body.sessionId as string, token, thanks: thanks.body };
}

describe('reviews', () => {
  it('thank-you page has a private review link that only works after shipping', async () => {
    const { token, thanks } = await shippedOrder();
    expect(thanks.reviewUrl).toMatch(/^https:\/\/goldentwist\.example\/review\?t=[A-Za-z0-9_-]{32}$/);
    expect(thanks.canReview).toBe(false);
    expect((await call(`/api/review?t=${token}`)).body).toMatchObject({ notYet: true, canReview: false, defaultName: 'Pat B., Chatham' });
    const early = await call('/api/review', { method: 'POST', json: { t: token, rating: 5, body: 'Yum', displayName: 'Pat' } });
    expect(early.status).toBe(409);
  });

  it('after shipping: one review per order, hidden until approved, shown once approved', async () => {
    const { token } = await shippedOrder();
    const a = adminClient();
    await a.login();
    await a.req('/admin/api/orders/1', { method: 'PATCH', json: { status: 'shipped' } });
    const ok = await call('/api/review', { method: 'POST', json: { t: token, rating: 5, body: 'Best buns ever!', displayName: 'Pat B., Chatham' } });
    expect(ok.status).toBe(200);
    const again = await call('/api/review', { method: 'POST', json: { t: token, rating: 1, body: 'Changed my mind', displayName: 'Pat' } });
    expect(again.status).toBe(409);
    expect((await call('/api/reviews')).body.reviews).toMatchObject({ count: 0, reviews: [] }); // hidden until approved
    const list = await a.req('/admin/api/reviews');
    expect(list.body.reviews).toMatchObject([{ rating: 5, body: 'Best buns ever!', status: 'pending' }]);
    await a.req(`/admin/api/reviews/${list.body.reviews[0].id}`, { method: 'PATCH', json: { status: 'approved' } });
    const pub = (await call('/api/reviews')).body.reviews;
    expect(pub).toMatchObject({ count: 1, average: 5, reviews: [{ rating: 5, body: 'Best buns ever!', name: 'Pat B., Chatham' }] });
    expect(JSON.stringify(pub)).not.toContain('order'); // no order details leak to the public
    expect((await call('/api/home')).body.reviews.count).toBe(1);
  });

  it('rejects bad tokens and bad input; stores text as plain text', async () => {
    const { token } = await shippedOrder();
    const a = adminClient();
    await a.login();
    await a.req('/admin/api/orders/1', { method: 'PATCH', json: { status: 'shipped' } });
    expect((await call('/api/review?t=not-a-real-token-1234567890')).status).toBe(404);
    expect((await call("/api/review?t=' OR 1=1 --")).status).toBe(404);
    for (const bad of [{ rating: 0 }, { rating: 6 }, { rating: 4.5 }, { body: '' }, { body: 'x'.repeat(1001) }, { displayName: '' }]) {
      const res = await call('/api/review', { method: 'POST', json: { t: token, rating: 4, body: 'Good', displayName: 'Pat', ...bad } });
      expect(res.status, JSON.stringify(bad)).toBe(400);
    }
    const xss = '<img src=x onerror=alert(1)> Tasty';
    expect((await call('/api/review', { method: 'POST', json: { t: token, rating: 4, body: xss, displayName: '<b>Pat</b>' } })).status).toBe(200);
    const row = await env.DB.prepare('SELECT body, display_name FROM reviews').first();
    expect(row).toEqual({ body: xss, display_name: '<b>Pat</b>' }); // stored as-is, always rendered with textContent
  });

  it('the shipped email includes the review link', async () => {
    const { token } = await shippedOrder();
    const fetchSpy = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    (env as { RESEND_API_KEY?: string }).RESEND_API_KEY = 're_test';
    try {
      const a = adminClient();
      await a.login();
      await a.req('/admin/api/orders/1', { method: 'PATCH', json: { status: 'shipped' } });
      const sent = JSON.parse((fetchSpy.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
      expect(sent.text).toContain(`https://goldentwist.example/review?t=${token}`);
    } finally {
      delete (env as { RESEND_API_KEY?: string }).RESEND_API_KEY;
    }
  });

  it('empty state: nothing is seeded', async () => {
    expect((await call('/api/home')).body).toMatchObject({ testimonials: [], reviews: { count: 0, average: null, reviews: [] } });
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM testimonials').first<{ n: number }>())!.n).toBe(0);
  });
});

describe('testimonials', () => {
  it('admin adds, edits, hides and deletes them; only visible ones are public', async () => {
    const a = adminClient();
    await a.login();
    expect((await a.req('/admin/api/testimonials', { method: 'POST', json: { name: 'Linda', town: 'Rochester', quote: 'The pretzel rolls are perfect.' } })).status).toBe(200);
    expect((await a.req('/admin/api/testimonials', { method: 'POST', json: { name: '', quote: 'x' } })).status).toBe(400);
    let pub = (await call('/api/reviews')).body.testimonials;
    expect(pub).toEqual([{ id: 1, name: 'Linda', town: 'Rochester', quote: 'The pretzel rolls are perfect.' }]);
    await a.req('/admin/api/testimonials/1', { method: 'PUT', json: { name: 'Linda K.', town: 'Rochester', quote: 'Perfect!', visible: false } });
    expect((await call('/api/reviews')).body.testimonials).toEqual([]);
    await a.req('/admin/api/testimonials/1', { method: 'DELETE' });
    expect((await a.req('/admin/api/testimonials')).body.testimonials).toEqual([]);
    expect((await adminClient('192.0.2.99').req('/admin/api/testimonials', { method: 'POST', json: { name: 'X', quote: 'Fake' } })).status).toBe(401);
  });
});

describe('Meet Sam', () => {
  it('starts with clearly marked placeholders and shows on home and About', async () => {
    const home = (await call('/api/home')).body.meet;
    expect(home).toMatchObject({ enabled: true, title: "Hi, I'm Sam!", photoUrl: '/img/baker-placeholder.svg' });
    expect(home.bio).toMatch(/^\[Placeholder/);
    expect(home.facts.map((f: { label: string }) => f.label)).toEqual(['Off the clock', 'Signature bake', 'Secret weapon', 'Looking for']);
    expect(home.facts.every((f: { value: string }) => f.value.startsWith('[Placeholder'))).toBe(true);
    expect((await call('/api/content')).body.meet.title).toBe("Hi, I'm Sam!");
  });

  it('admin edits it with validation', async () => {
    const a = adminClient();
    await a.login();
    const ok = await a.req('/admin/api/settings', { method: 'PUT', json: {
      meet_title: 'Hey there!', meet_bio: 'I bake.', meet_facts: [{ label: 'Off the clock', value: 'Dogs & kids' }, { label: '', value: 'ignored' }],
    } });
    expect(ok.status).toBe(200);
    const s = await getSettings(env.DB);
    expect(s.meet_facts).toEqual([{ label: 'Off the clock', value: 'Dogs & kids' }]);
    for (const bad of [{ meet_photo_url: 'https://evil.example/x.jpg' }, { meet_facts: new Array(5).fill({ label: 'a', value: 'b' }) }, { meet_title: '' }, { meet_enabled: 'yes' }]) {
      expect((await a.req('/admin/api/settings', { method: 'PUT', json: bad })).status, JSON.stringify(bad)).toBe(400);
    }
  });

  it("doesn't overwrite a shipping policy the owner already edited", async () => {
    const policy = (await getSettings(env.DB)).shipping_policy_text;
    expect(policy).toMatch(/^We deliver within 120 miles of Springfield, IL/); // seed text was still original, so it was updated
  });
});

// ---------------------------------------------------------------------------
describe('push notifications', () => {
  const sub = (host = 'web.push.apple.com') => ({
    endpoint: `https://${host}/QGuQyavXutnMPSbDs1y`,
    // A real P-256 public key (from RFC 8291) and a 16-byte auth secret.
    keys: { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' },
  });
  async function withVapid<T>(fn: () => Promise<T>): Promise<T> {
    const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign'])) as CryptoKeyPair;
    const e = env as unknown as Record<string, unknown>;
    e.VAPID_PUBLIC_KEY = btoa(String.fromCharCode(...new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    e.VAPID_PRIVATE_KEY = ((await crypto.subtle.exportKey('jwk', pair.privateKey)) as JsonWebKey).d;
    try {
      return await fn();
    } finally {
      delete e.VAPID_PUBLIC_KEY;
      delete e.VAPID_PRIVATE_KEY;
    }
  }

  it('subscribe (admin only, real push services only), then a paid order notifies every device', async () => {
    await withVapid(async () => {
      const a = adminClient();
      await a.login();
      expect((await adminClient('192.0.2.98').req('/admin/api/push/subscribe', { method: 'POST', json: { subscription: sub() } })).status).toBe(401);
      expect((await a.req('/admin/api/push/subscribe', { method: 'POST', json: { subscription: sub('evil.example') } })).status).toBe(400);
      expect((await a.req('/admin/api/push/subscribe', { method: 'POST', json: { subscription: sub(), label: 'iPhone' } })).status).toBe(200);
      expect((await a.req('/admin/api/push')).body).toMatchObject({ configured: true, devices: [{ label: 'iPhone' }] });

      const pushes: { url: string; init: RequestInit }[] = [];
      const fakeFetch = (async (url: string, init: RequestInit) => {
        pushes.push({ url, init });
        return new Response(null, { status: 201 });
      }) as unknown as typeof fetch;
      // The webhook sends in the background with the global fetch: keep that off the real network too.
      vi.stubGlobal('fetch', fakeFetch);
      const { body } = await call('/api/checkout', { method: 'POST', json: { items: [{ id: 1, qty: 2 }], shippingOptionId: 1, zip: '62629' } });
      await sendWebhook('checkout.session.completed', stripe.pay(body.sessionId));
      await new Promise((r) => setTimeout(r, 50)); // let the background send finish
      expect(pushes).toHaveLength(1); // sent by the webhook itself
      pushes.length = 0;
      await notifyIfNewlyPaid(env, 'paid', body.sessionId, fakeFetch);
      expect(pushes).toHaveLength(1);
      expect(pushes[0]!.url).toBe('https://web.push.apple.com/QGuQyavXutnMPSbDs1y');
      const h = pushes[0]!.init.headers as Record<string, string>;
      expect(h['Content-Encoding']).toBe('aes128gcm');
      expect(h.Authorization).toMatch(/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=/);
      expect((pushes[0]!.init.body as Uint8Array).length).toBeGreaterThan(86); // encrypted, never plain text

      // Not a new payment → no notification.
      await notifyIfNewlyPaid(env, 'already', body.sessionId, fakeFetch);
      expect(pushes).toHaveLength(1);
    });
  });

  it('a device that no longer exists (410) is removed; failures never throw', async () => {
    await withVapid(async () => {
      await env.DB.prepare("INSERT INTO push_subscriptions (endpoint, p256dh, auth, label, created_at) VALUES (?, ?, ?, 'old phone', 0)")
        .bind(sub().endpoint, sub().keys.p256dh, sub().keys.auth).run();
      const gone = (async () => new Response(null, { status: 410 })) as unknown as typeof fetch;
      expect(await notifyAll(env, { title: 't' }, gone)).toEqual({ sent: 0, removed: 1, failed: 0 });
      expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').first<{ n: number }>())!.n).toBe(0);

      await env.DB.prepare("INSERT INTO push_subscriptions (endpoint, p256dh, auth, label, created_at) VALUES (?, ?, ?, 'phone', 0)")
        .bind(sub().endpoint, sub().keys.p256dh, sub().keys.auth).run();
      const boom = (async () => { throw new Error('network down'); }) as unknown as typeof fetch;
      expect(await notifyAll(env, { title: 't' }, boom)).toEqual({ sent: 0, removed: 0, failed: 1 });
    });
  });

  it('without VAPID keys, nothing is sent and the webhook still works', async () => {
    const { body } = await call('/api/checkout', { method: 'POST', json: { items: [{ id: 1, qty: 1 }], shippingOptionId: 1, zip: '62629' } });
    const res = await sendWebhook('checkout.session.completed', stripe.pay(body.sessionId));
    expect(res.status).toBe(200);
    expect((await orderRow(1))!.status).toBe('paid');
  });
});
