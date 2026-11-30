import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  CheckoutError,
  parseCheckoutInput,
  releaseOrder,
  reserveOrder,
  type CheckoutInput,
} from '../src/lib/orders';
import { saveSettings } from '../src/lib/settings';
import { startNewWeek } from '../src/lib/store';
import { openWeek, orderRow, setStock, stock } from './helpers';

const SHIP = 1;
const PICKUP = 2;
const CHATHAM = '62629'; // 9.2 miles away → $8 tier
const cart = (items: [number, number][], shippingOptionId = SHIP, state?: string, zip: string | undefined = CHATHAM): CheckoutInput => ({
  items: items.map(([id, qty]) => ({ id, qty })),
  shippingOptionId,
  state,
  zip: shippingOptionId === SHIP ? zip : undefined,
});

async function expectCheckoutError(p: Promise<unknown>, code: string) {
  const e = await p.then(() => null, (err) => err);
  expect(e).toBeInstanceOf(CheckoutError);
  expect((e as CheckoutError).code).toBe(code);
  return e as CheckoutError;
}

beforeEach(() => openWeek());

describe('input validation (never trust the browser)', () => {
  it('rejects bad shapes and quantities', () => {
    const bad = [null, {}, { items: [] }, { items: [{ id: 1, qty: 0 }], shippingOptionId: 1 },
      { items: [{ id: 1, qty: 1.5 }], shippingOptionId: 1 }, { items: [{ id: '1', qty: 1 }], shippingOptionId: 1 },
      { items: [{ id: 1, qty: 21 }], shippingOptionId: 1 }, { items: [{ id: 1, qty: 1 }] },
      { items: [{ id: 1, qty: 1 }], shippingOptionId: 1, state: 'XX' }];
    for (const b of bad) expect(() => parseCheckoutInput(b), JSON.stringify(b)).toThrow(CheckoutError);
  });

  it('merges duplicate lines and ignores any price the browser sends', () => {
    const input = parseCheckoutInput({
      items: [{ id: 1, qty: 2, price: 1 }, { id: 1, qty: 3 }], shippingOptionId: 1, state: 'il', totalCents: 1,
    });
    expect(input).toEqual({ items: [{ id: 1, qty: 5 }], shippingOptionId: 1, state: 'IL', zip: undefined, previousSessionId: undefined });
  });
});

