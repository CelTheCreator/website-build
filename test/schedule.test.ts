import { describe, expect, it } from 'vitest';
import {
  computeSchedule,
  formatWeekdayTime,
  lastOccurrence,
  nextOccurrence,
  zonedTimeToUtc,
} from '../src/lib/schedule';

const TZ = 'America/New_York';
const CUTOFF = { day: 6, time: '23:59' }; // Saturday 11:59 PM
const REOPEN = { day: 2, time: '18:00' }; // Tuesday 6:00 PM
const ny = (y: number, m: number, d: number, h = 0, mi = 0) => zonedTimeToUtc(y, m, d, h, mi, TZ);

// Reference week (EST, UTC-5): Sat Nov 28 2026, Sun 29, Mon 30, Tue Dec 1.
describe('zonedTimeToUtc', () => {
  it('handles standard and daylight time', () => {
    expect(new Date(ny(2026, 12, 1, 18, 0)).toISOString()).toBe('2026-12-01T23:00:00.000Z'); // EST
    expect(new Date(ny(2026, 7, 4, 18, 0)).toISOString()).toBe('2026-07-04T22:00:00.000Z'); // EDT
  });
});

describe('weekly occurrences', () => {
  it('finds the last and next Saturday cutoff', () => {
    const wedNoon = ny(2026, 11, 25, 12);
    expect(lastOccurrence(wedNoon, CUTOFF, TZ)).toBe(ny(2026, 11, 21, 23, 59));
    expect(nextOccurrence(wedNoon, CUTOFF, TZ)).toBe(ny(2026, 11, 28, 23, 59));
  });

  it('treats the exact cutoff minute as having passed', () => {
    const atCutoff = ny(2026, 11, 28, 23, 59);
    expect(lastOccurrence(atCutoff, CUTOFF, TZ)).toBe(atCutoff);
    expect(nextOccurrence(atCutoff, CUTOFF, TZ)).toBe(ny(2026, 12, 5, 23, 59));
  });

  it('is correct across the November DST change', () => {
    // DST ended Sun Nov 1 2026, 2 AM. Saturday Oct 31 cutoff was in EDT (UTC-4).
    const mon = ny(2026, 11, 2, 9);
    expect(new Date(lastOccurrence(mon, CUTOFF, TZ)).toISOString()).toBe('2026-11-01T03:59:00.000Z');
    // Next Saturday is in EST (UTC-5).
    expect(new Date(nextOccurrence(mon, CUTOFF, TZ)).toISOString()).toBe('2026-11-08T04:59:00.000Z');
  });

  it('is correct across the March DST change', () => {
    // DST starts Sun Mar 8 2026. Cutoff Sat Mar 7 is EST; Tuesday reopen Mar 10 is EDT.
    const sun = ny(2026, 3, 8, 12);
    expect(new Date(lastOccurrence(sun, CUTOFF, TZ)).toISOString()).toBe('2026-03-08T04:59:00.000Z');
    expect(new Date(nextOccurrence(sun, REOPEN, TZ)).toISOString()).toBe('2026-03-10T22:00:00.000Z');
  });

  it('formats labels in plain English', () => {
    expect(formatWeekdayTime(ny(2026, 11, 28, 23, 59), TZ)).toBe('Saturday 11:59 PM');
    expect(formatWeekdayTime(ny(2026, 12, 1, 18, 0), TZ)).toBe('Tuesday 6:00 PM');
  });
});

describe('computeSchedule: open/closed rule', () => {
  const base = { cutoff: CUTOFF, reopen: REOPEN, timezone: TZ };
  const weekStarted = ny(2026, 11, 24, 18, 5); // Tue Nov 24, 6:05 PM

  it('is open mid-week after a new week was started', () => {
    const s = computeSchedule(ny(2026, 11, 26, 10), { ...base, weekStartedAt: weekStarted, autoReset: false });
    expect(s.orderingOpen).toBe(true);
    expect(s.autoResetDue).toBe(false);
  });

  it('is still open one minute before the cutoff', () => {
    const s = computeSchedule(ny(2026, 11, 28, 23, 58), { ...base, weekStartedAt: weekStarted, autoReset: false });
    expect(s.orderingOpen).toBe(true);
  });

  it('closes at the cutoff', () => {
    const s = computeSchedule(ny(2026, 11, 28, 23, 59), { ...base, weekStartedAt: weekStarted, autoReset: false });
    expect(s.orderingOpen).toBe(false);
    expect(s.inReopenWindow).toBe(false);
  });

  it('with auto reset OFF, stays closed after the reopen time until a week is started', () => {
    const wed = ny(2026, 12, 2, 9);
    const s = computeSchedule(wed, { ...base, weekStartedAt: weekStarted, autoReset: false });
    expect(s.inReopenWindow).toBe(true);
    expect(s.orderingOpen).toBe(false);
    expect(s.autoResetDue).toBe(false);
  });

  it('with auto reset ON, a reset is due at the reopen time (not before)', () => {
    const opts = { ...base, weekStartedAt: weekStarted, autoReset: true };
    expect(computeSchedule(ny(2026, 12, 1, 17, 59), opts).autoResetDue).toBe(false);
    expect(computeSchedule(ny(2026, 12, 1, 18, 0), opts).autoResetDue).toBe(true);
  });

  it('a manual "Start New Week" after the cutoff opens ordering and cancels the automatic reset', () => {
    const mondayPress = ny(2026, 11, 30, 15);
    const s = computeSchedule(ny(2026, 12, 1, 18, 30), { ...base, weekStartedAt: mondayPress, autoReset: true });
    expect(s.orderingOpen).toBe(true);
    expect(s.autoResetDue).toBe(false);
  });

  it('never-started store is closed', () => {
    const s = computeSchedule(ny(2026, 11, 26, 10), { ...base, weekStartedAt: 0, autoReset: false });
    expect(s.orderingOpen).toBe(false);
  });
});
