import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeEach } from 'vitest';

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

const TABLES = [
  'reviews', 'order_items', 'orders', 'products', 'shipping_options', 'shipping_tiers', 'settings',
  'processed_events', 'admin_sessions', 'login_attempts', 'testimonials', 'push_subscriptions',
];
// Starting data (the ZIP-code table is reference data and is never reset).
const seeds = env.TEST_MIGRATIONS.filter((m) => /^000[27]_/.test(m.name));

/** Every test starts from a fresh copy of the seed data. */
beforeEach(async () => {
  await env.DB.batch([
    ...TABLES.map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
    env.DB.prepare(`DELETE FROM sqlite_sequence`),
    ...seeds.flatMap((m) => m.queries.map((q) => env.DB.prepare(q))),
  ]);
});
