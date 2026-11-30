import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { zonedTimeToUtc } from '../src/lib/schedule';
import { getSettings, saveSettings } from '../src/lib/settings';
import { computeStatus, getStoreStatus, runAutoResetIfDue, startNewWeek } from '../src/lib/store';

const ny = (y: number, m: number, d: number, h = 0, mi = 0) => zonedTimeToUtc(y, m, d, h, mi, 'America/New_York');
const WED = ny(2026, 11, 25, 12);
const remaining = async () =>
  (await env.DB.prepare('SELECT id, remaining_qty FROM products ORDER BY id').all<{ id: number; remaining_qty: number }>())
    .results.map((r) => r.remaining_qty);

describe('seed data', () => {
  it('has the three starting products and two shipping options', async () => {
    const { results } = await env.DB.prepare('SELECT name, price_cents FROM products ORDER BY sort_order').all();
    expect(results).toEqual([
      { name: 'Cinnamon Buns (4 count)', price_cents: 1600 },
      { name: 'Pretzel Rolls (half dozen)', price_cents: 1050 },
      { name: 'Pretzel Rolls (full dozen)', price_cents: 1800 },
    ]);
    const ship = await env.DB.prepare('SELECT kind, price_cents FROM shipping_options ORDER BY sort_order').all();
    expect(ship.results).toEqual([
      { kind: 'ship', price_cents: 1500 },
      { kind: 'pickup', price_cents: 0 },
    ]);
  });

  it('defaults: auto reset off, all states allowed, never started (closed)', async () => {
    const s = await getSettings(env.DB);
    expect(s.auto_reset).toBe(false);
    expect(s.allowed_states).toEqual([]);
    expect(s.week_started_at).toBe(0);
    const { status } = await getStoreStatus(env.DB, WED);
    expect(status.state).toBe('closed');
    expect(status.canOrder).toBe(false);
  });
});

describe('store status', () => {
  it('is open after Start New Week, with the cutoff in the banner', async () => {
    await startNewWeek(env.DB, ny(2026, 11, 24, 19));
    const { status } = await getStoreStatus(env.DB, WED);
    expect(status.state).toBe('open');
    expect(status.banner).toBe(
      "Baked fresh Monday · Shipped Tuesday · Order by Saturday 11:59 PM to get this week's batch.",
    );
    expect(status.bakeDateLabel).toBe('Monday, Nov 30');
    expect(status.shipDateLabel).toBe('Tuesday, Dec 1');
  });

  it('shows sold out when every visible product is at zero', async () => {
    const s = await getSettings(env.DB);
    s.week_started_at = ny(2026, 11, 24, 19);
    const st = computeStatus(WED, s, [{ remaining_qty: 0 }, { remaining_qty: 0 }]);
    expect(st.state).toBe('soldout');
    expect(st.headline).toBe('Sold out for this week');
    expect(st.message).toBe('Thank you! Every item is sold out. Check back Tuesday!');
    expect(computeStatus(WED, s, [{ remaining_qty: 0 }, { remaining_qty: 1 }]).state).toBe('open');
  });

  it('pause wins over everything and shows the custom message', async () => {
    await startNewWeek(env.DB, ny(2026, 11, 24, 19));
    await saveSettings(env.DB, { paused: true, pause_message: 'On vacation until Jan 5!' });
    const { status } = await getStoreStatus(env.DB, WED);
    expect(status.state).toBe('paused');
    expect(status.message).toBe('On vacation until Jan 5!');
  });

  it('closes after the cutoff and says when it reopens', async () => {
    await startNewWeek(env.DB, ny(2026, 11, 24, 19));
    const { status } = await getStoreStatus(env.DB, ny(2026, 11, 29, 10));
    expect(status.state).toBe('closed');
    expect(status.message).toBe("Ordering for this week's batch has closed. We reopen Tuesday 6:00 PM.");
  });
});

