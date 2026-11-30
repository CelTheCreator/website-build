import { env } from 'cloudflare:test';
import Stripe from 'stripe';
import { startNewWeek } from '../src/lib/store';
import { setStripeFactoryForTests } from '../src/lib/stripe';
import { app } from '../src/index';

/** Opens ordering for the current week. */
export async function openWeek(now = Date.now()) {
  await startNewWeek(env.DB, now - 60_000);
}

export async function stock(): Promise<number[]> {
  const { results } = await env.DB.prepare('SELECT remaining_qty FROM products ORDER BY id').all<{ remaining_qty: number }>();
  return results.map((r) => r.remaining_qty);
}

export async function setStock(...qty: number[]) {
  await env.DB.batch(qty.map((q, i) => env.DB.prepare('UPDATE products SET remaining_qty = ? WHERE id = ?').bind(q, i + 1)));
}

export async function orderRow(id: number) {
  return env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first<Record<string, unknown>>();
}

type AnySession = Record<string, any>;

/** A tiny in-memory stand-in for the Stripe API (no network). */
export function useFakeStripe() {
  let n = 0;
  const fake = {
    sessions: new Map<string, AnySession>(),
    created: [] as AnySession[],
    refundCalls: [] as AnySession[],
    failCreate: false,
    checkout: {
      sessions: {
        create: async (params: AnySession) => {
          if (fake.failCreate) throw new Error('Stripe is down');
          const id = `cs_test_${String(++n).padStart(24, '0')}`;
          const s: AnySession = {
            id,
            object: 'checkout.session',
            url: `https://checkout.stripe.com/c/pay/${id}`,
            status: 'open',
            payment_status: 'unpaid',
            client_reference_id: params.client_reference_id,
            amount_total: null,
            params,
          };
          fake.sessions.set(id, s);
          fake.created.push(params);
          return s;
        },
        retrieve: async (id: string) => {
          const s = fake.sessions.get(id);
          if (!s) throw new Error('No such session');
          return s;
        },
        expire: async (id: string) => {
          const s = fake.sessions.get(id)!;
          if (s.status !== 'open') throw new Error(`Session is ${s.status}`);
          s.status = 'expired';
          return s;
        },
      },
    },
    refunds: {
      create: async (params: AnySession) => {
        fake.refundCalls.push(params);
        return { id: `re_${fake.refundCalls.length}` };
      },
    },
    /** Simulates the customer paying on Stripe's page. */
    pay(id: string, opts: { state?: string; name?: string; email?: string } = {}) {
      const s = fake.sessions.get(id)!;
      const ship = s.params.shipping_address_collection;
      const subtotal = s.params.line_items.reduce(
        (sum: number, l: AnySession) => sum + l.price_data.unit_amount * l.quantity,
        0,
      );
      Object.assign(s, {
        status: 'complete',
        payment_status: 'paid',
        payment_intent: `pi_${id.slice(-10)}`,
        amount_total: subtotal + s.params.shipping_options[0].shipping_rate_data.fixed_amount.amount,
        total_details: { amount_tax: 0 },
        customer_details: {
          name: 'Card Name',
          individual_name: opts.name ?? 'Pat Baker',
          email: opts.email ?? 'pat@example.com',
          phone: '+12155550123',
        },
        collected_information: ship
          ? {
              shipping_details: {
                name: opts.name ?? 'Pat Baker',
                address: { line1: '1 Main St', line2: null, city: 'Chatham', state: opts.state ?? 'IL', postal_code: '62629', country: 'US' },
              },
            }
          : null,
      });
      return s;
    },
  };
  setStripeFactoryForTests(() => fake as unknown as Stripe);
  return fake;
}

export function resetStripe() {
  setStripeFactoryForTests(null);
}

export async function call(path: string, init: RequestInit & { json?: unknown } = {}) {
  const headers = new Headers(init.headers);
  let body = init.body;
  if (init.json !== undefined) {
    headers.set('content-type', 'application/json');
    body = JSON.stringify(init.json);
  }
  headers.set('cf-connecting-ip', headers.get('cf-connecting-ip') ?? '203.0.113.7');
  const res = await app.fetch(new Request(`https://goldentwist.example${path}`, { ...init, headers, body }), env, {
    waitUntil() {},
    passThroughOnException() {},
    props: {},
  } as unknown as ExecutionContext);
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
}

const signer = new Stripe('sk_test_unused', { httpClient: Stripe.createFetchHttpClient() });
let eventCounter = 0;

/** Sends a correctly signed Stripe webhook to our endpoint. */
export async function sendWebhook(type: string, object: unknown, opts: { id?: string; secret?: string } = {}) {
  const event = { id: opts.id ?? `evt_test_${++eventCounter}_${Date.now()}`, object: 'event', type, data: { object } };
  const payload = JSON.stringify(event);
  const sig = await signer.webhooks.generateTestHeaderStringAsync({
    payload,
    secret: opts.secret ?? env.STRIPE_WEBHOOK_SECRET,
    cryptoProvider: Stripe.createSubtleCryptoProvider(),
  });
  return call('/api/stripe/webhook', { method: 'POST', body: payload, headers: { 'stripe-signature': sig } });
}

export const ADMIN_PASSWORD = 'test-password-123';
const ORIGIN = 'https://goldentwist.example';

/** A logged-out admin "browser": keeps its cookie, sends our Origin like a real page would. */
export function adminClient(ip = '192.0.2.50') {
  let cookie = '';
  const req = async (path: string, init: RequestInit & { json?: unknown; origin?: string | null } = {}) => {
    const headers = new Headers(init.headers);
    if (cookie) headers.set('cookie', cookie);
    if (init.origin !== null) headers.set('origin', init.origin ?? ORIGIN);
    headers.set('cf-connecting-ip', ip);
    let body = init.body;
    if (init.json !== undefined) {
      headers.set('content-type', 'application/json');
      body = JSON.stringify(init.json);
    }
    const res = await app.fetch(new Request(`${ORIGIN}${path}`, { ...init, headers, body }), env, {
      waitUntil() {},
      passThroughOnException() {},
      props: {},
    } as unknown as ExecutionContext);
    const set = res.headers.get('set-cookie');
    if (set) {
      const m = /^([^=]+=[^;]*)/.exec(set);
      cookie = m && !/Max-Age=0/i.test(set) && !m[1]!.endsWith('=') ? m[1]! : '';
    }
    return { status: res.status, headers: res.headers, setCookie: set, body: (await res.clone().json().catch(() => null)) as any, res };
  };
  return {
    req,
    login: (password = ADMIN_PASSWORD) => req('/admin/api/login', { method: 'POST', json: { password } }),
    get cookie() {
      return cookie;
    },
    set cookie(v: string) {
      cookie = v;
    },
  };
}
