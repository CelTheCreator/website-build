import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from '../src/lib/password';
import { getSettings, saveSettings } from '../src/lib/settings';
import { ADMIN_PASSWORD, adminClient, openWeek, stock } from './helpers';

describe('password hashing', () => {
  it('verifies the right password and rejects others', async () => {
    const h = await hashPassword('Cinnamon roll 42');
    expect(h).toMatch(/^pbkdf2\$50000\$/);
    expect(await verifyPassword('Cinnamon roll 42', h)).toBe(true);
    expect(await verifyPassword('cinnamon roll 42', h)).toBe(false);
    expect(await verifyPassword('', h)).toBe(false);
    expect(await verifyPassword('x', 'garbage')).toBe(false);
    expect(await hashPassword('same')).not.toBe(await hashPassword('same')); // salted
  });
});

describe('login', () => {
  it('logs in with the right password and sets a secure session cookie', async () => {
    const a = adminClient();
    expect((await a.req('/admin/api/me')).body).toMatchObject({ loggedIn: false, setUp: true, testMode: true });
    const res = await a.login();
    expect(res.status).toBe(200);
    expect(res.setCookie).toMatch(/^__Host-pm_admin=/);
    expect(res.setCookie).toMatch(/HttpOnly/);
    expect(res.setCookie).toMatch(/Secure/);
    expect(res.setCookie).toMatch(/SameSite=Strict/);
    expect(res.setCookie).toMatch(/Path=\//);
    expect((await a.req('/admin/api/me')).body.loggedIn).toBe(true);
    // Only a hash of the token is stored.
    const row = await env.DB.prepare('SELECT token_hash FROM admin_sessions').first<{ token_hash: string }>();
    expect(a.cookie).not.toContain(row!.token_hash);
  });

  it('rejects a wrong password', async () => {
    const a = adminClient();
    const res = await a.login('nope');
    expect(res.status).toBe(401);
    expect(res.body.error).toBe("That password didn't work. Please try again.");
    expect((await a.req('/admin/api/week')).status).toBe(401);
  });

  it('locks out after 5 wrong tries from the same place, even with the right password', async () => {
    const a = adminClient('198.51.100.1');
    for (let i = 0; i < 5; i++) expect((await a.login('wrong')).status).toBe(401);
    const locked = await a.login(ADMIN_PASSWORD);
    expect(locked.status).toBe(429);
    expect(locked.body.error).toContain('wait 15 minutes');
    // Someone else (different IP) can still log in.
    expect((await adminClient('198.51.100.2').login()).status).toBe(200);
  });

  it('also locks out when many places guess at once (50 failures in 15 minutes)', async () => {
    const now = Date.now();
    await env.DB.batch(
      Array.from({ length: 50 }, (_, i) =>
        env.DB.prepare('INSERT INTO login_attempts (ip, attempted_at) VALUES (?, ?)').bind(`10.0.0.${i}`, now),
      ),
    );
    expect((await adminClient('203.0.113.99').login()).status).toBe(429);
  });

  it('old failures (over 15 minutes ago) do not count', async () => {
    const old = Date.now() - 16 * 60_000;
    await env.DB.batch(
      Array.from({ length: 5 }, () => env.DB.prepare('INSERT INTO login_attempts (ip, attempted_at) VALUES (?, ?)').bind('192.0.2.50', old)),
    );
    expect((await adminClient().login()).status).toBe(200);
  });

  it('logout ends the session', async () => {
    const a = adminClient();
    await a.login();
    const saved = a.cookie;
    await a.req('/admin/api/logout', { method: 'POST' });
    a.cookie = saved; // even if the old cookie is replayed
    expect((await a.req('/admin/api/week')).status).toBe(401);
  });

  it('expired sessions are refused', async () => {
    const a = adminClient();
    await a.login();
    await env.DB.prepare('UPDATE admin_sessions SET expires_at = ?').bind(Date.now() - 1).run();
    expect((await a.req('/admin/api/week')).status).toBe(401);
  });

  it('refuses changes sent from another website (CSRF), or with no Origin', async () => {
    const a = adminClient();
    await a.login();
    const evil = await a.req('/admin/api/week/start', { method: 'POST', origin: 'https://evil.example' });
    expect(evil.status).toBe(403);
    const none = await a.req('/admin/api/week/start', { method: 'POST', origin: null });
    expect(none.status).toBe(403);
    const lookAlike = await a.req('/admin/api/week/start', { method: 'POST', origin: 'https://goldentwist.example.evil.example' });
    expect(lookAlike.status).toBe(403);
    const garbage = await a.req('/admin/api/week/start', { method: 'POST', origin: 'not a url' });
    expect(garbage.status).toBe(403);
  });

  it('every admin API needs a session', async () => {
    const a = adminClient();
    for (const [method, path] of [
      ['GET', '/admin/api/week'], ['POST', '/admin/api/week/start'], ['POST', '/admin/api/pause'],
      ['GET', '/admin/api/products'], ['POST', '/admin/api/products'], ['PUT', '/admin/api/products/1'],
      ['DELETE', '/admin/api/products/1'], ['POST', '/admin/api/photos'], ['POST', '/admin/api/password'],
    ]) {
      expect((await a.req(path!, method === 'GET' ? { method } : { method, json: {} })).status, `${method} ${path}`).toBe(401);
    }
  });
});

describe('change password', () => {
  it('requires the current password, stores the new hash in D1, and signs out other devices', async () => {
    const phone = adminClient('192.0.2.1');
    const laptop = adminClient('192.0.2.2');
    await phone.login();
    await laptop.login();
    expect((await phone.req('/admin/api/password', { method: 'POST', json: { current: 'wrong', next: 'new password 123' } })).status).toBe(400);
    expect((await phone.req('/admin/api/password', { method: 'POST', json: { current: ADMIN_PASSWORD, next: 'short' } })).status).toBe(400);
    const ok = await phone.req('/admin/api/password', { method: 'POST', json: { current: ADMIN_PASSWORD, next: 'new password 123' } });
    expect(ok.status).toBe(200);
    expect((await getSettings(env.DB)).admin_password_hash).toMatch(/^pbkdf2\$/);
    expect((await phone.req('/admin/api/week')).status).toBe(200); // this device stays in
    expect((await laptop.req('/admin/api/week')).status).toBe(401); // others signed out
    expect((await adminClient('192.0.2.3').login(ADMIN_PASSWORD)).status).toBe(401); // old password gone
    expect((await adminClient('192.0.2.4').login('new password 123')).status).toBe(200);
  });

  it('a D1 hash (set by reset-password) overrides the starting secret', async () => {
    await saveSettings(env.DB, { admin_password_hash: await hashPassword('reset by son 2026') });
    expect((await adminClient('192.0.2.5').login(ADMIN_PASSWORD)).status).toBe(401);
    expect((await adminClient('192.0.2.6').login('reset by son 2026')).status).toBe(200);
  });
});

describe('this week: Start New Week and Pause', () => {
  it('Start New Week resets stock and opens the store', async () => {
    const a = adminClient();
    await a.login();
    await env.DB.prepare('UPDATE products SET remaining_qty = 1').run();
    expect((await a.req('/admin/api/week')).body.status.state).toBe('closed');
    expect((await a.req('/admin/api/week/start', { method: 'POST' })).status).toBe(200);
    expect(await stock()).toEqual([24, 20, 12]);
    const week = (await a.req('/admin/api/week')).body;
    expect(week.status.state).toBe('open');
    expect(week.products[0]).toMatchObject({ name: 'Cinnamon Buns (4 count)', batchQty: 24, remainingQty: 24, sold: 0, held: 0 });
  });

  it('Pause with a message, then reopen', async () => {
    await openWeek();
    const a = adminClient();
    await a.login();
    await a.req('/admin/api/pause', { method: 'POST', json: { paused: true, message: 'Back January 5!' } });
    let w = (await a.req('/admin/api/week')).body;
    expect(w.status).toMatchObject({ state: 'paused', message: 'Back January 5!' });
    await a.req('/admin/api/pause', { method: 'POST', json: { paused: false } });
    w = (await a.req('/admin/api/week')).body;
    expect(w.status.state).toBe('open');
    expect((await a.req('/admin/api/pause', { method: 'POST', json: { paused: 'yes' } })).status).toBe(400);
  });
});

describe('products', () => {
  const newProduct = { name: 'Soft Pretzels (6)', description: 'Classic twists.', priceCents: 1200, batchQty: 10, visible: true, sortOrder: 4 };

  it('adds a product with full stock and shows it in the shop', async () => {
    await openWeek();
    const a = adminClient();
    await a.login();
    const res = await a.req('/admin/api/products', { method: 'POST', json: newProduct });
    expect(res.status).toBe(200);
    const p = await env.DB.prepare('SELECT * FROM products WHERE id = ?').bind(res.body.id).first();
    expect(p).toMatchObject({ name: 'Soft Pretzels (6)', price_cents: 1200, batch_qty: 10, remaining_qty: 10, visible: 1 });
  });

  it('rejects bad input with a plain-English message', async () => {
    const a = adminClient();
    await a.login();
    const cases: [Record<string, unknown>, string][] = [
      [{ ...newProduct, name: '' }, 'Please enter a name.'],
      [{ ...newProduct, priceCents: -5 }, 'Price'],
      [{ ...newProduct, priceCents: 10.5 }, 'Price'],
      [{ ...newProduct, batchQty: 5000 }, 'How many you bake'],
      [{ ...newProduct, name: 'x'.repeat(81) }, 'too long'],
      [{ ...newProduct, photoUrl: 'https://evil.example/x.jpg' }, 'photo'],
      [{ ...newProduct, photoUrl: '/photos/../../etc.jpg' }, 'photo'],
    ];
    for (const [body, msg] of cases) {
      const res = await a.req('/admin/api/products', { method: 'POST', json: body });
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error).toContain(msg);
    }
  });

  it('edits a product; changing "left" is refused if a sale happened meanwhile', async () => {
    const a = adminClient();
    await a.login();
    const base = { name: 'Cinnamon Buns (4 count)', description: 'Yum', priceCents: 1700, batchQty: 30, sortOrder: 1, visible: true };
    expect((await a.req('/admin/api/products/1', { method: 'PUT', json: { ...base, remainingQty: 30, remainingWas: 24 } })).status).toBe(200);
    expect(await env.DB.prepare('SELECT price_cents, batch_qty, remaining_qty FROM products WHERE id = 1').first()).toEqual({
      price_cents: 1700, batch_qty: 30, remaining_qty: 30,
    });
    // A customer buys 2 while the form is open (30 -> 28); the form still thinks 30.
    await env.DB.prepare('UPDATE products SET remaining_qty = 28 WHERE id = 1').run();
    const res = await a.req('/admin/api/products/1', { method: 'PUT', json: { ...base, priceCents: 1800, remainingQty: 35, remainingWas: 30 } });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'stock_changed', remainingQty: 28 });
    const row = await env.DB.prepare('SELECT price_cents, remaining_qty FROM products WHERE id = 1').first();
    expect(row).toEqual({ price_cents: 1800, remaining_qty: 28 }); // price saved, sale not overwritten
  });

  it('editing without touching "left" never changes stock', async () => {
    const a = adminClient();
    await a.login();
    await env.DB.prepare('UPDATE products SET remaining_qty = 7 WHERE id = 2').run();
    await a.req('/admin/api/products/2', {
      method: 'PUT',
      json: { name: 'Pretzel Rolls (6)', description: '', priceCents: 1050, batchQty: 20, sortOrder: 2, visible: true, remainingQty: 20, remainingWas: 20 },
    });
    expect((await env.DB.prepare('SELECT remaining_qty FROM products WHERE id = 2').first<{ remaining_qty: number }>())!.remaining_qty).toBe(7);
  });

  it('hide removes it from the shop; delete keeps past orders intact', async () => {
    await openWeek();
    const a = adminClient();
    await a.login();
    await a.req('/admin/api/products/3', {
      method: 'PUT',
      json: { name: 'Pretzel Rolls (full dozen)', description: '', priceCents: 1800, batchQty: 12, sortOrder: 3, visible: false },
    });
    const shop = await (await import('./helpers')).call('/api/store');
    expect(shop.body.products.map((p: { id: number }) => p.id)).toEqual([1, 2]);

    // A past order for product 3, then delete product 3.
    await env.DB.prepare(
      `INSERT INTO orders (id, week, status, shipping_label, shipping_kind, subtotal_cents, total_cents, created_at, expires_at, updated_at)
       VALUES (50, 1, 'shipped', 'USPS', 'ship', 1800, 3300, 0, 0, 0)`,
    ).run();
    await env.DB.prepare("INSERT INTO order_items (order_id, product_id, name, unit_price_cents, qty) VALUES (50, 3, 'Pretzel Rolls (full dozen)', 1800, 1)").run();
    expect((await a.req('/admin/api/products/3', { method: 'DELETE' })).status).toBe(200);
    expect(await env.DB.prepare('SELECT * FROM products WHERE id = 3').first()).toBeNull();
    expect(await env.DB.prepare('SELECT product_id, name, qty FROM order_items WHERE order_id = 50').first()).toEqual({
      product_id: null, name: 'Pretzel Rolls (full dozen)', qty: 1,
    });
  });

  it('will not delete a product someone is checking out with', async () => {
    await openWeek();
    const { reserveOrder } = await import('../src/lib/orders');
    await reserveOrder(env.DB, { items: [{ id: 2, qty: 1 }], shippingOptionId: 1, zip: '62629' });
    const a = adminClient();
    await a.login();
    const res = await a.req('/admin/api/products/2', { method: 'DELETE' });
    expect(res.status).toBe(409);
    expect(res.body.error).toContain('Hide it instead');
  });
});