describe('Start New Week', () => {
  it('resets remaining to batch quantities and bumps the week number', async () => {
    await env.DB.prepare('UPDATE products SET remaining_qty = 3').run();
    const before = await getSettings(env.DB);
    await startNewWeek(env.DB, ny(2026, 11, 24, 19));
    expect(await remaining()).toEqual([24, 20, 12]);
    const after = await getSettings(env.DB);
    expect(after.current_week).toBe(before.current_week + 1);
    expect(after.week_started_at).toBe(ny(2026, 11, 24, 19));
  });

  it('does not unpause a paused store', async () => {
    await saveSettings(env.DB, { paused: true });
    await startNewWeek(env.DB);
    expect((await getSettings(env.DB)).paused).toBe(true);
  });
});

describe('automatic weekly reset (cron)', () => {
  const lastWeek = ny(2026, 11, 24, 18, 5);

  it('does nothing when turned off', async () => {
    await saveSettings(env.DB, { auto_reset: false, week_started_at: lastWeek });
    await env.DB.prepare('UPDATE products SET remaining_qty = 0').run();
    expect(await runAutoResetIfDue(env.DB, ny(2026, 12, 1, 18, 15))).toBe(false);
    expect(await remaining()).toEqual([0, 0, 0]);
  });

  it('resets once at the reopen time, and a second run does nothing', async () => {
    await saveSettings(env.DB, { auto_reset: true, week_started_at: lastWeek });
    await env.DB.prepare('UPDATE products SET remaining_qty = 0').run();
    const week = (await getSettings(env.DB)).current_week;

    expect(await runAutoResetIfDue(env.DB, ny(2026, 12, 1, 17, 45))).toBe(false); // before reopen
    expect(await runAutoResetIfDue(env.DB, ny(2026, 12, 1, 18, 0))).toBe(true);
    expect(await remaining()).toEqual([24, 20, 12]);

    // Customers buy some; the next cron run must NOT reset again.
    await env.DB.prepare('UPDATE products SET remaining_qty = 5').run();
    expect(await runAutoResetIfDue(env.DB, ny(2026, 12, 1, 18, 15))).toBe(false);
    expect(await remaining()).toEqual([5, 5, 5]);
    expect((await getSettings(env.DB)).current_week).toBe(week + 1);
  });

  it('skips if the owner already pressed Start New Week after the cutoff', async () => {
    await saveSettings(env.DB, { auto_reset: true, week_started_at: ny(2026, 11, 30, 15) });
    await env.DB.prepare('UPDATE products SET remaining_qty = 7').run();
    expect(await runAutoResetIfDue(env.DB, ny(2026, 12, 1, 18, 0))).toBe(false);
    expect(await remaining()).toEqual([7, 7, 7]);
  });

  it('the guarded reset is atomic: a stale guard changes nothing', async () => {
    await saveSettings(env.DB, { week_started_at: ny(2026, 11, 30, 15) });
    await env.DB.prepare('UPDATE products SET remaining_qty = 2').run();
    const week = (await getSettings(env.DB)).current_week;
    expect(await startNewWeek(env.DB, ny(2026, 12, 1, 18), ny(2026, 11, 28, 23, 59))).toBe(false);
    expect(await remaining()).toEqual([2, 2, 2]);
    expect((await getSettings(env.DB)).current_week).toBe(week);
  });
});

describe('addresses', () => {
  it('redirects www to the main domain, keeping the path', async () => {
    const { app } = await import('../src/index');
    const res = await app.fetch(new Request('https://www.goldentwist.example/about?x=1'), env);
    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe('https://goldentwist.example/about?x=1');
  });

  it('does not redirect when the browser used another address (e.g. local dev rewrites the URL)', async () => {
    const { app } = await import('../src/index');
    const res = await app.fetch(new Request('https://www.goldentwist.example/api/store', { headers: { host: 'localhost:8787' } }), env);
    expect(res.status).toBe(200);
  });

  it('redirects plain http to https', async () => {
    const { app } = await import('../src/index');
    const res = await app.fetch(new Request('http://goldentwist.example/api/store'), env);
    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe('https://goldentwist.example/api/store');
  });
});
