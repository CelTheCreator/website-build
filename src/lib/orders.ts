/**
 * Orders and inventory: reserving stock at checkout, releasing it if the
 * checkout is abandoned, and confirming it when Stripe says the order is paid.
 *
 * NO OVERSELLING: stock is taken in a single D1 batch (one transaction).
 * products.remaining_qty has CHECK (remaining_qty >= 0), so if any item in
 * the cart would go below zero, the whole batch fails and nothing changes.
 * D1 runs one write transaction at a time, so two shoppers can never both
 * get the last bun.
 */
import type Stripe from 'stripe';
import { getSettings, type Settings } from './settings';
import { normalizeZip, quoteShipping } from './shipping-rates';
import { US_STATES, isUsState } from './states';
import { batchDatesFor, getStoreStatus, type ProductRow, type ShippingOptionRow } from './store';

export const HOLD_MINUTES = 30;
/** Stripe requires expires_at to be at least 30 minutes after it creates the session; this covers clock differences. */
const STRIPE_EXPIRY_BUFFER_MS = 60_000;
export const MAX_QTY_PER_ITEM = 20;
export const MAX_LINES = 20;
export const MAX_PENDING_PER_VISITOR = 3;
/** Wait this long past expiry for Stripe's "expired" webhook before the cleanup job steps in. */
export const SWEEP_GRACE_MS = 10 * 60_000;

export type OrderStatus = 'pending' | 'paid' | 'baked' | 'shipped' | 'expired' | 'cancelled' | 'refunded';

export interface OrderRow {
  id: number;
  token: string | null;
  week: number;
  status: OrderStatus;
  stripe_session_id: string | null;
  stripe_payment_intent: string | null;
  shipping_option_id: number | null;
  shipping_label: string;
  shipping_kind: 'ship' | 'pickup';
  shipping_cents: number;
  requested_state: string | null;
  subtotal_cents: number;
  tax_cents: number;
  total_cents: number;
  customer_name: string | null;
  customer_email: string | null;
  customer_phone: string | null;
  ship_name: string | null;
  ship_line1: string | null;
  ship_line2: string | null;
  ship_city: string | null;
  ship_state: string | null;
  ship_postal: string | null;
  tracking_number: string | null;
  admin_note: string | null;
  created_at: number;
  expires_at: number;
  paid_at: number | null;
  baked_at: number | null;
  shipped_at: number | null;
  updated_at: number;
  client_ip_hash: string | null;
  shipped_email_sent_at: number | null;
  ship_zip: string | null;
  distance_miles: number | null;
  review_token: string | null;
}

export interface OrderItemRow {
  id: number;
  order_id: number;
  product_id: number | null;
  name: string;
  unit_price_cents: number;
  qty: number;
}

export interface Shortage {
  productId: number;
  name: string;
  requested: number;
  available: number;
}

