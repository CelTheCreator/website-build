import type { Hono } from 'hono';
import type { Env } from '../env';
import { ensureReviewToken, reviewUrl } from '../lib/content';
import { sendShippedEmail, type EmailOutcome } from '../lib/email';
import { publicOrigin } from '../lib/http';
import { getOrderItems, orderNumber, type OrderItemRow, type OrderRow } from '../lib/orders';
import { getSettings } from '../lib/settings';
import { fail, int } from '../lib/validate';

const VISIBLE = "('paid', 'baked', 'shipped', 'refunded')";
const SETTABLE = ['paid', 'baked', 'shipped'] as const;

function present(o: OrderRow, items: OrderItemRow[]) {
  return {
    id: o.id,
    number: orderNumber(o.id),
    status: o.status,
    week: o.week,
    paidAt: o.paid_at,
    customer: { name: o.customer_name, email: o.customer_email, phone: o.customer_phone },
    shipping: { label: o.shipping_label, kind: o.shipping_kind, priceCents: o.shipping_cents },
    address:
      o.shipping_kind === 'ship'
        ? { name: o.ship_name, line1: o.ship_line1, line2: o.ship_line2, city: o.ship_city, state: o.ship_state, postal: o.ship_postal }
        : null,
    items: items.map((i) => ({ name: i.name, qty: i.qty, unitPriceCents: i.unit_price_cents })),
    subtotalCents: o.subtotal_cents,
    taxCents: o.tax_cents,
    totalCents: o.total_cents,
    trackingNumber: o.tracking_number,
    note: o.admin_note,
    shippedEmailSent: !!o.shipped_email_sent_at,
    zip: o.ship_zip,
    distanceMiles: o.distance_miles,
  };
}

async function ordersForWeek(db: D1Database, week: number) {
  const { results: orders } = await db
    .prepare(`SELECT * FROM orders WHERE week = ? AND status IN ${VISIBLE} ORDER BY id`)
    .bind(week)
    .all<OrderRow>();
  if (!orders.length) return [];
  const { results: items } = await db
    .prepare(`SELECT oi.* FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.week = ? AND o.status IN ${VISIBLE} ORDER BY oi.id`)
    .bind(week)
    .all<OrderItemRow>();
  const byOrder = new Map<number, OrderItemRow[]>();
  for (const i of items) byOrder.set(i.order_id, [...(byOrder.get(i.order_id) ?? []), i]);
  return orders.map((o) => present(o, byOrder.get(o.id) ?? []));
}

async function pickWeek(db: D1Database, raw: string | undefined): Promise<number> {
  if (raw) return int(raw, 'Week', 1, 1_000_000);
  return (await getSettings(db)).current_week;
}