describe('photo upload', () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1]);
  const upload = (a: ReturnType<typeof adminClient>, bytes: Uint8Array, name = 'p.jpg', type = 'image/jpeg') => {
    const fd = new FormData();
    fd.append('photo', new File([bytes], name, { type }));
    return a.req('/admin/api/photos', { method: 'POST', body: fd });
  };

  it('stores a real image in R2 and serves it publicly with long caching', async () => {
    const a = adminClient();
    await a.login();
    const res = await upload(a, jpeg);
    expect(res.status).toBe(200);
    expect(res.body.url).toMatch(/^\/photos\/[0-9a-f-]+\.jpg$/);
    const obj = await env.IMAGES.get(res.body.url.slice(8));
    expect(obj?.httpMetadata?.contentType).toBe('image/jpeg');
    const pub = await (await import('../src/index')).app.fetch(new Request(`https://goldentwist.example${res.body.url}`), env);
    expect(pub.status).toBe(200);
    expect(pub.headers.get('cache-control')).toContain('immutable');
  });

  it('rejects files that are not images, whatever they claim to be', async () => {
    const a = adminClient();
    await a.login();
    const res = await upload(a, new TextEncoder().encode('<script>alert(1)</script>'), 'x.jpg', 'image/jpeg');
    expect(res.status).toBe(400);
    expect(res.body.error).toContain("doesn't look like a photo");
  });

  it('replacing a photo deletes the old file', async () => {
    const a = adminClient();
    await a.login();
    const first = (await upload(a, jpeg)).body.url;
    const second = (await upload(a, jpeg)).body.url;
    const base = { name: 'Cinnamon Buns (4 count)', description: '', priceCents: 1600, batchQty: 24, sortOrder: 1, visible: true };
    await a.req('/admin/api/products/1', { method: 'PUT', json: { ...base, photoUrl: first } });
    await a.req('/admin/api/products/1', { method: 'PUT', json: { ...base, photoUrl: second } });
    expect(await env.IMAGES.get(first.slice(8))).toBeNull();
    expect(await env.IMAGES.get(second.slice(8))).not.toBeNull();
  });
});