describe('reserving stock', () => {
  it('takes stock and creates a pending order with server-side prices', async () => {
    const r = await reserveOrder(env.DB, cart([[1, 2], [2, 1]]));
    expect(r.subtotalCents).toBe(2 * 1600 + 1050);
    expect(r.totalCents).toBe(2 * 1600 + 1050 + 800);
    expect(await stock()).toEqual([22, 19, 12]);
    const o = await orderRow(r.orderId);
    expect(o).toMatchObject({ status: 'pending', subtotal_cents: 4250, total_cents: 5050, shipping_kind: 'ship', shipping_cents: 800, ship_zip: '62629', week: 2 });
    const items = await env.DB.prepare('SELECT product_id, qty, unit_price_cents FROM order_items WHERE order_id = ?').bind(r.orderId).all();
    expect(items.results).toEqual([
      { product_id: 1, qty: 2, unit_price_cents: 1600 },
      { product_id: 2, qty: 1, unit_price_cents: 1050 },
    ]);
  });

  it('holds for 30 minutes (plus a 1-minute buffer for Stripe)', async () => {
    const now = Date.now();
    const r = await reserveOrder(env.DB, cart([[1, 1]]), { now });
    expect(r.expiresAt - now).toBe(31 * 60_000);
  });

  it('says exactly which item is short, and changes nothing', async () => {
    await setStock(5, 1, 12);
    const e = await expectCheckoutError(reserveOrder(env.DB, cart([[1, 2], [2, 3]])), 'short');
    expect(e.status).toBe(409);
    expect(e.message).toBe("Sorry! Only 1 Pretzel Rolls (half dozen) is left. We've updated your cart.");
    expect(e.details.shortages).toEqual([{ productId: 2, name: 'Pretzel Rolls (half dozen)', requested: 3, available: 1 }]);
    expect(await stock()).toEqual([5, 1, 12]);
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM orders').first<{ n: number }>())!.n).toBe(0);
  });

  it('refuses hidden products and closed / paused stores', async () => {
    await env.DB.prepare('UPDATE products SET visible = 0 WHERE id = 3').run();
    await expectCheckoutError(reserveOrder(env.DB, cart([[3, 1]])), 'unavailable');
    await saveSettings(env.DB, { paused: true });
    await expectCheckoutError(reserveOrder(env.DB, cart([[1, 1]])), 'closed');
    await saveSettings(env.DB, { paused: false, week_started_at: 0 });
    await expectCheckoutError(reserveOrder(env.DB, cart([[1, 1]])), 'closed');
  });

  it('enforces allowed states for shipping, but not for pickup', async () => {
    await saveSettings(env.DB, { allowed_states: ['IL', 'MO'] });
    const e = await expectCheckoutError(reserveOrder(env.DB, cart([[1, 1]], SHIP, 'CA')), 'state');
    expect(e.message).toContain('Illinois, Missouri');
    await expectCheckoutError(reserveOrder(env.DB, cart([[1, 1]], SHIP)), 'state');
    await expect(reserveOrder(env.DB, cart([[1, 1]], SHIP, 'MO'))).resolves.toBeTruthy();
    await expect(reserveOrder(env.DB, cart([[1, 1]], PICKUP))).resolves.toBeTruthy();
  });

  it('allows every state by default', async () => {
    await expect(reserveOrder(env.DB, cart([[1, 1]], SHIP, 'CA'))).resolves.toBeTruthy();
    await expect(reserveOrder(env.DB, cart([[1, 1]], SHIP))).resolves.toBeTruthy();
  });

  it('limits one visitor to 3 open checkouts at a time', async () => {
    for (let i = 0; i < 3; i++) await reserveOrder(env.DB, cart([[1, 1]]), { visitorHash: 'abc' });
    const e = await expectCheckoutError(reserveOrder(env.DB, cart([[1, 1]]), { visitorHash: 'abc' }), 'too_many');
    expect(e.status).toBe(429);
    await expect(reserveOrder(env.DB, cart([[1, 1]]), { visitorHash: 'other' })).resolves.toBeTruthy();
  });

  it('refuses a disabled shipping option', async () => {
    await env.DB.prepare('UPDATE shipping_options SET enabled = 0 WHERE id = 2').run();
    await expectCheckoutError(reserveOrder(env.DB, cart([[1, 1]], PICKUP)), 'invalid');
  });
});