/** Spreadsheet-safe cell: quotes, and a leading ' on anything Excel might treat as a formula. */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function registerOrderRoutes(r: Hono<{ Bindings: Env }>) {
  r.get('/admin/api/orders', async (c) => {
    const db = c.env.DB;
    const s = await getSettings(db);
    const week = await pickWeek(db, c.req.query('week'));
    const { results: weeks } = await db
      .prepare(`SELECT DISTINCT week FROM orders WHERE status IN ${VISIBLE} ORDER BY week DESC LIMIT 52`)
      .all<{ week: number }>();
    const inCheckout = await db
      .prepare("SELECT COUNT(*) AS n FROM orders WHERE week = ? AND status = 'pending'")
      .bind(week)
      .first<{ n: number }>();
    return c.json({
      week,
      currentWeek: s.current_week,
      weeks: [...new Set([s.current_week, ...weeks.map((w) => w.week)])].sort((a, b) => b - a),
      inCheckout: inCheckout?.n ?? 0,
      orders: await ordersForWeek(db, week),
      emailReady: !!c.env.RESEND_API_KEY && s.shipped_email_enabled,
      store: { name: s.store_name, contactEmail: s.contact_email },
    });
  });

  /** Change status (Paid → Baked → Shipped, or back), tracking number, or note. */
  r.patch('/admin/api/orders/:id', async (c) => {
    const db = c.env.DB;
    const id = int(c.req.param('id'), 'Order', 1, 1e9);
    const b = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const order = await db.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first<OrderRow>();
    if (!order || !['paid', 'baked', 'shipped', 'refunded'].includes(order.status)) return c.json({ error: 'Order not found.' }, 404);

    const now = Date.now();
    const sets: string[] = ['updated_at = ?'];
    const vals: unknown[] = [now];

    if (b.trackingNumber !== undefined) {
      const t = typeof b.trackingNumber === 'string' ? b.trackingNumber.replace(/\s+/g, ' ').trim() : '';
      if (t.length > 60 || !/^[A-Za-z0-9 -]*$/.test(t)) fail('Tracking numbers can only have letters, numbers and spaces.');
      sets.push('tracking_number = ?');
      vals.push(t || null);
    }
    if (b.note !== undefined) {
      if (typeof b.note !== 'string' || b.note.length > 1000) fail('That note is too long.');
      sets.push('admin_note = ?');
      vals.push((b.note as string).trim() || null);
    }
    let becameShipped = false;
    if (b.status !== undefined) {
      if (!SETTABLE.includes(b.status as (typeof SETTABLE)[number])) fail('Unknown status.');
      if (order.status === 'refunded') fail('This order was refunded, so its status can’t change.');
      const st = b.status as (typeof SETTABLE)[number];
      sets.push('status = ?');
      vals.push(st);
      if (st === 'paid') sets.push('baked_at = NULL', 'shipped_at = NULL');
      if (st === 'baked') sets.push(`baked_at = COALESCE(baked_at, ${now})`, 'shipped_at = NULL');
      if (st === 'shipped') {
        sets.push(`baked_at = COALESCE(baked_at, ${now})`, `shipped_at = COALESCE(shipped_at, ${now})`);
        becameShipped = order.status !== 'shipped';
      }
    }
    await db.prepare(`UPDATE orders SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, id).run();

    let email: EmailOutcome | undefined;
    if (becameShipped) {
      const fresh = (await db.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first<OrderRow>())!;
      const link = reviewUrl(publicOrigin(c.req.raw), await ensureReviewToken(db, id));
      email = await sendShippedEmail(c.env, fresh, await getOrderItems(db, id), await getSettings(db), fetch, link);
    }
    const updated = (await db.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first<OrderRow>())!;
    return c.json({ ok: true, email, order: present(updated, await getOrderItems(db, id)) });
  });

  /** Monday button: mark every paid order this week as baked. */
  r.post('/admin/api/orders/mark-baked', async (c) => {
    const db = c.env.DB;
    const week = await pickWeek(db, c.req.query('week'));
    const res = await db
      .prepare("UPDATE orders SET status = 'baked', baked_at = ?1, updated_at = ?1 WHERE week = ?2 AND status = 'paid'")
      .bind(Date.now(), week)
      .run();
    return c.json({ ok: true, count: res.meta.changes });
  });

  r.get('/admin/api/orders.csv', async (c) => {
    const db = c.env.DB;
    const week = await pickWeek(db, c.req.query('week'));
    const orders = await ordersForWeek(db, week);
    const header = ['Order', 'Status', 'Paid on', 'Name', 'Email', 'Phone', 'Method', 'Address line 1', 'Address line 2', 'City', 'State', 'ZIP', 'Items', 'Subtotal', 'Shipping', 'Tax', 'Total', 'Tracking', 'Note'];
    const s = await getSettings(db);
    const date = (t: number | null) => (t ? new Intl.DateTimeFormat('en-US', { timeZone: s.timezone, dateStyle: 'short', timeStyle: 'short' }).format(new Date(t)) : '');
    const dollars = (c: number) => (c / 100).toFixed(2);
    const rows = orders.map((o) => [
      o.number, o.status, date(o.paidAt), o.customer.name, o.customer.email, o.customer.phone, o.shipping.label,
      o.address?.line1, o.address?.line2, o.address?.city, o.address?.state, o.address?.postal,
      o.items.map((i) => `${i.qty} x ${i.name}`).join('; '),
      dollars(o.subtotalCents), dollars(o.shipping.priceCents), dollars(o.taxCents), dollars(o.totalCents), o.trackingNumber, o.note,
    ]);
    const csv = '﻿' + [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
    return new Response(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="goldentwist-orders-week-${week}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  });
}
