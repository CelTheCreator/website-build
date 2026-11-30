/**
 * Weekly database backup to R2 (bucket: goldentwist-backups).
 *
 * Each backup is a plain SQL file of the store's DATA (the tables themselves
 * come from the migrations). Restoring it replaces everything in those tables:
 *   npx wrangler r2 object get goldentwist-backups/<key> --remote --file backup.sql
 *   npx wrangler d1 execute goldentwist-db --remote --file backup.sql
 * See SETUP.md → "Restore a backup".
 *
 * Login sessions and login attempts are deliberately NOT backed up.
 */
import { getSettings, saveSettings } from './settings';

export const BACKUP_PREFIX = 'backups/';
export const KEEP_BACKUPS = 8;
export const BACKUP_EVERY_MS = 7 * 86_400_000;

/** Restore order matters for foreign keys: parents before children. */
export const BACKUP_TABLES = ['settings', 'products', 'shipping_options', 'orders', 'order_items', 'processed_events'] as const;

function sqlValue(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'boolean') return v ? '1' : '0';
  if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) {
    const bytes = new Uint8Array(v instanceof ArrayBuffer ? v : v.buffer);
    return `X'${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}'`;
  }
  // One line per statement: line breaks become char(10)/char(13).
  const parts = String(v).split(/(\r|\n)/);
  return parts
    .map((p) => (p === '\n' ? 'char(10)' : p === '\r' ? 'char(13)' : `'${p.replace(/'/g, "''")}'`))
    .filter((p) => p !== "''" || parts.length === 1)
    .join(' || ');
}

export async function dumpDatabase(db: D1Database, now = Date.now()): Promise<{ sql: string; rows: number }> {
  const lines: string[] = [
    `-- Golden Twist Bakery backup, ${new Date(now).toISOString()}`,
    '-- Restore: npx wrangler d1 execute goldentwist-db --remote --file <this file>',
    'PRAGMA defer_foreign_keys = ON;',
  ];
  // Clear children first, then refill parents first.
  for (const t of [...BACKUP_TABLES].reverse()) lines.push(`DELETE FROM "${t}";`);
  let rows = 0;
  for (const t of BACKUP_TABLES) {
    const { results } = await db.prepare(`SELECT * FROM "${t}"`).all<Record<string, unknown>>();
    for (const r of results) {
      const cols = Object.keys(r);
      lines.push(`INSERT INTO "${t}" (${cols.map((c) => `"${c}"`).join(', ')}) VALUES (${cols.map((c) => sqlValue(r[c])).join(', ')});`);
      rows++;
    }
  }
  lines.push('PRAGMA defer_foreign_keys = OFF;');
  return { sql: lines.join('\n') + '\n', rows };
}

export function backupKey(now: number): string {
  // e.g. backups/goldentwist-2026-11-29T08-00Z.sql (sorts by date)
  return `${BACKUP_PREFIX}goldentwist-${new Date(now).toISOString().slice(0, 16).replace(':', '-')}Z.sql`;
}

export async function listBackups(bucket: R2Bucket) {
  const out: { key: string; size: number; uploaded: number }[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix: BACKUP_PREFIX, cursor });
    for (const o of page.objects) out.push({ key: o.key, size: o.size, uploaded: o.uploaded.getTime() });
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return out.sort((a, b) => b.key.localeCompare(a.key)); // newest first
}

/** Writes a backup now and deletes all but the newest KEEP_BACKUPS. */
export async function runBackup(db: D1Database, bucket: R2Bucket, now = Date.now()) {
  const { sql, rows } = await dumpDatabase(db, now);
  const key = backupKey(now);
  await bucket.put(key, sql, { httpMetadata: { contentType: 'application/sql; charset=utf-8' }, customMetadata: { rows: String(rows) } });
  const all = await listBackups(bucket);
  const old = all.slice(KEEP_BACKUPS).map((b) => b.key);
  if (old.length) await bucket.delete(old);
  await saveSettings(db, { last_backup_at: now });
  return { key, rows, deleted: old.length };
}

/** Called by the cron trigger: back up if the last one is about a week old (or there's none). */
export async function runBackupIfDue(db: D1Database, bucket: R2Bucket, now = Date.now()) {
  const s = await getSettings(db);
  // Small margin so a cron that fires a minute early doesn't skip a week.
  if (s.last_backup_at && now - s.last_backup_at < BACKUP_EVERY_MS - 30 * 60_000) return null;
  return runBackup(db, bucket, now);
}