describe('the last item: two customers at the same moment', () => {
  it('exactly one of two simultaneous buyers gets the last box', async () => {
    await setStock(1, 20, 12);
    const results = await Promise.allSettled([
      reserveOrder(env.DB, cart([[1, 1]])),
      reserveOrder(env.DB, cart([[1, 1]])),
    ]);
    const ok = results.filter((r) => r.status === 'fulfilled');
    const failed = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect(failed[0]!.reason).toBeInstanceOf(CheckoutError);
    expect(failed[0]!.reason.message).toBe("Sorry! Cinnamon Buns (4 count) just sold out. We've updated your cart.");
    expect(await stock()).toEqual([0, 20, 12]);
  });

  it('25 shoppers racing for 5 boxes: exactly 5 orders, stock ends at 0, never negative', async () => {
    await setStock(5, 20, 12);
    const results = await Promise.allSettled(
      Array.from({ length: 25 }, () => reserveOrder(env.DB, cart([[1, 1]]))),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(5);
    expect(await stock()).toEqual([0, 20, 12]);
    const n = await env.DB.prepare("SELECT COALESCE(SUM(qty),0) AS n FROM order_items").first<{ n: number }>();
    expect(n!.n).toBe(5);
  });

  it('a multi-item cart is all-or-nothing: if one item is short, no stock is taken for the others', async () => {
    await setStock(10, 1, 12);
    // Someone else grabs the last half-dozen pretzel rolls between our early check and our batch.
    await reserveOrder(env.DB, cart([[2, 1]]));
    await expectCheckoutError(reserveOrder(env.DB, cart([[1, 3], [2, 1]])), 'short');
    expect(await stock()).toEqual([10, 0, 12]);
  });

  it('if a rival buyer slips in between our stock check and our commit, the commit fails safely', async () => {
    await setStock(1, 20, 12);
    // Wrap the database so that, right before our batch runs, someone else buys the last box.
    const db = new Proxy(env.DB, {
      get(target, prop) {
        if (prop === 'batch') {
          return async (stmts: D1PreparedStatement[]) => {
            await target.prepare('UPDATE products SET remaining_qty = remaining_qty - 1 WHERE id = 1').run();
            return target.batch(stmts);
          };
        }
        const v = Reflect.get(target, prop);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
    const e = await expectCheckoutError(reserveOrder(db, cart([[1, 1], [2, 2]])), 'short');
    expect(e.details.stage).toBe('commit'); // caught by the database CHECK, not the early check
    expect(e.message).toBe("Sorry! Cinnamon Buns (4 count) just sold out. We've updated your cart.");
    expect(await stock()).toEqual([0, 20, 12]); // rolls untouched: the whole batch rolled back
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM orders').first<{ n: number }>())!.n).toBe(0);
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM order_items').first<{ n: number }>())!.n).toBe(0);
  });

  it('the database itself refuses negative stock, even bypassing our code', async () => {
    await setStock(1, 20, 12);
    await expect(env.DB.prepare('UPDATE products SET remaining_qty = remaining_qty - 2 WHERE id = 1').run()).rejects.toThrow(/CHECK constraint/);
  });
});

describe('releasing a hold', () => {
  it('puts stock back exactly once, even if called twice', async () => {
    const r = await reserveOrder(env.DB, cart([[1, 2], [3, 1]]));
    expect(await stock()).toEqual([22, 20, 11]);
    expect(await releaseOrder(env.DB, r.orderId, { to: 'expired' })).toBe(true);
    expect(await releaseOrder(env.DB, r.orderId, { to: 'expired' })).toBe(false);
    await Promise.all([releaseOrder(env.DB, r.orderId, { to: 'expired' }), releaseOrder(env.DB, r.orderId, { to: 'cancelled' })]);
    expect(await stock()).toEqual([24, 20, 12]);
    expect((await orderRow(r.orderId))!.status).toBe('expired');
  });

  it('two concurrent releases of the same order restock only once', async () => {
    const r = await reserveOrder(env.DB, cart([[1, 4]]));
    const outcomes = await Promise.all([
      releaseOrder(env.DB, r.orderId, { to: 'expired' }),
      releaseOrder(env.DB, r.orderId, { to: 'expired' }),
    ]);
    expect(outcomes.filter(Boolean)).toHaveLength(1);
    expect(await stock()).toEqual([24, 20, 12]);
  });

  it('does not touch stock for an order that was paid', async () => {
    const r = await reserveOrder(env.DB, cart([[1, 2]]));
    await env.DB.prepare("UPDATE orders SET status = 'paid' WHERE id = ?").bind(r.orderId).run();
    expect(await releaseOrder(env.DB, r.orderId, { to: 'expired' })).toBe(false);
    expect(await stock()).toEqual([22, 20, 12]);
  });

  it("after Start New Week, last week's abandoned hold doesn't inflate the new batch", async () => {
    const r = await reserveOrder(env.DB, cart([[1, 2]]));
    await startNewWeek(env.DB);
    expect(await stock()).toEqual([24, 20, 12]);
    expect(await releaseOrder(env.DB, r.orderId, { to: 'expired' })).toBe(true); // status changes...
    expect(await stock()).toEqual([24, 20, 12]); // ...but no stock is added
  });
});
