/*
 * Golden Twist Bakery: GitHub Pages DEMO.
 * Stands in for the Cloudflare Worker: answers the same /api/* and /admin/api/* requests the real
 * pages make, using sample data saved in this browser's localStorage. No server, no payments.
 * The real logic (atomic stock, Stripe, webhooks, sessions) lives in src/ and runs on Cloudflare.
 */
(function () {
  'use strict';
  const STATE_KEY = 'gt-demo-state-v1';
  const baseUrl = new URL(document.baseURI);
  const realFetch = window.fetch.bind(window);
  let state = null;
  let zipData = null;

  // ---------------------------------------------------------------- state
  async function load() {
    if (state) return state;
    try {
      state = JSON.parse(localStorage.getItem(STATE_KEY) || 'null');
    } catch {
      state = null;
    }
    if (!state) {
      state = await (await realFetch(new URL('demo/data.json', baseUrl))).json();
      const now = Date.now();
      state.orders.forEach((o, i) => Object.assign(o, { created_at: now - (i + 2) * 3600e3, paid_at: now - (i + 2) * 3600e3, baked_at: o.status !== 'paid' ? now - 3600e3 : null, shipped_at: o.status === 'shipped' ? now - 1800e3 : null }));
      state.reviews.forEach((r) => (r.created_at = now - 900e3));
      state.settings.week_started_at = String(now - 86400e3);
      save();
    }
    return state;
  }
  const save = () => localStorage.setItem(STATE_KEY, JSON.stringify(state));
  async function zips() {
    if (!zipData) zipData = await (await realFetch(new URL('demo/zips.json', baseUrl))).json();
    return zipData;
  }

  const S = () => state.settings;
  const bool = (v) => v === '1' || v === true;
  const int = (v) => Number.parseInt(v, 10);
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const ok = (body = { ok: true }) => json(200, body);
  const bad = (msg, status = 400, extra = {}) => json(status, { error: msg, ...extra });
  const number = (id) => String(1000 + id);
  const currentWeek = () => int(S().current_week);
  const facts = () => { try { return JSON.parse(S().meet_facts || '[]'); } catch { return []; } };

  // ---------------------------------------------------------------- schedule (browser local time)
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  function next(day, time, from = new Date()) {
    const [h, m] = time.split(':').map(Number);
    const d = new Date(from);
    d.setHours(h, m, 0, 0);
    while (d.getDay() !== day || d <= from) { d.setDate(d.getDate() + 1); d.setHours(h, m, 0, 0); }
    return d;
  }
  const timeLabel = (d) => d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const dateLabel = (d) => d.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
  function status() {
    const s = S();
    const cutoff = next(int(s.cutoff_day), s.cutoff_time);
    const reopen = next(int(s.reopen_day), s.reopen_time);
    const bake = next(1, '12:00', cutoff);
    const ship = next(2, '12:00', bake);
    const cutoffLabel = `${DAYS[cutoff.getDay()]} ${timeLabel(cutoff)}`;
    const reopenLabel = `${DAYS[reopen.getDay()]} ${timeLabel(reopen)}`;
    const base = {
      banner: s.banner_text.replaceAll('{cutoff}', cutoffLabel).replaceAll('{reopen}', reopenLabel),
      cutoffLabel, reopenLabel, bakeDateLabel: dateLabel(bake), shipDateLabel: dateLabel(ship),
    };
    if (bool(s.paused)) return { ...base, state: 'paused', canOrder: false, headline: 'Taking a little break', message: s.pause_message };
    const visible = state.products.filter((p) => p.visible);
    if (!visible.some((p) => p.remaining_qty > 0)) return { ...base, state: 'soldout', canOrder: false, headline: 'Sold out for this week', message: `Thank you! Every item is sold out. Check back ${DAYS[reopen.getDay()]}!` };
    return { ...base, state: 'open', canOrder: true, headline: 'Now taking orders', message: `Order by ${cutoffLabel} to get this week's batch.` };
  }

  // ---------------------------------------------------------------- shipping by distance
  const radius = () => (state.tiers.length ? state.tiers[state.tiers.length - 1].maxMiles : 0);
  function haversine([a, b], [c, d]) {
    const r = (x) => (x * Math.PI) / 180;
    const h = Math.sin(r(c - a) / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(r(d - b) / 2) ** 2;
    return 2 * 3958.7613 * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  async function quote(rawZip, option) {
    const z = await zips();
    const m = /^\s*(\d{5})(?:-\d{4})?\s*$/.exec(rawZip || '');
    const rad = radius();
    if (!m) return { ok: false, reason: 'bad_zip', message: 'Please enter a 5-digit ZIP code.', radiusMiles: rad };
    const zip = m[1];
    const where = z.zips[zip] || z.prefixes[zip.slice(0, 3)];
    if (!where) return { ok: false, reason: 'unknown_zip', zip, message: "We couldn't find that ZIP code. Please double-check it, or email us and we'll sort it out.", radiusMiles: rad };
    const miles = Math.round(haversine(z.zips[z.origin], where) * 10) / 10;
    const label = 'Springfield, IL';
    const far = { ok: false, reason: 'out_of_range', zip, miles, radiusMiles: rad, message: `Sorry, we only deliver within ${rad} miles of ${label}, and ${zip} is about ${Math.round(miles)} miles away. Local pickup is available!` };
    if (miles > rad) return far;
    const tier = state.tiers.find((t) => miles <= t.maxMiles);
    const price = option.pricing === 'distance' ? (tier ? tier.priceCents : null) : option.price_cents;
    if (price == null) return far;
    return { ok: true, zip, miles, priceCents: price, radiusMiles: rad };
  }

  // ---------------------------------------------------------------- shapes the pages expect
  const publicProduct = (p) => ({
    id: p.id, name: p.name, description: p.description, priceCents: p.price_cents, photoUrl: p.photo_url || 'img/placeholder.svg',
    remaining: p.remaining_qty, lowStock: p.remaining_qty > 0 && p.remaining_qty <= int(S().low_stock_threshold), soldOut: p.remaining_qty <= 0,
  });
  const meet = () => ({ enabled: bool(S().meet_enabled), title: S().meet_title, tagline: S().meet_tagline, bio: S().meet_bio, photoUrl: (S().meet_photo_url || 'img/baker-placeholder.svg').replace(/^\//, ''), facts: facts().slice(0, 4) });
  const approved = () => {
    const list = state.reviews.filter((r) => r.status === 'approved').sort((a, b) => (b.approved_at || 0) - (a.approved_at || 0));
    const avg = list.length ? Math.round((list.reduce((s, r) => s + r.rating, 0) / list.length) * 10) / 10 : null;
    return { count: list.length, average: avg, reviews: list.map((r) => ({ id: r.id, rating: r.rating, body: r.body, name: r.display_name, createdAt: r.created_at })) };
  };
  const testimonials = (all = false) => state.testimonials.filter((t) => all || t.visible).map((t) => ({ id: t.id, name: t.name, town: t.town, quote: t.quote, sortOrder: t.sort_order, visible: !!t.visible }));
  const presentOrder = (o) => ({
    id: o.id, number: number(o.id), status: o.status, week: o.week, paidAt: o.paid_at,
    customer: { name: o.customer_name, email: o.customer_email, phone: o.customer_phone },
    shipping: { label: o.shipping_label, kind: o.shipping_kind, priceCents: o.shipping_cents },
    address: o.shipping_kind === 'ship' ? { name: o.ship_name, line1: o.ship_line1, line2: o.ship_line2, city: o.ship_city, state: o.ship_state, postal: o.ship_postal } : null,
    items: o.items.map((i) => ({ name: i.name, qty: i.qty, unitPriceCents: i.unit_price_cents })),
    subtotalCents: o.subtotal_cents, taxCents: o.tax_cents, totalCents: o.total_cents, trackingNumber: o.tracking_number, note: o.admin_note,
    shippedEmailSent: false, zip: o.ship_zip, distanceMiles: o.distance_miles,
  });
  const presentShipping = (o) => ({ id: o.id, label: o.label, description: o.description, priceCents: o.price_cents, kind: o.kind, enabled: !!o.enabled, sortOrder: o.sort_order, pricing: o.pricing });
  const productsWithCounts = () => {
    const week = currentWeek();
    return [...state.products].sort((a, b) => a.sort_order - b.sort_order || a.id - b.id).map((p) => {
      let sold = 0;
      for (const o of state.orders) if (o.week === week && ['paid', 'baked', 'shipped'].includes(o.status)) for (const i of o.items) if (i.product_id === p.id) sold += i.qty;
      return { id: p.id, name: p.name, description: p.description, priceCents: p.price_cents, photoUrl: p.photo_url, batchQty: p.batch_qty, remainingQty: p.remaining_qty, sortOrder: p.sort_order, visible: !!p.visible, sold, held: 0 };
    });
  };
  const EDITABLE = ['store_name', 'cutoff_day', 'cutoff_time', 'reopen_day', 'reopen_time', 'auto_reset', 'banner_text', 'pause_message', 'low_stock_threshold', 'allowed_states', 'contact_email', 'contact_phone', 'about_text', 'faq_text', 'shipping_policy_text', 'refund_policy_text', 'stripe_tax_enabled', 'shipped_email_enabled', 'meet_enabled', 'meet_title', 'meet_tagline', 'meet_bio', 'meet_photo_url', 'meet_facts'];
  const BOOLS = ['auto_reset', 'stripe_tax_enabled', 'shipped_email_enabled', 'meet_enabled'];
  const INTS = ['cutoff_day', 'reopen_day', 'low_stock_threshold'];
  function settingsView() {
    const v = {};
    for (const k of EDITABLE) {
      const raw = S()[k] ?? '';
      v[k] = BOOLS.includes(k) ? bool(raw) : INTS.includes(k) ? int(raw) : k === 'allowed_states' ? raw.split(',').filter(Boolean) : k === 'meet_facts' ? facts() : raw;
    }
    return v;
  }
  const csvCell = (v) => { let s = v == null ? '' : String(v); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

  // ---------------------------------------------------------------- routes
  const routes = [];
  const on = (method, pattern, fn) => routes.push({ method, re: new RegExp(`^${pattern.replace(/:\w+/g, '([^/]+)')}$`), fn });

  // Public shop
  on('GET', '/api/store', () => {
    const tiers = state.tiers;
    return ok({
      store: { name: S().store_name, tagline: S().tagline, contactEmail: S().contact_email, contactPhone: S().contact_phone },
      status: status(),
      products: state.products.filter((p) => p.visible).sort((a, b) => a.sort_order - b.sort_order).map(publicProduct),
      shipping: state.shipping.filter((o) => o.enabled).sort((a, b) => a.sort_order - b.sort_order).map((o) => ({
        id: o.id, label: o.label, description: o.description, priceCents: o.price_cents, kind: o.kind, pricing: o.pricing,
        fromCents: o.pricing === 'distance' && tiers.length ? Math.min(...tiers.map((t) => t.priceCents)) : o.price_cents,
      })),
      radiusMiles: radius(),
      allowedStates: (S().allowed_states || '').split(',').filter(Boolean).map((c) => ({ code: c, name: state.states[c] || c })),
      taxEnabled: false,
    });
  });
  on('GET', '/api/content', () => ok({
    store: { name: S().store_name, contactEmail: S().contact_email, contactPhone: S().contact_phone },
    about: S().about_text, faq: S().faq_text, shippingPolicy: S().shipping_policy_text, refundPolicy: S().refund_policy_text, meet: meet(),
  }));
  on('GET', '/api/home', () => ok({ meet: meet(), testimonials: testimonials().slice(0, 3), reviews: { ...approved(), reviews: approved().reviews.slice(0, 3) } }));
  on('GET', '/api/reviews', () => ok({ testimonials: testimonials(), reviews: approved() }));
  on('GET', '/api/delivery', () => ok({ originZip: '62701', originLabel: 'Springfield, IL', radiusMiles: radius(), tiers: state.tiers }));
  on('GET', '/api/shipping-quote', async ({ query }) => {
    const option = state.shipping.find((o) => o.id === Number(query.get('option')) && o.enabled && o.kind === 'ship');
    if (!option) return bad('Please choose a shipping option.');
    return ok(await quote(query.get('zip'), option));
  });
  on('POST', '/api/checkout', async ({ body }) => {
    const st = status();
    if (!st.canOrder) return bad(st.message, 409, { code: 'closed' });
    const items = Array.isArray(body?.items) ? body.items : [];
    if (!items.length) return bad('Your cart is empty.');
    const option = state.shipping.find((o) => o.id === body.shippingOptionId && o.enabled);
    if (!option) return bad('Please choose a shipping option.');
    const lines = [];
    const shortages = [];
    for (const it of items) {
      const p = state.products.find((x) => x.id === it.id && x.visible);
      if (!p) return bad("One of the items in your cart isn't available anymore. We've updated your cart.", 409, { code: 'unavailable' });
      if (p.remaining_qty < it.qty) shortages.push({ productId: p.id, name: p.name, requested: it.qty, available: p.remaining_qty });
      lines.push({ p, qty: it.qty });
    }
    if (shortages.length) {
      const s = shortages[0];
      return bad(`Sorry! ${s.available ? `Only ${s.available} ${s.name} ${s.available === 1 ? 'is' : 'are'} left` : `${s.name} just sold out`}. We've updated your cart.`, 409, { code: 'short', shortages });
    }
    let shippingCents = option.price_cents;
    let q = null;
    if (option.kind === 'ship') {
      if (!body.zip) return bad('Please enter your ZIP code so we can work out shipping.', 400, { code: 'zip' });
      q = await quote(body.zip, option);
      if (!q.ok) return bad(q.message, 400, { code: q.reason === 'out_of_range' ? 'out_of_range' : 'zip' });
      shippingCents = q.priceCents;
    }
    for (const { p, qty } of lines) p.remaining_qty -= qty; // (the real server does this in one atomic database step)
    const id = state.nextOrderId++;
    const subtotal = lines.reduce((s, l) => s + l.p.price_cents * l.qty, 0);
    state.orders.push({
      id, week: currentWeek(), status: 'paid', shipping_option_id: option.id, shipping_label: option.label, shipping_kind: option.kind, shipping_cents: shippingCents,
      subtotal_cents: subtotal, tax_cents: 0, total_cents: subtotal + shippingCents, customer_name: 'Demo Customer', customer_email: 'you@example.com', customer_phone: '+12175550100',
      ship_name: option.kind === 'ship' ? 'Demo Customer' : null, ship_line1: option.kind === 'ship' ? '1 Sample St' : null, ship_line2: null,
      ship_city: option.kind === 'ship' ? `ZIP ${q.zip}` : null, ship_state: option.kind === 'ship' ? '' : null, ship_postal: q?.zip ?? null,
      ship_zip: q?.zip ?? null, distance_miles: q?.miles ?? null, tracking_number: null, admin_note: 'Demo order (no payment was taken).',
      created_at: Date.now(), paid_at: Date.now(), baked_at: null, shipped_at: null, review_token: `demo_${id}`,
      items: lines.map(({ p, qty }) => ({ name: p.name, product_id: p.id, unit_price_cents: p.price_cents, qty })),
    });
    save();
    return ok({ url: new URL(`thanks.html?session_id=cs_test_demo${String(id).padStart(12, '0')}`, baseUrl).href, sessionId: `cs_test_demo${String(id).padStart(12, '0')}` });
  });
  on('POST', '/api/checkout/cancel', () => ok({ ok: true, released: false }));
  on('GET', '/api/order', ({ query }) => {
    const id = Number((query.get('session_id') || '').replace(/^cs_test_demo0*/, ''));
    const o = state.orders.find((x) => x.id === id);
    if (!o) return bad('Order not found.', 404);
    const cut = next(int(S().cutoff_day), S().cutoff_time, new Date(o.created_at));
    const bake = next(1, '12:00', cut);
    const ship = next(2, '12:00', bake);
    const fmt = (d) => d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
    return ok({
      orderNumber: number(o.id), status: o.status, items: o.items.map((i) => ({ name: i.name, qty: i.qty, unitPriceCents: i.unit_price_cents })),
      shipping: { label: o.shipping_label, kind: o.shipping_kind, priceCents: o.shipping_cents }, subtotalCents: o.subtotal_cents, taxCents: 0, totalCents: o.total_cents,
      email: o.customer_email, firstName: null, shipTo: o.shipping_kind === 'ship' ? `ZIP ${o.ship_zip}` : null, bakeDate: fmt(bake), shipDate: fmt(ship),
      contactEmail: S().contact_email, shipZip: o.ship_zip, distanceMiles: o.distance_miles,
      reviewUrl: new URL(`review.html?t=${o.review_token}`, baseUrl).href, canReview: o.status === 'shipped',
    });
  });
  on('GET', '/api/review', ({ query }) => {
    const o = state.orders.find((x) => x.review_token === query.get('t'));
    if (!o) return bad('This review link isn’t valid.', 404);
    const existing = state.reviews.some((r) => r.order_id === o.id);
    const parts = (o.customer_name || '').split(/\s+/);
    return ok({
      orderNumber: number(o.id), firstName: parts[0], items: o.items.map((i) => ({ name: i.name, qty: i.qty })),
      canReview: o.status === 'shipped' && !existing, alreadyReviewed: existing, notYet: o.status !== 'shipped',
      defaultName: `${parts[0]}${parts.length > 1 ? ` ${parts[parts.length - 1][0]}.` : ''}${o.shipping_kind === 'ship' && o.ship_city && !o.ship_city.startsWith('ZIP') ? `, ${o.ship_city}` : ''}`,
    });
  });
  on('POST', '/api/review', ({ body }) => {
    const o = state.orders.find((x) => x.review_token === body?.t);
    if (!o) return bad('This review link isn’t valid.', 404);
    if (o.status !== 'shipped') return bad('Come back once your order arrives. Then we’d love to hear what you think!', 409);
    if (!Number.isInteger(body.rating) || body.rating < 1 || body.rating > 5) return bad('Please pick 1 to 5 stars.');
    if (!body.body || body.body.trim().length < 3) return bad('Please write a few words about your order.');
    if (state.reviews.some((r) => r.order_id === o.id)) return bad('You’ve already reviewed this order. Thank you!', 409);
    state.reviews.push({ id: Math.max(0, ...state.reviews.map((r) => r.id)) + 1, order_id: o.id, rating: body.rating, body: body.body.trim().slice(0, 1000), display_name: (body.displayName || 'A customer').slice(0, 60), status: 'pending', created_at: Date.now(), approved_at: null });
    save();
    return ok();
  });

  // Owner app (any password works in the demo)
  on('GET', '/admin/api/me', () => ok({ loggedIn: sessionStorage.getItem('gt-demo-loggedout') !== '1', setUp: true, testMode: true }));
  on('POST', '/admin/api/login', () => { sessionStorage.removeItem('gt-demo-loggedout'); return ok(); });
  on('POST', '/admin/api/logout', () => { sessionStorage.setItem('gt-demo-loggedout', '1'); return ok(); });
  on('GET', '/admin/api/week', () => {
    const products = productsWithCounts();
    const week = currentWeek();
    const live = state.orders.filter((o) => o.week === week && ['paid', 'baked', 'shipped'].includes(o.status));
    return ok({
      week, weekStartedAt: int(S().week_started_at), status: status(), paused: bool(S().paused), pauseMessage: S().pause_message, autoReset: bool(S().auto_reset),
      unshippedOrders: live.filter((o) => o.status !== 'shipped').length, products,
      bakingList: products.filter((p) => p.sold > 0).map((p) => ({ name: p.name, qty: p.sold })),
      totals: { orders: live.length, shipping: live.filter((o) => o.shipping_kind === 'ship').length, pickup: live.filter((o) => o.shipping_kind === 'pickup').length, revenueCents: live.reduce((s, o) => s + o.total_cents, 0) },
      testMode: true,
    });
  });
  on('POST', '/admin/api/week/start', () => {
    for (const p of state.products) p.remaining_qty = p.batch_qty;
    S().current_week = String(currentWeek() + 1);
    S().week_started_at = String(Date.now());
    save();
    return ok();
  });
  on('POST', '/admin/api/pause', ({ body }) => {
    S().paused = body.paused ? '1' : '0';
    if (body.message) S().pause_message = body.message;
    save();
    return ok();
  });
  on('GET', '/admin/api/products', () => ok({ products: productsWithCounts() }));
  const parseProduct = (b) => {
    if (!b.name || !String(b.name).trim()) return 'Please enter a name.';
    if (!Number.isInteger(b.priceCents) || b.priceCents < 0) return 'Please enter a price, like 12.50';
    if (!Number.isInteger(b.batchQty) || b.batchQty < 0 || b.batchQty > 1000) return 'How many you bake each week must be a whole number from 0 to 1000.';
    return null;
  };
  on('POST', '/admin/api/products', ({ body }) => {
    const err = parseProduct(body);
    if (err) return bad(err);
    const id = Math.max(0, ...state.products.map((p) => p.id)) + 1;
    state.products.push({ id, name: body.name.trim(), description: (body.description || '').trim(), price_cents: body.priceCents, photo_url: body.photoUrl || null, batch_qty: body.batchQty, remaining_qty: body.remainingQty ?? body.batchQty, sort_order: body.sortOrder || 0, visible: body.visible === false ? 0 : 1 });
    save();
    return ok({ ok: true, id });
  });
  on('PUT', '/admin/api/products/:id', ({ params, body }) => {
    const p = state.products.find((x) => x.id === Number(params[0]));
    if (!p) return bad('That product no longer exists.', 404);
    const err = parseProduct(body);
    if (err) return bad(err);
    Object.assign(p, { name: body.name.trim(), description: (body.description || '').trim(), price_cents: body.priceCents, photo_url: body.photoUrl || null, batch_qty: body.batchQty, sort_order: body.sortOrder || 0, visible: body.visible === false ? 0 : 1 });
    if (body.remainingQty != null && body.remainingQty !== body.remainingWas) p.remaining_qty = body.remainingQty;
    save();
    return ok();
  });
  on('DELETE', '/admin/api/products/:id', ({ params }) => {
    state.products = state.products.filter((x) => x.id !== Number(params[0]));
    save();
    return ok();
  });
  on('POST', '/admin/api/photos', async ({ body }) => {
    const file = body instanceof FormData ? body.get('photo') : null;
    if (!file) return bad('Please choose a photo.');
    const url = await new Promise((resolve) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.readAsDataURL(file); });
    return ok({ ok: true, url });
  });
  on('GET', '/admin/api/orders', ({ query }) => {
    const week = query.get('week') ? Number(query.get('week')) : currentWeek();
    const weeks = [...new Set([currentWeek(), ...state.orders.map((o) => o.week)])].sort((a, b) => b - a);
    return ok({
      week, currentWeek: currentWeek(), weeks, inCheckout: 0, emailReady: false, store: { name: S().store_name, contactEmail: S().contact_email },
      orders: state.orders.filter((o) => o.week === week && ['paid', 'baked', 'shipped', 'refunded'].includes(o.status)).sort((a, b) => a.id - b.id).map(presentOrder),
    });
  });
  on('PATCH', '/admin/api/orders/:id', ({ params, body }) => {
    const o = state.orders.find((x) => x.id === Number(params[0]));
    if (!o) return bad('Order not found.', 404);
    if (body.trackingNumber !== undefined) o.tracking_number = String(body.trackingNumber).trim() || null;
    if (body.note !== undefined) o.admin_note = String(body.note).trim() || null;
    if (body.status) {
      if (!['paid', 'baked', 'shipped'].includes(body.status)) return bad('Unknown status.');
      o.status = body.status;
    }
    save();
    return ok({ ok: true, email: body.status === 'shipped' ? 'not_set_up' : undefined, order: presentOrder(o) });
  });
  on('POST', '/admin/api/orders/mark-baked', () => {
    let count = 0;
    for (const o of state.orders) if (o.week === currentWeek() && o.status === 'paid') { o.status = 'baked'; count++; }
    save();
    return ok({ ok: true, count });
  });
  on('GET', '/admin/api/orders.csv', ({ query }) => {
    const week = query.get('week') ? Number(query.get('week')) : currentWeek();
    const header = ['Order', 'Status', 'Name', 'Email', 'Method', 'Address line 1', 'City', 'State', 'ZIP', 'Items', 'Subtotal', 'Shipping', 'Total', 'Tracking', 'Note'];
    const rows = state.orders.filter((o) => o.week === week).map((o) => [number(o.id), o.status, o.customer_name, o.customer_email, o.shipping_label, o.ship_line1, o.ship_city, o.ship_state, o.ship_postal,
      o.items.map((i) => `${i.qty} x ${i.name}`).join('; '), (o.subtotal_cents / 100).toFixed(2), (o.shipping_cents / 100).toFixed(2), (o.total_cents / 100).toFixed(2), o.tracking_number, o.admin_note]);
    return new Response('﻿' + [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n'), { headers: { 'Content-Type': 'text/csv', 'X-Filename': `demo-orders-week-${week}.csv` } });
  });
  on('GET', '/admin/api/settings', () => ok({ settings: settingsView(), shipping: state.shipping.map(presentShipping), states: Object.entries(state.states).map(([code, name]) => ({ code, name })), days: DAYS, emailSetUp: false }));
  on('PUT', '/admin/api/settings', ({ body }) => {
    for (const [k, v] of Object.entries(body || {})) {
      if (!EDITABLE.includes(k)) return bad(`“${k}” can’t be changed here.`);
      S()[k] = BOOLS.includes(k) ? (v ? '1' : '0') : k === 'allowed_states' ? v.join(',') : k === 'meet_facts' ? JSON.stringify(v) : String(v);
    }
    save();
    return ok({ ok: true, settings: settingsView() });
  });
  const parseShipping = (b) => ({ label: String(b.label || '').trim(), description: String(b.description || '').trim(), price_cents: b.priceCents, kind: b.kind, enabled: b.enabled === false ? 0 : 1, sort_order: b.sortOrder ?? 99, pricing: b.kind === 'ship' && b.pricing === 'distance' ? 'distance' : 'flat' });
  on('POST', '/admin/api/shipping', ({ body }) => {
    const o = parseShipping(body);
    if (!o.label) return bad('Please enter a name.');
    state.shipping.push({ id: Math.max(0, ...state.shipping.map((x) => x.id)) + 1, ...o });
    save();
    return ok();
  });
  on('PUT', '/admin/api/shipping/:id', ({ params, body }) => {
    const s = state.shipping.find((x) => x.id === Number(params[0]));
    if (!s) return bad('That option no longer exists.', 404);
    Object.assign(s, parseShipping(body));
    save();
    return ok({ ok: true, warning: state.shipping.some((x) => x.enabled) ? undefined : 'Heads up: with no options turned on, customers can’t check out.' });
  });
  on('DELETE', '/admin/api/shipping/:id', ({ params }) => {
    if (state.shipping.length <= 1) return bad('You need at least one shipping or pickup option.');
    state.shipping = state.shipping.filter((x) => x.id !== Number(params[0]));
    save();
    return ok();
  });
  on('GET', '/admin/api/shipping-tiers', () => ok({ tiers: state.tiers, radiusMiles: radius() }));
  on('PUT', '/admin/api/shipping-tiers', ({ body }) => {
    const tiers = (body.tiers || []).map((t) => ({ maxMiles: t.maxMiles, priceCents: t.priceCents })).sort((a, b) => a.maxMiles - b.maxMiles);
    if (!tiers.length) return bad('Please have between 1 and 10 price steps.');
    if (new Set(tiers.map((t) => t.maxMiles)).size !== tiers.length) return bad('Two steps have the same number of miles.');
    state.tiers = tiers;
    save();
    return ok({ ok: true, tiers, radiusMiles: radius() });
  });
  on('GET', '/admin/api/testimonials', () => ok({ testimonials: testimonials(true) }));
  on('POST', '/admin/api/testimonials', ({ body }) => {
    if (!body.name || !body.quote) return bad('Please enter a name and a quote.');
    state.testimonials.push({ id: Math.max(0, ...state.testimonials.map((t) => t.id)) + 1, name: body.name.trim(), town: (body.town || '').trim(), quote: body.quote.trim(), sort_order: body.sortOrder || 0, visible: body.visible === false ? 0 : 1 });
    save();
    return ok();
  });
  on('PUT', '/admin/api/testimonials/:id', ({ params, body }) => {
    const t = state.testimonials.find((x) => x.id === Number(params[0]));
    if (!t) return bad('That testimonial no longer exists.', 404);
    Object.assign(t, { name: body.name.trim(), town: (body.town || '').trim(), quote: body.quote.trim(), visible: body.visible === false ? 0 : 1 });
    save();
    return ok();
  });
  on('DELETE', '/admin/api/testimonials/:id', ({ params }) => { state.testimonials = state.testimonials.filter((x) => x.id !== Number(params[0])); save(); return ok(); });
  on('GET', '/admin/api/reviews', () => ok({
    reviews: [...state.reviews].sort((a, b) => (a.status === 'pending' ? -1 : 1) - (b.status === 'pending' ? -1 : 1) || b.created_at - a.created_at).map((r) => ({
      id: r.id, rating: r.rating, body: r.body, name: r.display_name, status: r.status, createdAt: r.created_at, orderId: r.order_id,
      customerName: state.orders.find((o) => o.id === r.order_id)?.customer_name,
    })),
  }));
  on('PATCH', '/admin/api/reviews/:id', ({ params, body }) => {
    const r = state.reviews.find((x) => x.id === Number(params[0]));
    if (!r) return bad('That review no longer exists.', 404);
    r.status = body.status;
    if (body.status === 'approved') r.approved_at = r.approved_at || Date.now();
    save();
    return ok();
  });
  on('DELETE', '/admin/api/reviews/:id', ({ params }) => { state.reviews = state.reviews.filter((x) => x.id !== Number(params[0])); save(); return ok(); });
  on('GET', '/admin/api/push', () => ok({ configured: false, publicKey: null, devices: [] }));
  on('GET', '/admin/api/backups', () => ok({ lastBackupAt: null, backups: [] }));
  on('POST', '/admin/api/backups', () => bad('Backups are turned off in the demo (they run weekly on the real site).'));
  on('POST', '/admin/api/password', () => bad('Changing the password is turned off in the demo.'));

  // ---------------------------------------------------------------- fetch interception
  async function handle(input, init = {}) {
    await load();
    const url = new URL(typeof input === 'string' ? input : input.url, document.baseURI);
    const path = '/' + url.pathname.slice(baseUrl.pathname.length);
    const method = (init.method || 'GET').toUpperCase();
    let body = init.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch { /* keep text */ } }
    for (const r of routes) {
      const m = r.method === method && r.re.exec(path);
      if (m) {
        await new Promise((res) => setTimeout(res, 120)); // feel like a network
        return r.fn({ path, params: m.slice(1), query: url.searchParams, body: body ?? {} });
      }
    }
    return bad('Not found (demo)', 404);
  }
  window.fetch = (input, init) => {
    const href = typeof input === 'string' ? input : input?.url;
    const url = new URL(href, document.baseURI);
    return url.origin === location.origin && url.pathname.includes('/api/') ? handle(input, init) : realFetch(input, init);
  };

  // Links that point at /api/ (spreadsheet download, backups) are handled here too.
  document.addEventListener('click', async (e) => {
    const a = e.target.closest?.('a[href]');
    if (!a) return;
    const url = new URL(a.getAttribute('href'), document.baseURI);
    if (!url.pathname.includes('/api/')) return;
    e.preventDefault();
    const res = await handle(url.href);
    const blob = await res.blob();
    const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: res.headers.get('X-Filename') || 'download' });
    document.body.append(link);
    link.click();
    link.remove();
  });

  // ---------------------------------------------------------------- demo banner
  function banner() {
    const inAdmin = location.pathname.includes('/admin/');
    const bar = document.createElement('div');
    bar.className = 'demo-bar';
    bar.setAttribute('role', 'note');
    const text = document.createElement('span');
    text.innerHTML = '<strong>Live demo</strong> · fictional bakery · no real payments · changes stay in your browser';
    const links = document.createElement('span');
    links.className = 'demo-links';
    const switchLink = document.createElement('a');
    switchLink.href = new URL(inAdmin ? './' : 'admin/', baseUrl).href;
    switchLink.textContent = inAdmin ? 'Open the shop' : 'Open the owner app';
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.textContent = 'Reset demo';
    reset.addEventListener('click', () => {
      for (const k of Object.keys(localStorage)) if (k.startsWith('gt-demo') || k.startsWith('goldentwist-')) localStorage.removeItem(k);
      sessionStorage.clear();
      location.reload();
    });
    const code = document.createElement('a');
    code.href = 'https://github.com/CelTheCreator/website-build';
    code.textContent = 'Code';
    links.append(switchLink, reset, code);
    bar.append(text, links);
    document.body.prepend(bar);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', banner);
  else banner();
})();