export class CheckoutError extends Error {
  constructor(
    public status: 400 | 409 | 429 | 502,
    message: string,
    public code: string,
    public details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export function orderNumber(id: number): string {
  return String(1000 + id);
}

// ---------------------------------------------------------------------------
// Input validation
// ---------------------------------------------------------------------------

export interface CartLine {
  id: number;
  qty: number;
}

export interface CheckoutInput {
  items: CartLine[];
  shippingOptionId: number;
  state?: string;
  zip?: string;
  previousSessionId?: string;
}

const isPosInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;

/** Validates the browser's checkout request. Only ids and quantities are trusted, never prices. */
export function parseCheckoutInput(body: unknown): CheckoutInput {
  const bad = (msg: string) => new CheckoutError(400, msg, 'invalid');
  if (!body || typeof body !== 'object') throw bad('Your cart looks empty.');
  const b = body as Record<string, unknown>;
  if (!Array.isArray(b.items) || b.items.length === 0) throw bad('Your cart is empty.');
  if (b.items.length > MAX_LINES) throw bad('Too many different items in the cart.');

  const merged = new Map<number, number>();
  for (const raw of b.items) {
    const it = raw as Record<string, unknown>;
    if (!it || !isPosInt(it.id) || !isPosInt(it.qty)) throw bad('Something in your cart is not valid. Please refresh the page.');
    merged.set(it.id, (merged.get(it.id) ?? 0) + it.qty);
  }
  for (const qty of merged.values()) {
    if (qty > MAX_QTY_PER_ITEM) throw bad(`You can order up to ${MAX_QTY_PER_ITEM} of each item.`);
  }
  if (!isPosInt(b.shippingOptionId)) throw bad('Please choose shipping or pickup.');

  let state: string | undefined;
  if (b.state !== undefined && b.state !== null && b.state !== '') {
    if (typeof b.state !== 'string' || !isUsState(b.state.toUpperCase())) throw bad('Please choose a valid state.');
    state = b.state.toUpperCase();
  }
  let zip: string | undefined;
  if (b.zip !== undefined && b.zip !== null && b.zip !== '') {
    zip = normalizeZip(b.zip) ?? fail400('Please enter a 5-digit ZIP code.');
  }
  let previousSessionId: string | undefined;
  if (typeof b.previousSessionId === 'string' && /^cs_(test|live)_[A-Za-z0-9]{10,200}$/.test(b.previousSessionId)) {
    previousSessionId = b.previousSessionId;
  }
  return {
    items: [...merged].map(([id, qty]) => ({ id, qty })),
    shippingOptionId: b.shippingOptionId,
    state,
    zip,
    previousSessionId,
  };
}

function fail400(msg: string): never {
  throw new CheckoutError(400, msg, 'zip');
}

// ---------------------------------------------------------------------------
// Reserve
// ---------------------------------------------------------------------------

export interface ReservedLine {
  productId: number;
  name: string;
  description: string;
  photoUrl: string | null;
  unitPriceCents: number;
  qty: number;
}

export interface Reservation {
  orderId: number;
  token: string;
  week: number;
  lines: ReservedLine[];
  shipping: ShippingOptionRow;
  /** What this order pays for shipping (computed on the server from the ZIP for distance pricing). */
  shippingCents: number;
  shipZip: string | null;
  distanceMiles: number | null;
  subtotalCents: number;
  totalCents: number;
  expiresAt: number;
  settings: Settings;
}

function shortageMessage(shortages: Shortage[]): string {
  const parts = shortages.map((s) =>
    s.available <= 0 ? `${s.name} just sold out` : `only ${s.available} ${s.name} ${s.available === 1 ? 'is' : 'are'} left`,
  );
  const joined = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0]!;
  return `Sorry! ${joined.charAt(0).toUpperCase()}${joined.slice(1)}. We've updated your cart.`;
}

async function findShortages(db: D1Database, items: CartLine[]): Promise<Shortage[]> {
  const ids = items.map((i) => i.id);
  const { results } = await db
    .prepare(`SELECT id, name, remaining_qty, visible FROM products WHERE id IN (${ids.map(() => '?').join(',')})`)
    .bind(...ids)
    .all<Pick<ProductRow, 'id' | 'name' | 'remaining_qty' | 'visible'>>();
  const byId = new Map(results.map((r) => [r.id, r]));
  const out: Shortage[] = [];
  for (const it of items) {
    const p = byId.get(it.id);
    const available = p && p.visible ? p.remaining_qty : 0;
    if (available < it.qty) out.push({ productId: it.id, name: p?.name ?? 'An item', requested: it.qty, available });
  }
  return out;
}

function isCheckViolation(e: unknown): boolean {
  return /CHECK constraint failed/i.test(String((e as Error)?.message ?? e));
}

/** Atomically takes the stock for a cart and creates a pending order. */
export async function reserveOrder(
  db: D1Database,
  input: CheckoutInput,
  opts: { now?: number; visitorHash?: string } = {},
): Promise<Reservation> {
  const now = opts.now ?? Date.now();
  const { settings, products, status } = await getStoreStatus(db, now);
  if (!status.canOrder) throw new CheckoutError(409, status.message, 'closed');

  const byId = new Map(products.map((p) => [p.id, p]));
  const missing = input.items.filter((i) => !byId.has(i.id));
  if (missing.length) {
    throw new CheckoutError(409, "One of the items in your cart isn't available anymore. We've updated your cart.", 'unavailable', {
      shortages: missing.map((m) => ({ productId: m.id, name: 'An item', requested: m.qty, available: 0 })),
    });
  }

  // Friendly early check (the real guarantee is the CHECK constraint below).
  const early = input.items
    .filter((i) => byId.get(i.id)!.remaining_qty < i.qty)
    .map((i) => ({ productId: i.id, name: byId.get(i.id)!.name, requested: i.qty, available: byId.get(i.id)!.remaining_qty }));
  if (early.length) throw new CheckoutError(409, shortageMessage(early), 'short', { shortages: early, stage: 'check' });

  const shipping = await db
    .prepare('SELECT * FROM shipping_options WHERE id = ? AND enabled = 1')
    .bind(input.shippingOptionId)
    .first<ShippingOptionRow>();
  if (!shipping) throw new CheckoutError(400, 'Please choose a shipping option.', 'invalid');

  if (shipping.kind === 'ship' && settings.allowed_states.length) {
    if (!input.state || !settings.allowed_states.includes(input.state)) {
      const names = settings.allowed_states.map((s) => US_STATES[s] ?? s).join(', ');
      throw new CheckoutError(400, `Sorry, we can only ship to: ${names}. Local pickup may be an option!`, 'state');
    }
  }

  // Delivery radius + distance pricing (shipping only; pickup skips this).
  let shippingCents = shipping.price_cents;
  let shipZip: string | null = null;
  let distanceMiles: number | null = null;
  if (shipping.kind === 'ship') {
    if (!input.zip) throw new CheckoutError(400, 'Please enter your ZIP code so we can work out shipping.', 'zip');
    const quote = await quoteShipping(db, { zip: input.zip, option: shipping, items: input.items.map((i) => ({ productId: i.id, qty: i.qty })) });
    if (!quote.ok) throw new CheckoutError(400, quote.message, quote.reason === 'out_of_range' ? 'out_of_range' : 'zip', { radiusMiles: quote.radiusMiles, miles: quote.miles });
    shippingCents = quote.priceCents;
    shipZip = quote.zip;
    distanceMiles = quote.miles;
  }

  if (opts.visitorHash) {
    const row = await db
      .prepare("SELECT COUNT(*) AS n FROM orders WHERE client_ip_hash = ? AND status = 'pending' AND expires_at > ?")
      .bind(opts.visitorHash, now)
      .first<{ n: number }>();
    if ((row?.n ?? 0) >= MAX_PENDING_PER_VISITOR) {
      throw new CheckoutError(
        429,
        'You have a few checkouts already open. Please finish one, or wait 30 minutes and try again.',
        'too_many',
      );
    }
  }

  const lines: ReservedLine[] = input.items.map((i) => {
    const p = byId.get(i.id)!;
    return { productId: p.id, name: p.name, description: p.description, photoUrl: p.photo_url, unitPriceCents: p.price_cents, qty: i.qty };
  });
  const subtotalCents = lines.reduce((sum, l) => sum + l.unitPriceCents * l.qty, 0);
  const totalCents = subtotalCents + shippingCents;
  const token = crypto.randomUUID();
  const expiresAt = now + HOLD_MINUTES * 60_000 + STRIPE_EXPIRY_BUFFER_MS;
  const orderIdSql = '(SELECT id FROM orders WHERE token = ?)';

  const stmts: D1PreparedStatement[] = [
    ...lines.map((l) =>
      db
        .prepare('UPDATE products SET remaining_qty = remaining_qty - ?, updated_at = ? WHERE id = ?')
        .bind(l.qty, now, l.productId),
    ),
    db
      .prepare(
        `INSERT INTO orders (token, week, status, shipping_option_id, shipping_label, shipping_kind, shipping_cents,
           requested_state, subtotal_cents, total_cents, created_at, expires_at, updated_at, client_ip_hash,
           ship_zip, distance_miles)
         VALUES (?, (SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'current_week'), 'pending',
           ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        token,
        shipping.id,
        shipping.label,
        shipping.kind,
        shippingCents,
        input.state ?? null,
        subtotalCents,
        totalCents,
        now,
        expiresAt,
        now,
        opts.visitorHash ?? null,
        shipZip,
        distanceMiles,
      ),
    ...lines.map((l) =>
      db
        .prepare(
          `INSERT INTO order_items (order_id, product_id, name, unit_price_cents, qty) VALUES (${orderIdSql}, ?, ?, ?, ?)`,
        )
        .bind(token, l.productId, l.name, l.unitPriceCents, l.qty),
    ),
  ];

  let results: D1Result[];
  try {
    results = await db.batch(stmts);
  } catch (e) {
    if (isCheckViolation(e)) {
      const shortages = await findShortages(db, input.items);
      throw new CheckoutError(409, shortageMessage(shortages.length ? shortages : early), 'short', { shortages, stage: 'commit' });
    }
    if (/FOREIGN KEY/i.test(String((e as Error)?.message))) {
      throw new CheckoutError(409, "One of the items in your cart isn't available anymore. We've updated your cart.", 'unavailable');
    }
    throw e;
  }
  // Every stock update must have hit exactly one product row.
  if (results.slice(0, lines.length).some((r) => r.meta.changes !== 1)) {
    const order = await db.prepare('SELECT id FROM orders WHERE token = ?').bind(token).first<{ id: number }>();
    if (order) await releaseOrder(db, order.id, { to: 'cancelled', now });
    throw new CheckoutError(409, "One of the items in your cart isn't available anymore. We've updated your cart.", 'unavailable');
  }

  const order = await db.prepare('SELECT id, week FROM orders WHERE token = ?').bind(token).first<{ id: number; week: number }>();
  return {
    orderId: order!.id,
    token,
    week: order!.week,
    lines,
    shipping,
    shippingCents,
    shipZip,
    distanceMiles,
    subtotalCents,
    totalCents,
    expiresAt,
    settings,
  };
}

// ---------------------------------------------------------------------------
// Release
// ---------------------------------------------------------------------------

/**
 * Puts an order's items back in stock and changes its status, exactly once.
 * Both statements run in one transaction and both check the order's current
 * status, so a webhook arriving twice (or racing the cleanup job) can't
 * restock twice. Stock is only returned if the order belongs to the current
 * week. After "Start New Week", last week's holds don't add to the new batch.
 */
export async function releaseOrder(
  db: D1Database,
  orderId: number,
  opts: { to: 'expired' | 'cancelled' | 'refunded'; from?: 'pending' | 'paid'; now?: number; note?: string },
): Promise<boolean> {
  const now = opts.now ?? Date.now();
  const from = opts.from ?? 'pending';
  const [, upd] = await db.batch([
    db
      .prepare(
        `UPDATE products
           SET remaining_qty = remaining_qty + (SELECT COALESCE(SUM(qty), 0) FROM order_items oi
                                                WHERE oi.order_id = ?1 AND oi.product_id = products.id),
               updated_at = ?2
         WHERE id IN (SELECT product_id FROM order_items WHERE order_id = ?1)
           AND (SELECT status FROM orders WHERE id = ?1) = ?3
           AND (SELECT week FROM orders WHERE id = ?1) =
               (SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'current_week')`,
      )
      .bind(orderId, now, from),
    db
      .prepare(
        `UPDATE orders SET status = ?4, updated_at = ?2,
           admin_note = CASE WHEN ?5 IS NULL THEN admin_note WHEN COALESCE(admin_note, '') = '' THEN ?5 ELSE admin_note || char(10) || ?5 END
         WHERE id = ?1 AND status = ?3`,
      )
      .bind(orderId, now, from, opts.to, opts.note ?? null),
  ]);
  return (upd?.meta.changes ?? 0) > 0;
}

export async function getOrderByToken(db: D1Database, token: string) {
  return db.prepare('SELECT * FROM orders WHERE token = ?').bind(token).first<OrderRow>();
}

export async function getOrderBySession(db: D1Database, sessionId: string) {
  return db.prepare('SELECT * FROM orders WHERE stripe_session_id = ?').bind(sessionId).first<OrderRow>();
}

export async function getOrderItems(db: D1Database, orderId: number) {
  const { results } = await db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id').bind(orderId).all<OrderItemRow>();
  return results;
}

// ---------------------------------------------------------------------------
// Paid
// ---------------------------------------------------------------------------

export type FinalizeResult =
  | 'paid'
  | 'paid_after_expiry'
  | 'oversold'
  | 'already'
  | 'not_paid'
  | 'unknown_order'
  | 'refunded_state_not_allowed'
  | 'refunded_out_of_range';

interface AddressLike {
  line1?: string | null;
  line2?: string | null;
  city?: string | null;
  state?: string | null;
  postal_code?: string | null;
}

function shippingDetails(session: Stripe.Checkout.Session): { name: string | null; address: AddressLike | null } {
  // Newer Stripe API versions put this under collected_information; older ones on the session itself.
  const s = (session as unknown as { collected_information?: { shipping_details?: { name?: string; address?: AddressLike } } })
    .collected_information?.shipping_details ??
    (session as unknown as { shipping_details?: { name?: string; address?: AddressLike } }).shipping_details;
  return { name: s?.name ?? null, address: s?.address ?? null };
}

/**
 * Marks the order for a completed Checkout Session as paid and saves the
 * customer's details. Safe to call more than once for the same session
 * (webhook retries, the thank-you page, and the cleanup job may all call it).
 */
export async function finalizePaidSession(
  db: D1Database,
  stripe: Pick<Stripe, 'refunds'>,
  session: Stripe.Checkout.Session,
  now = Date.now(),
): Promise<FinalizeResult> {
  const token = session.client_reference_id;
  const order = token ? await getOrderByToken(db, token) : await getOrderBySession(db, session.id);
  if (!order) {
    console.error('Paid session with no matching order', session.id);
    return 'unknown_order';
  }
  if (session.payment_status !== 'paid') return 'not_paid';
  if (!['pending', 'expired', 'cancelled'].includes(order.status)) return 'already';

  const details = session.customer_details;
  const ship = shippingDetails(session);
  const paymentIntent = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id ?? null;
  const shipState = ship.address?.state?.toUpperCase() ?? null;
  // With name collection on, Stripe puts the typed name in individual_name; `name` is the card/wallet name.
  const customerName =
    (details as { individual_name?: string | null } | null)?.individual_name ?? details?.name ?? ship.name ?? null;

  // The customer can type a different address on Stripe's page than the cart used,
  // and Stripe can't limit addresses by state or distance, so check the final one here.
  const settings = await getSettings(db);
  let refundNote: string | null = null;
  let refundResult: FinalizeResult = 'refunded_state_not_allowed';
  let deliveryNote: string | null = null;
  let finalMiles: number | null = null;
  if (order.shipping_kind === 'ship') {
    if (settings.allowed_states.length && (!shipState || !settings.allowed_states.includes(shipState))) {
      refundNote = `Automatically refunded: we don't ship to ${shipState ?? 'that address'}.`;
    } else {
      const finalZip = normalizeZip(ship.address?.postal_code ?? '');
      const option =
        (order.shipping_option_id
          ? await db.prepare('SELECT * FROM shipping_options WHERE id = ?').bind(order.shipping_option_id).first<ShippingOptionRow>()
          : null) ?? { id: 0, label: order.shipping_label, price_cents: order.shipping_cents, pricing: 'distance' as const };
      const q = await quoteShipping(db, { zip: finalZip ?? '', option });
      if (!q.ok && q.reason === 'out_of_range') {
        refundResult = 'refunded_out_of_range';
        refundNote = `Automatically refunded: ZIP ${q.zip} is about ${Math.round(q.miles ?? 0)} miles away (we deliver within ${q.radiusMiles}).`;
      } else if (!q.ok) {
        deliveryNote = `Couldn't check the delivery distance for ZIP ${finalZip ?? '(none)'}. Please check the address.`;
      } else {
        finalMiles = q.miles;
        if (q.priceCents > order.shipping_cents) {
          deliveryNote =
            `Shipping should have been $${(q.priceCents / 100).toFixed(2)} for ZIP ${q.zip} (${Math.round(q.miles)} mi), ` +
            `but $${(order.shipping_cents / 100).toFixed(2)} was charged (the cart used ZIP ${order.ship_zip ?? '?'}).`;
        }
      }
    }
  }
  if (refundNote) {
    if (paymentIntent) {
      await stripe.refunds.create(
        { payment_intent: paymentIntent, reason: 'requested_by_customer', metadata: { order_id: String(order.id) } },
        { idempotencyKey: `address-refund-${order.id}` },
      );
    }
    await db
      .prepare(
        `UPDATE orders SET customer_name = ?, customer_email = ?, customer_phone = ?, ship_state = ?, ship_postal = ?,
           stripe_payment_intent = ?, stripe_session_id = COALESCE(stripe_session_id, ?) WHERE id = ?`,
      )
      .bind(customerName, details?.email ?? null, details?.phone ?? null, shipState, ship.address?.postal_code ?? null, paymentIntent, session.id, order.id)
      .run();
    if (order.status === 'pending') await releaseOrder(db, order.id, { to: 'refunded', now, note: refundNote });
    else await db.prepare("UPDATE orders SET status = 'refunded', admin_note = ?, updated_at = ? WHERE id = ?").bind(refundNote, now, order.id).run();
    return refundResult;
  }
  const withDelivery = (note: string | null) => [deliveryNote, note].filter(Boolean).join('\n') || null;

  const setPaid = (note: string | null) =>
    db
      .prepare(
        `UPDATE orders SET status = 'paid', paid_at = ?1, updated_at = ?1,
           stripe_session_id = COALESCE(stripe_session_id, ?2), stripe_payment_intent = ?3,
           customer_name = ?4, customer_email = ?5, customer_phone = ?6,
           ship_name = ?7, ship_line1 = ?8, ship_line2 = ?9, ship_city = ?10, ship_state = ?11, ship_postal = ?12,
           total_cents = COALESCE(?13, total_cents), tax_cents = COALESCE(?14, tax_cents),
           admin_note = CASE WHEN ?15 IS NULL THEN admin_note WHEN COALESCE(admin_note, '') = '' THEN ?15 ELSE admin_note || char(10) || ?15 END,
           distance_miles = COALESCE(?18, distance_miles)
         WHERE id = ?16 AND status = ?17`,
      )
      .bind(
        now,
        session.id,
        paymentIntent,
        customerName,
        details?.email ?? null,
        details?.phone ?? null,
        ship.name ?? customerName,
        ship.address?.line1 ?? null,
        ship.address?.line2 ?? null,
        ship.address?.city ?? null,
        shipState,
        ship.address?.postal_code ?? null,
        session.amount_total ?? null,
        session.total_details?.amount_tax ?? null,
        withDelivery(note),
        order.id,
        order.status,
        finalMiles,
      );

  if (order.status === 'pending') {
    const r = await setPaid(null).run();
    return r.meta.changes > 0 ? 'paid' : 'already';
  }

  // Rare: the hold ran out and its stock was released, but the payment still went
  // through. Try to take the stock again; if it's gone, keep the order (they paid)
  // and flag it for the owner.
  const items = await getOrderItems(db, order.id);
  const sameWeek = (await getSettings(db)).current_week === order.week;
  try {
    if (!sameWeek) throw new Error('CHECK constraint failed: different week');
    const res = await db.batch([
      ...items
        .filter((i) => i.product_id !== null)
        .map((i) =>
          db.prepare('UPDATE products SET remaining_qty = remaining_qty - ?, updated_at = ? WHERE id = ?').bind(i.qty, now, i.product_id),
        ),
      setPaid('Paid after the 30-minute hold ran out. Stock was taken again.'),
    ]);
    return (res.at(-1)?.meta.changes ?? 0) > 0 ? 'paid_after_expiry' : 'already';
  } catch (e) {
    if (!isCheckViolation(e)) throw e;
    const r = await setPaid(
      'ATTENTION: paid after the 30-minute hold ran out, and there was no stock left. Bake extra or contact the customer to refund.',
    ).run();
    return r.meta.changes > 0 ? 'oversold' : 'already';
  }
}

/** Stripe "charge.refunded": mark the order refunded when the full amount was refunded in Stripe. */
export async function markRefundedFromCharge(db: D1Database, charge: Stripe.Charge, now = Date.now()) {
  const pi = typeof charge.payment_intent === 'string' ? charge.payment_intent : charge.payment_intent?.id;
  if (!pi) return false;
  const full = charge.refunded || charge.amount_refunded >= charge.amount;
  const note = full
    ? 'Refunded in Stripe.'
    : `Partly refunded in Stripe: $${(charge.amount_refunded / 100).toFixed(2)}.`;
  const r = await db
    .prepare(
      `UPDATE orders SET status = CASE WHEN ?1 THEN 'refunded' ELSE status END, updated_at = ?2,
         admin_note = CASE WHEN COALESCE(admin_note, '') = '' THEN ?3 ELSE admin_note || char(10) || ?3 END
       WHERE stripe_payment_intent = ?4 AND status IN ('paid', 'baked', 'shipped')`,
    )
    .bind(full ? 1 : 0, now, note, pi)
    .run();
  return r.meta.changes > 0;
}

// ---------------------------------------------------------------------------
// Cleanup (cron safety net in case a webhook never arrives)
// ---------------------------------------------------------------------------

export async function sweepStalePending(
  db: D1Database,
  stripe: Pick<Stripe, 'checkout' | 'refunds'>,
  now = Date.now(),
  onPaid?: (result: FinalizeResult, sessionId: string) => Promise<void>,
): Promise<{ released: number; finalized: number }> {
  const { results } = await db
    .prepare("SELECT * FROM orders WHERE status = 'pending' AND expires_at < ? ORDER BY id LIMIT 25")
    .bind(now - SWEEP_GRACE_MS)
    .all<OrderRow>();
  let released = 0;
  let finalized = 0;
  for (const o of results) {
    try {
      if (o.stripe_session_id) {
        const session = await stripe.checkout.sessions.retrieve(o.stripe_session_id);
        if (session.status === 'complete') {
          const result = await finalizePaidSession(db, stripe, session, now);
          await onPaid?.(result, session.id);
          finalized++;
          continue;
        }
        if (session.status === 'open') await stripe.checkout.sessions.expire(o.stripe_session_id);
      }
      if (await releaseOrder(db, o.id, { to: o.stripe_session_id ? 'expired' : 'cancelled', now })) released++;
    } catch (e) {
      console.error('Cleanup failed for order', o.id, e);
    }
  }
  return { released, finalized };
}

// ---------------------------------------------------------------------------
// Summary for the thank-you page
// ---------------------------------------------------------------------------

export async function orderSummary(db: D1Database, order: OrderRow) {
  const [items, settings] = await Promise.all([getOrderItems(db, order.id), getSettings(db)]);
  const dates = batchDatesFor(order.created_at, settings);
  const fmt = (t: number) =>
    new Intl.DateTimeFormat('en-US', { timeZone: settings.timezone, weekday: 'long', month: 'long', day: 'numeric' }).format(new Date(t));
  return {
    orderNumber: orderNumber(order.id),
    status: order.status,
    items: items.map((i) => ({ name: i.name, qty: i.qty, unitPriceCents: i.unit_price_cents })),
    shipping: { label: order.shipping_label, kind: order.shipping_kind, priceCents: order.shipping_cents },
    subtotalCents: order.subtotal_cents,
    taxCents: order.tax_cents,
    totalCents: order.total_cents,
    email: order.customer_email,
    firstName: order.customer_name?.split(/\s+/)[0] ?? null,
    shipTo: order.shipping_kind === 'ship' && order.ship_city ? `${order.ship_city}, ${order.ship_state ?? ''}`.trim() : null,
    bakeDate: fmt(dates.bake),
    shipDate: fmt(dates.ship),
    contactEmail: settings.contact_email,
  };
}
