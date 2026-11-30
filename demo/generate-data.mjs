#!/usr/bin/env node
// Builds the sample data for the GitHub Pages demo from the repo's own migrations,
// so the demo always matches the real starting data.
//   node demo/generate-data.mjs   → demo/data.json, demo/zips.json  (commit both)
// Needs Node 22.13+ (built-in node:sqlite).
import { readFileSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync(':memory:');
for (const f of ['0001_schema.sql', '0002_seed.sql', '0003_order_tokens.sql', '0004_shipped_email.sql', '0006_stage7_schema.sql', '0007_stage7_seed.sql']) {
  db.exec(readFileSync(`migrations/${f}`, 'utf8'));
}

const settings = Object.fromEntries(db.prepare('SELECT key, value FROM settings').all().map((r) => [r.key, r.value]));
// The demo shows a filled-in "Meet Sam" card (the real starting data has clearly marked placeholders).
settings.meet_bio =
  'I started baking pretzel rolls for family dinners, and the neighbors kept asking for more. Now I bake one fresh batch every Monday: cinnamon buns with real cream-cheese icing, and chewy, salty pretzel rolls.';
settings.meet_facts = JSON.stringify([
  { label: 'Off the clock', value: 'Dogs & kids' },
  { label: 'Signature bake', value: 'The cinnamon buns, obviously' },
  { label: 'Secret weapon', value: 'A slow overnight rise' },
  { label: 'Looking for', value: 'People who appreciate a good pretzel' },
]);
settings.faq_text = settings.faq_text.replace(/\[Please list ingredients[^\]]*\]/, 'Wheat, milk, eggs and butter. Baked in a home kitchen that also handles nuts.');

const products = db.prepare('SELECT * FROM products ORDER BY sort_order').all();
for (const p of products) p.photo_url = p.photo_url.replace(/^\//, '');
const shipping = db.prepare('SELECT * FROM shipping_options ORDER BY sort_order').all();
const tiers = db.prepare('SELECT max_miles AS maxMiles, price_cents AS priceCents FROM shipping_tiers ORDER BY max_miles').all();

const states = Object.fromEntries(
  [...readFileSync('src/lib/states.ts', 'utf8').matchAll(/([A-Z]{2}): '([^']+)'/g)].map((m) => [m[1], m[2]]),
);

// Fictional sample orders so the owner app isn't empty.
const orders = [
  {
    id: 1, week: 1, status: 'paid', shipping_option_id: 1, shipping_label: 'USPS Priority Mail', shipping_kind: 'ship', shipping_cents: 800,
    subtotal_cents: 4250, tax_cents: 0, total_cents: 5050, customer_name: 'Pat Baker', customer_email: 'pat@example.com', customer_phone: '+12175550123',
    ship_name: 'Pat Baker', ship_line1: '12 Oak Ln', ship_line2: null, ship_city: 'Chatham', ship_state: 'IL', ship_postal: '62629',
    ship_zip: '62629', distance_miles: 9.2, tracking_number: null, admin_note: null, paid_at: null, review_token: 'demo_1',
    items: [{ name: 'Cinnamon Buns (4 count)', product_id: 1, unit_price_cents: 1600, qty: 2 }, { name: 'Pretzel Rolls (half dozen)', product_id: 2, unit_price_cents: 1050, qty: 1 }],
  },
  {
    id: 2, week: 1, status: 'shipped', shipping_option_id: 2, shipping_label: 'Local pickup – Springfield, IL', shipping_kind: 'pickup', shipping_cents: 0,
    subtotal_cents: 1800, tax_cents: 0, total_cents: 1800, customer_name: 'Jordan Lee', customer_email: 'jordan@example.com', customer_phone: '+12175550188',
    ship_name: null, ship_line1: null, ship_line2: null, ship_city: null, ship_state: null, ship_postal: null,
    ship_zip: null, distance_miles: null, tracking_number: null, admin_note: null, paid_at: null, review_token: 'demo_2',
    items: [{ name: 'Pretzel Rolls (full dozen)', product_id: 3, unit_price_cents: 1800, qty: 1 }],
  },
];
for (const o of orders) for (const i of o.items) products.find((p) => p.id === i.product_id).remaining_qty -= i.qty;

const data = {
  generatedFrom: 'migrations 0001–0007 (ZIP centroids in zips.json)',
  settings,
  products,
  shipping,
  tiers,
  states,
  orders,
  // One review waiting for approval, to show the moderation flow. Clearly sample data.
  reviews: [{ id: 1, order_id: 2, rating: 5, body: 'Picked them up still warm. The pretzel rolls made the best burgers we have ever had!', display_name: 'Jordan L.', status: 'pending', created_at: 0, approved_at: null }],
  testimonials: [],
  nextOrderId: 3,
};
writeFileSync('demo/data.json', JSON.stringify(data));

// ZIP centroids within 260 miles of the bakery, plus every 3-digit area (for the fallback).
const sql = readFileSync('migrations/0005_zip_centroids.sql', 'utf8');
const zips = {};
for (const m of sql.matchAll(/\('(\d{5})',(-?[\d.]+),(-?[\d.]+)\)/g)) zips[m[1]] = [Number(m[2]), Number(m[3])];
const prefixes = {};
for (const m of sql.matchAll(/\('(\d{3})',(-?[\d.]+),(-?[\d.]+)\)/g)) prefixes[m[1]] = [Number(m[2]), Number(m[3])];
const origin = zips['62701'];
const R = 3958.7613;
const rad = (d) => (d * Math.PI) / 180;
const miles = ([a, b], [c, d]) => {
  const h = Math.sin(rad(c - a) / 2) ** 2 + Math.cos(rad(a)) * Math.cos(rad(c)) * Math.sin(rad(d - b) / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
};
const near = Object.fromEntries(Object.entries(zips).filter(([, ll]) => miles(origin, ll) <= 260).map(([z, [a, b]]) => [z, [+a.toFixed(4), +b.toFixed(4)]]));
const pre = Object.fromEntries(Object.entries(prefixes).map(([p, [a, b]]) => [p, [+a.toFixed(3), +b.toFixed(3)]]));
writeFileSync('demo/zips.json', JSON.stringify({ origin: '62701', zips: near, prefixes: pre }));
console.log(`data.json: ${products.length} products, ${orders.length} orders; zips.json: ${Object.keys(near).length} ZIPs, ${Object.keys(pre).length} prefixes`);
