import { getSettings, setSettingStatement, type Settings } from './settings';
import {
  computeSchedule,
  formatDate,
  formatWeekday,
  formatWeekdayTime,
  nextOccurrence,
  type ScheduleState,
} from './schedule';

export const BAKE_DAY = 1; // Monday
export const SHIP_DAY = 2; // Tuesday

export type StoreState = 'open' | 'soldout' | 'closed' | 'paused';

export interface ProductRow {
  id: number;
  name: string;
  description: string;
  price_cents: number;
  photo_url: string | null;
  batch_qty: number;
  remaining_qty: number;
  sort_order: number;
  visible: number;
}

export interface ShippingOptionRow {
  id: number;
  label: string;
  description: string;
  price_cents: number;
  kind: 'ship' | 'pickup';
  enabled: number;
  sort_order: number;
  pricing: 'flat' | 'distance';
}

export interface StoreStatus {
  state: StoreState;
  headline: string;
  message: string;
  banner: string;
  cutoffLabel: string;
  reopenLabel: string;
  bakeDateLabel: string;
  shipDateLabel: string;
  canOrder: boolean;
}

export function scheduleFor(now: number, s: Settings): ScheduleState {
  return computeSchedule(now, {
    cutoff: { day: s.cutoff_day, time: s.cutoff_time },
    reopen: { day: s.reopen_day, time: s.reopen_time },
    timezone: s.timezone,
    weekStartedAt: s.week_started_at,
    autoReset: s.auto_reset,
  });
}

/** Bake and ship dates for an order placed at `at` (the batch after the next cutoff). */
export function batchDatesFor(at: number, s: Settings): { bake: number; ship: number } {
  const cutoff = nextOccurrence(at, { day: s.cutoff_day, time: s.cutoff_time }, s.timezone);
  const bake = nextOccurrence(cutoff, { day: BAKE_DAY, time: '12:00' }, s.timezone);
  const ship = nextOccurrence(bake, { day: SHIP_DAY, time: '12:00' }, s.timezone);
  return { bake, ship };
}

export function computeStatus(now: number, s: Settings, visibleProducts: Pick<ProductRow, 'remaining_qty'>[]): StoreStatus {
  const sched = scheduleFor(now, s);
  const tz = s.timezone;
  const cutoffLabel = formatWeekdayTime(sched.nextCutoff, tz);
  const reopenDay = formatWeekday(sched.nextReopen, tz);
  const reopenLabel = formatWeekdayTime(sched.nextReopen, tz);
  const dates = batchDatesFor(now, s);
  const banner = s.banner_text.replaceAll('{cutoff}', cutoffLabel).replaceAll('{reopen}', reopenLabel);
  const base = {
    banner,
    cutoffLabel,
    reopenLabel,
    bakeDateLabel: formatDate(dates.bake, tz),
    shipDateLabel: formatDate(dates.ship, tz),
  };

  if (s.paused) {
    return { ...base, state: 'paused', canOrder: false, headline: 'Taking a little break', message: s.pause_message };
  }
  if (!sched.orderingOpen) {
    const message = sched.inReopenWindow
      ? "We're getting this week's batch ready. Check back soon!"
      : `Ordering for this week's batch has closed. We reopen ${reopenLabel}.`;
    return { ...base, state: 'closed', canOrder: false, headline: 'Closed until next week', message };
  }
  const anyLeft = visibleProducts.some((p) => p.remaining_qty > 0);
  if (!anyLeft) {
    return {
      ...base,
      state: 'soldout',
      canOrder: false,
      headline: 'Sold out for this week',
      message: `Thank you! Every item is sold out. Check back ${reopenDay}!`,
    };
  }
  return {
    ...base,
    state: 'open',
    canOrder: true,
    headline: 'Now taking orders',
    message: `Order by ${cutoffLabel} to get this week's batch.`,
  };
}

export async function listProducts(db: D1Database, opts: { includeHidden?: boolean } = {}): Promise<ProductRow[]> {
  const where = opts.includeHidden ? '' : 'WHERE visible = 1';
  const { results } = await db
    .prepare(`SELECT * FROM products ${where} ORDER BY sort_order, id`)
    .all<ProductRow>();
  return results;
}

export async function listShippingOptions(db: D1Database, opts: { includeDisabled?: boolean } = {}) {
  const where = opts.includeDisabled ? '' : 'WHERE enabled = 1';
  const { results } = await db
    .prepare(`SELECT * FROM shipping_options ${where} ORDER BY sort_order, id`)
    .all<ShippingOptionRow>();
  return results;
}

export async function getStoreStatus(db: D1Database, now = Date.now()) {
  const [settings, products] = await Promise.all([getSettings(db), listProducts(db)]);
  return { settings, products, status: computeStatus(now, settings, products) };
}

/**
 * "Start New Week": every product's remaining quantity goes back to its batch
 * quantity, the week number goes up by one, and ordering opens.
 * Pause is left alone on purpose. A paused store stays paused.
 *
 * With `onlyIfNotStartedSince`, the reset only happens if no week has been
 * started since that time. The whole batch is atomic, and each statement
 * checks the same condition, so two overlapping cron runs can't double-reset.
 */
export async function startNewWeek(
  db: D1Database,
  now = Date.now(),
  onlyIfNotStartedSince?: number,
): Promise<boolean> {
  const guardSql =
    onlyIfNotStartedSince === undefined
      ? ''
      : ` AND (SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'week_started_at') <= ${Math.floor(onlyIfNotStartedSince)}`;
  const guardWhere = onlyIfNotStartedSince === undefined ? '' : ` WHERE 1=1${guardSql}`;

  const results = await db.batch([
    db.prepare(`UPDATE products SET remaining_qty = batch_qty, updated_at = ?${guardWhere}`).bind(now),
    db
      .prepare(
        `UPDATE settings SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = 'current_week'${guardSql}`,
      ),
    // Must be last: the guard above reads week_started_at.
    db.prepare(`UPDATE settings SET value = ? WHERE key = 'week_started_at'${guardSql}`).bind(String(now)),
  ]);
  return (results[2]?.meta.changes ?? 0) > 0;
}

/** Called by the cron trigger. Runs the automatic weekly reset if it's turned on and due. */
export async function runAutoResetIfDue(db: D1Database, now = Date.now()): Promise<boolean> {
  const s = await getSettings(db);
  const sched = scheduleFor(now, s);
  if (!sched.autoResetDue) return false;
  return startNewWeek(db, now, sched.lastCutoff);
}

export { setSettingStatement };
