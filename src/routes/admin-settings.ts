import type { Hono } from 'hono';
import type { Env } from '../env';
import { BACKUP_PREFIX, listBackups, runBackup } from '../lib/backup';
import { DAY_NAMES, isValidTime } from '../lib/schedule';
import { getSettings, saveSettings, type Settings } from '../lib/settings';
import { US_STATES, isUsState } from '../lib/states';
import { listShippingOptions, type ShippingOptionRow } from '../lib/store';
import { bool, email, fail, int, text } from '../lib/validate';

/** The settings the owner can change, each with its own check. */
const EDITABLE: { [K in keyof Settings]?: (v: unknown) => Settings[K] } = {
  store_name: (v) => text(v, 'Store name', 1, 80),
  cutoff_day: (v) => int(v, 'Cutoff day', 0, 6),
  cutoff_time: (v) => (typeof v === 'string' && isValidTime(v) ? v : fail('Please choose a cutoff time.')),
  reopen_day: (v) => int(v, 'Reopen day', 0, 6),
  reopen_time: (v) => (typeof v === 'string' && isValidTime(v) ? v : fail('Please choose a reopen time.')),
  auto_reset: (v) => bool(v, 'Automatic weekly reset'),
  banner_text: (v) => text(v, 'Banner text', 1, 300),
  pause_message: (v) => text(v, 'Pause message', 1, 300),
  low_stock_threshold: (v) => int(v, '"Only a few left" number', 0, 100),
  allowed_states: (v) => {
    if (!Array.isArray(v)) fail('Please choose states.');
    const codes = [...new Set((v as unknown[]).map((x) => String(x).toUpperCase()))];
    for (const c of codes) if (!isUsState(c)) fail(`Unknown state: ${c}`);
    return codes.sort();
  },
  contact_email: (v) => email(v, 'Contact email'),
  contact_phone: (v) => {
    const t = text(v ?? '', 'Phone', 0, 30);
    if (t && !/^[0-9+().\s-]{7,30}$/.test(t)) fail('That phone number doesn’t look right.');
    return t;
  },
  about_text: (v) => text(v, 'About text', 0, 5000),
  faq_text: (v) => text(v, 'FAQ text', 0, 8000),
  shipping_policy_text: (v) => text(v, 'Shipping policy', 1, 5000),
  refund_policy_text: (v) => text(v, 'Refund policy', 1, 5000),
  stripe_tax_enabled: (v) => bool(v, 'Sales tax'),
  meet_enabled: (v) => bool(v, 'Show the Meet Sam card'),
  meet_title: (v) => text(v, 'Headline', 1, 80),
  meet_tagline: (v) => text(v ?? '', 'Tagline', 0, 120),
  meet_bio: (v) => text(v, 'About you', 1, 1200),
  meet_photo_url: (v) => {
    if (typeof v !== 'string' || !(/^\/photos\/[A-Za-z0-9_-]+\.(webp|jpg|jpeg|png)$/.test(v) || /^\/img\/[a-z0-9-]+\.svg$/.test(v))) fail('That photo is not valid. Please upload it again.');
    return v as string;
  },
  meet_facts: (v) => {
    if (!Array.isArray(v) || v.length > 4) fail('Please have up to 4 fun facts.');
    return (v as Record<string, unknown>[])
      .map((f, i) => ({ label: text(f?.label ?? '', `Fact ${i + 1} label`, 0, 40), value: text(f?.value ?? '', `Fact ${i + 1}`, 0, 160) }))
      .filter((f) => f.label && f.value);
  },
  shipped_email_enabled: (v) => bool(v, 'Shipped emails'),
};

function editableView(s: Settings) {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(EDITABLE)) out[k] = s[k as keyof Settings];
  return out;
}

function parseShipping(b: Record<string, unknown>) {
  const kind = b.kind === 'pickup' ? 'pickup' : b.kind === 'ship' ? 'ship' : fail('Choose shipping or pickup.');
  return {
    // Pickup is always a flat price; shipping can be flat or by distance.
    pricing: (kind === 'ship' && b.pricing === 'distance' ? 'distance' : 'flat') as 'flat' | 'distance',
    label: text(b.label, 'Name', 1, 60),
    description: text(b.description ?? '', 'Description', 0, 200),
    price_cents: int(b.priceCents, 'Price (in cents)', 0, 100_000),
    kind: kind as 'ship' | 'pickup',
    enabled: b.enabled === false ? 0 : 1,
    sort_order: int(b.sortOrder ?? 0, 'Position', -1000, 1000),
  };
}

