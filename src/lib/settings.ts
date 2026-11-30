/** Store settings, kept as key/value rows in the `settings` table. */

export interface Settings {
  store_name: string;
  tagline: string;
  cutoff_day: number; // 0 = Sunday … 6 = Saturday
  cutoff_time: string; // "HH:MM", 24-hour
  reopen_day: number;
  reopen_time: string;
  timezone: string;
  auto_reset: boolean;
  paused: boolean;
  pause_message: string;
  banner_text: string;
  low_stock_threshold: number;
  allowed_states: string[]; // empty = all states
  contact_email: string;
  contact_phone: string;
  stripe_tax_enabled: boolean;
  shipped_email_enabled: boolean;
  current_week: number;
  week_started_at: number;
  last_backup_at: number;
  about_text: string;
  faq_text: string;
  shipping_policy_text: string;
  refund_policy_text: string;
  admin_password_hash: string; // set when the owner changes the password
  // "Meet Sam" card (home page hero + About page)
  meet_enabled: boolean;
  meet_title: string;
  meet_tagline: string;
  meet_bio: string;
  meet_photo_url: string;
  meet_facts: MeetFact[];
}

export interface MeetFact {
  label: string;
  value: string;
}

export const DEFAULT_SETTINGS: Settings = {
  store_name: 'Golden Twist Bakery',
  tagline: '',
  cutoff_day: 6,
  cutoff_time: '23:59',
  reopen_day: 2,
  reopen_time: '18:00',
  timezone: 'America/New_York',
  auto_reset: false,
  paused: false,
  pause_message: "We're taking a short break. Check back soon!",
  banner_text: "Baked fresh Monday · Shipped Tuesday · Order by {cutoff} to get this week's batch.",
  low_stock_threshold: 5,
  allowed_states: [],
  contact_email: 'hello@goldentwist.example',
  contact_phone: '',
  stripe_tax_enabled: false,
  shipped_email_enabled: true,
  current_week: 1,
  week_started_at: 0,
  last_backup_at: 0,
  about_text: '',
  faq_text: '',
  shipping_policy_text: '',
  refund_policy_text: '',
  admin_password_hash: '',
  meet_enabled: false,
  meet_title: '',
  meet_tagline: '',
  meet_bio: '',
  meet_photo_url: '',
  meet_facts: [],
};

type Kind = 'string' | 'int' | 'bool' | 'states' | 'facts';
const KINDS: Record<keyof Settings, Kind> = {
  store_name: 'string', tagline: 'string', cutoff_day: 'int', cutoff_time: 'string',
  reopen_day: 'int', reopen_time: 'string', timezone: 'string', auto_reset: 'bool',
  paused: 'bool', pause_message: 'string', banner_text: 'string', low_stock_threshold: 'int',
  allowed_states: 'states', contact_email: 'string', contact_phone: 'string',
  stripe_tax_enabled: 'bool', shipped_email_enabled: 'bool', current_week: 'int',
  week_started_at: 'int', last_backup_at: 'int', about_text: 'string', faq_text: 'string',
  shipping_policy_text: 'string', refund_policy_text: 'string', admin_password_hash: 'string',
  meet_enabled: 'bool', meet_title: 'string', meet_tagline: 'string', meet_bio: 'string', meet_photo_url: 'string',
  meet_facts: 'facts',
};

function parse(kind: Kind, raw: string): unknown {
  switch (kind) {
    case 'int': {
      const n = Number.parseInt(raw, 10);
      return Number.isFinite(n) ? n : undefined;
    }
    case 'bool':
      return raw === '1' || raw === 'true';
    case 'states':
      return raw.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
    case 'facts': {
      try {
        const v = JSON.parse(raw);
        return Array.isArray(v)
          ? v.filter((f) => f && typeof f.label === 'string' && typeof f.value === 'string').map((f) => ({ label: f.label, value: f.value }))
          : [];
      } catch {
        return [];
      }
    }
    default:
      return raw;
  }
}

export function serialize(key: keyof Settings, value: unknown): string {
  const kind = KINDS[key];
  if (kind === 'bool') return value ? '1' : '0';
  if (kind === 'states') return (value as string[]).join(',');
  if (kind === 'facts') return JSON.stringify(value);
  return String(value);
}

export async function getSettings(db: D1Database): Promise<Settings> {
  const { results } = await db.prepare('SELECT key, value FROM settings').all<{ key: string; value: string }>();
  const s: Settings = { ...DEFAULT_SETTINGS, allowed_states: [], meet_facts: [] };
  for (const row of results) {
    if (!(row.key in KINDS)) continue;
    const key = row.key as keyof Settings;
    const v = parse(KINDS[key], row.value);
    if (v !== undefined) (s as unknown as Record<string, unknown>)[key] = v;
  }
  return s;
}

export function setSettingStatement(db: D1Database, key: keyof Settings, value: unknown): D1PreparedStatement {
  return db
    .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value')
    .bind(key, serialize(key, value));
}

export async function saveSettings(db: D1Database, values: Partial<Settings>): Promise<void> {
  const stmts = Object.entries(values).map(([k, v]) => setSettingStatement(db, k as keyof Settings, v));
  if (stmts.length) await db.batch(stmts);
}
