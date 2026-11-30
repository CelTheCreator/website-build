import { createExecutionContext, createScheduledController, env, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, describe, expect, it } from 'vitest';
import worker from '../src/index';
import { BACKUP_TABLES, dumpDatabase, listBackups, runBackup, runBackupIfDue } from '../src/lib/backup';
import { getSettings, saveSettings } from '../src/lib/settings';
import { adminClient } from './helpers';

async function snapshot() {
  const out: Record<string, unknown[]> = {};
  for (const t of BACKUP_TABLES) out[t] = (await env.DB.prepare(`SELECT * FROM "${t}" ORDER BY rowid`).all()).results;
  return out;
}

async function clearBackups() {
  const all = await listBackups(env.BACKUPS);
  if (all.length) await env.BACKUPS.delete(all.map((b) => b.key));
}
afterEach(clearBackups);

/** Runs a backup file the way `wrangler d1 execute --file` would: one statement per line. */
async function restore(sql: string) {
  const stmts = sql.split('\n').filter((l) => l.trim() && !l.startsWith('--'));
  await env.DB.batch(stmts.map((s) => env.DB.prepare(s)));
}

describe('backup and restore', () => {
  it('restores every row exactly, including quotes, line breaks and emoji', async () => {
    await saveSettings(env.DB, {
      faq_text: "## It's \"great\"\nLine two\r\nWindows line\n\n'; DROP TABLE products; --\nEmoji 🥨",
      about_text: '',
    });
    await env.DB.prepare(
      `INSERT INTO orders (id, week, status, shipping_label, shipping_kind, subtotal_cents, total_cents, customer_name, admin_note, created_at, expires_at, updated_at)
       VALUES (7, 1, 'paid', 'USPS', 'ship', 1600, 3100, 'O''Brien', NULL, 1, 2, 3)`,
    ).run();
    await env.DB.prepare("INSERT INTO order_items (order_id, product_id, name, unit_price_cents, qty) VALUES (7, 1, 'Cinnamon Buns', 1600, 1)").run();
    await env.DB.prepare("INSERT INTO processed_events (event_id, type, processed_at) VALUES ('evt_1', 'checkout.session.completed', 5)").run();
    const before = await snapshot();

    const { sql, rows } = await dumpDatabase(env.DB);
    expect(rows).toBeGreaterThan(30);
    expect(sql.split('\n').every((l) => !l || l.startsWith('--') || l.endsWith(';'))).toBe(true); // one statement per line

    // Disaster: everything is changed or deleted.
    await env.DB.batch([
      env.DB.prepare('DELETE FROM order_items'), env.DB.prepare('DELETE FROM orders'),
      env.DB.prepare("UPDATE products SET name = 'oops'"), env.DB.prepare('DELETE FROM settings'),
    ]);
    await restore(sql);
    expect(await snapshot()).toEqual(before);
    expect((await getSettings(env.DB)).faq_text).toContain("'; DROP TABLE products; --");
  });

  it('does not back up login sessions', async () => {
    await env.DB.prepare("INSERT INTO admin_sessions (token_hash, created_at, expires_at) VALUES ('secret-hash', 1, 2)").run();
    const { sql } = await dumpDatabase(env.DB);
    expect(sql).not.toContain('secret-hash');
    expect(sql).not.toContain('admin_sessions');
  });
});

describe('weekly schedule and keeping the last 8', () => {
  it('keeps only the 8 newest backups', async () => {
    const start = Date.UTC(2026, 0, 1);
    for (let i = 0; i < 11; i++) await runBackup(env.DB, env.BACKUPS, start + i * 7 * 86_400_000);
    const all = await listBackups(env.BACKUPS);
    expect(all).toHaveLength(8);
    expect(all[0]!.key).toBe('backups/goldentwist-2026-03-12T00-00Z.sql'); // newest (week 11)
    expect(all.at(-1)!.key).toBe('backups/goldentwist-2026-01-22T00-00Z.sql'); // oldest kept (week 4)
  });

  it('backs up when none exists, then not again until a week later', async () => {
    const t0 = Date.UTC(2026, 5, 1, 8);
    expect(await runBackupIfDue(env.DB, env.BACKUPS, t0)).not.toBeNull();
    expect(await runBackupIfDue(env.DB, env.BACKUPS, t0 + 15 * 60_000)).toBeNull();
    expect(await runBackupIfDue(env.DB, env.BACKUPS, t0 + 6 * 86_400_000)).toBeNull();
    expect(await runBackupIfDue(env.DB, env.BACKUPS, t0 + 7 * 86_400_000)).not.toBeNull();
    expect(await listBackups(env.BACKUPS)).toHaveLength(2);
  });

  it('the cron trigger runs the backup', async () => {
    const ctx = createExecutionContext();
    await worker.scheduled(createScheduledController({ cron: '*/15 * * * *', scheduledTime: Date.now() }), env, ctx);
    await waitOnExecutionContext(ctx);
    expect(await listBackups(env.BACKUPS)).toHaveLength(1);
    expect((await getSettings(env.DB)).last_backup_at).toBeGreaterThan(0);
  });
});

describe('admin backup screen', () => {
  it('lists, creates and downloads backups (logged in only)', async () => {
    expect((await adminClient('192.0.2.90').req('/admin/api/backups')).status).toBe(401);
    const a = adminClient();
    await a.login();
    const made = await a.req('/admin/api/backups', { method: 'POST' });
    expect(made.body.key).toMatch(/^backups\/goldentwist-/);
    const list = await a.req('/admin/api/backups');
    expect(list.body.backups).toHaveLength(1);
    const dl = await a.req(`/admin/api/backups/download?key=${encodeURIComponent(made.body.key)}`);
    expect(dl.headers.get('content-disposition')).toContain('attachment');
    expect(await dl.res.text()).toContain('INSERT INTO "products"');
    expect((await a.req('/admin/api/backups/download?key=../../etc/passwd')).status).toBe(404);
  });
});