const presentShipping = (o: ShippingOptionRow) => ({
  id: o.id,
  label: o.label,
  description: o.description,
  priceCents: o.price_cents,
  kind: o.kind,
  pricing: o.pricing,
  enabled: !!o.enabled,
  sortOrder: o.sort_order,
});

async function jsonBody(c: { req: { json: () => Promise<unknown> } }) {
  const b = await c.req.json().catch(() => null);
  if (!b || typeof b !== 'object' || Array.isArray(b)) fail('Something went wrong sending that. Please try again.');
  return b as Record<string, unknown>;
}

export function registerSettingsRoutes(r: Hono<{ Bindings: Env }>) {
  r.get('/admin/api/settings', async (c) => {
    const s = await getSettings(c.env.DB);
    return c.json({
      settings: editableView(s),
      shipping: (await listShippingOptions(c.env.DB, { includeDisabled: true })).map(presentShipping),
      states: Object.entries(US_STATES).map(([code, name]) => ({ code, name })),
      days: DAY_NAMES,
      emailSetUp: !!c.env.RESEND_API_KEY,
    });
  });

  r.put('/admin/api/settings', async (c) => {
    const b = await jsonBody(c);
    const update: Partial<Settings> = {};
    for (const [k, v] of Object.entries(b)) {
      const check = EDITABLE[k as keyof Settings];
      if (!check) fail(`“${k}” can’t be changed here.`);
      (update as Record<string, unknown>)[k] = check!(v);
    }
    const merged = { ...(await getSettings(c.env.DB)), ...update };
    if (merged.cutoff_day === merged.reopen_day && merged.cutoff_time === merged.reopen_time) {
      fail('The cutoff and reopen times can’t be the same.');
    }
    await saveSettings(c.env.DB, update);
    return c.json({ ok: true, settings: editableView(merged) });
  });

  r.post('/admin/api/shipping', async (c) => {
    const o = parseShipping(await jsonBody(c));
    await c.env.DB.prepare('INSERT INTO shipping_options (label, description, price_cents, kind, enabled, sort_order, pricing) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(o.label, o.description, o.price_cents, o.kind, o.enabled, o.sort_order, o.pricing)
      .run();
    return c.json({ ok: true });
  });

  r.put('/admin/api/shipping/:id', async (c) => {
    const id = int(c.req.param('id'), 'Option', 1, 1e9);
    const o = parseShipping(await jsonBody(c));
    const res = await c.env.DB.prepare(
      'UPDATE shipping_options SET label = ?, description = ?, price_cents = ?, kind = ?, enabled = ?, sort_order = ?, pricing = ? WHERE id = ?',
    )
      .bind(o.label, o.description, o.price_cents, o.kind, o.enabled, o.sort_order, o.pricing, id)
      .run();
    if (!res.meta.changes) return c.json({ error: 'That option no longer exists.' }, 404);
    const left = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM shipping_options WHERE enabled = 1').first<{ n: number }>();
    return c.json({ ok: true, warning: left?.n ? undefined : 'Heads up: with no options turned on, customers can’t check out.' });
  });

  r.delete('/admin/api/shipping/:id', async (c) => {
    const id = int(c.req.param('id'), 'Option', 1, 1e9);
    const count = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM shipping_options').first<{ n: number }>();
    if ((count?.n ?? 0) <= 1) fail('You need at least one shipping or pickup option.');
    await c.env.DB.prepare('DELETE FROM shipping_options WHERE id = ?').bind(id).run();
    return c.json({ ok: true });
  });

  // ---- Backups ----
  r.get('/admin/api/backups', async (c) => {
    const s = await getSettings(c.env.DB);
    return c.json({ lastBackupAt: s.last_backup_at || null, backups: await listBackups(c.env.BACKUPS) });
  });

  r.post('/admin/api/backups', async (c) => {
    return c.json({ ok: true, ...(await runBackup(c.env.DB, c.env.BACKUPS)) });
  });

  r.get('/admin/api/backups/download', async (c) => {
    const key = c.req.query('key') ?? '';
    if (!key.startsWith(BACKUP_PREFIX) || !/^backups\/goldentwist-[0-9T-]+Z\.sql$/.test(key)) return c.json({ error: 'Not found' }, 404);
    const obj = await c.env.BACKUPS.get(key);
    if (!obj) return c.json({ error: 'Not found' }, 404);
    return new Response(obj.body, {
      headers: {
        'Content-Type': 'application/sql; charset=utf-8',
        'Content-Disposition': `attachment; filename="${key.slice(BACKUP_PREFIX.length)}"`,
        'Cache-Control': 'no-store',
      },
    });
  });
}
