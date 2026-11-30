/**
 * Weekly schedule math: order cutoff and reopen times, in the bakery's
 * timezone (America/New_York by default). Handles daylight-saving time.
 *
 * The rule that decides whether ordering is open:
 *   Ordering is open only if a week was started (manually with "Start New Week",
 *   or by the automatic reset) AFTER the most recent cutoff.
 *
 * So after Saturday's cutoff the store closes and stays closed until a new
 * week is started. With automatic reset ON, that happens at the reopen time.
 * With it OFF, the store stays closed until the owner presses the button.
 */

export interface WeeklyTime {
  day: number; // 0 = Sunday … 6 = Saturday
  time: string; // "HH:MM" 24-hour
}

export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DAY_MS = 86_400_000;

interface Parts {
  y: number;
  m: number;
  d: number;
  h: number;
  mi: number;
  s: number;
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    fmtCache.set(tz, f);
  }
  return f;
}

/** Wall-clock parts of an instant in a timezone. */
export function zonedParts(instant: number, tz: string): Parts {
  const out: Record<string, number> = {};
  for (const p of formatter(tz).formatToParts(new Date(instant))) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return { y: out.year!, m: out.month!, d: out.day!, h: out.hour! % 24, mi: out.minute!, s: out.second! };
}

function offsetMs(instant: number, tz: string): number {
  const whole = Math.floor(instant / 1000) * 1000;
  const p = zonedParts(whole, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - whole;
}

/** Converts a wall-clock time in `tz` to a UTC instant (ms). */
export function zonedTimeToUtc(y: number, m: number, d: number, h: number, mi: number, tz: string): number {
  const guess = Date.UTC(y, m - 1, d, h, mi);
  const off1 = offsetMs(guess, tz);
  let utc = guess - off1;
  const off2 = offsetMs(utc, tz);
  if (off2 !== off1) utc = guess - off2;
  return utc;
}

export function parseTime(time: string): { h: number; mi: number } {
  const m = /^(\d{1,2}):(\d{2})$/.exec(time);
  if (!m) throw new Error(`Bad time "${time}"`);
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h > 23 || mi > 59) throw new Error(`Bad time "${time}"`);
  return { h, mi };
}

export function isValidTime(time: string): boolean {
  try {
    parseTime(time);
    return true;
  } catch {
    return false;
  }
}

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function occurrence(now: number, wt: WeeklyTime, tz: string, direction: -1 | 1): number {
  const { h, mi } = parseTime(wt.time);
  const local = zonedParts(now, tz);
  const base = Date.UTC(local.y, local.m - 1, local.d);
  for (let k = 0; k <= 8; k++) {
    const date = new Date(base + direction * k * DAY_MS);
    if (date.getUTCDay() !== wt.day) continue;
    const inst = zonedTimeToUtc(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), h, mi, tz);
    if (direction === -1 ? inst <= now : inst > now) return inst;
  }
  throw new Error('unreachable');
}

/** Most recent occurrence at or before `now`. */
export function lastOccurrence(now: number, wt: WeeklyTime, tz: string): number {
  return occurrence(now, wt, tz, -1);
}

/** Next occurrence strictly after `now`. */
export function nextOccurrence(now: number, wt: WeeklyTime, tz: string): number {
  return occurrence(now, wt, tz, 1);
}

export interface ScheduleInput {
  cutoff: WeeklyTime;
  reopen: WeeklyTime;
  timezone: string;
  weekStartedAt: number;
  autoReset: boolean;
}

export interface ScheduleState {
  lastCutoff: number;
  nextCutoff: number;
  lastReopen: number;
  nextReopen: number;
  /** A week was started after the last cutoff, so ordering is open (unless paused or sold out). */
  orderingOpen: boolean;
  /** Now is between the reopen time and the cutoff. */
  inReopenWindow: boolean;
  /** The automatic reset should run now. */
  autoResetDue: boolean;
}

export function computeSchedule(now: number, s: ScheduleInput): ScheduleState {
  const lastCutoff = lastOccurrence(now, s.cutoff, s.timezone);
  const nextCutoff = nextOccurrence(now, s.cutoff, s.timezone);
  const lastReopen = lastOccurrence(now, s.reopen, s.timezone);
  const nextReopen = nextOccurrence(now, s.reopen, s.timezone);
  const inReopenWindow = lastReopen > lastCutoff;
  const startedSinceCutoff = s.weekStartedAt > lastCutoff;
  return {
    lastCutoff,
    nextCutoff,
    lastReopen,
    nextReopen,
    orderingOpen: startedSinceCutoff,
    inReopenWindow,
    autoResetDue: s.autoReset && inReopenWindow && !startedSinceCutoff,
  };
}

/** "Saturday 11:59 PM" */
export function formatWeekdayTime(instant: number, tz: string): string {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long', hour: 'numeric', minute: '2-digit' });
  const parts = f.formatToParts(new Date(instant));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('weekday')} ${get('hour')}:${get('minute')} ${get('dayPeriod')}`.trim();
}

/** "Tuesday" */
export function formatWeekday(instant: number, tz: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long' }).format(new Date(instant));
}

/** "Tuesday, Dec 2" */
export function formatDate(instant: number, tz: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long', month: 'short', day: 'numeric' }).format(
    new Date(instant),
  );
}
