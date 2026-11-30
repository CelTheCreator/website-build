// Bakery Admin app. Plain JavaScript, no build step.

const $ = (sel, root = document) => root.querySelector(sel);
const money = (cents) => (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v === null || v === undefined) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'value') node.value = v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

// ---------------------------------------------------------------------------
// Talking to the server
// ---------------------------------------------------------------------------
async function api(path, { method = 'GET', json, form } = {}) {
  const opts = { method, headers: {} };
  if (json !== undefined) {
    opts.headers['content-type'] = 'application/json';
    opts.body = JSON.stringify(json);
  }
  if (form) opts.body = form;
  let res;
  try {
    res = await fetch(path, opts);
  } catch {
    throw Object.assign(new Error('No internet connection? Please check and try again.'), { status: 0 });
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/admin/api/login') {
    showLogin('You were logged out. Please log in again.');
  }
  if (!res.ok) throw Object.assign(new Error(data.error || 'Something went wrong. Please try again.'), { status: res.status, data });
  return data;
}

// ---------------------------------------------------------------------------
// Messages and confirmations
// ---------------------------------------------------------------------------
let toastTimer;
function toast(message, kind = 'ok') {
  const t = $('#toast');
  t.textContent = message;
  t.dataset.kind = kind;
  t.dataset.show = 'true';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.dataset.show = 'false'), kind === 'error' ? 6000 : 2500);
}

/** Asks "Are you sure?" Resolves true only if the OK button was pressed. */
function confirmBox({ title, body, ok = 'OK', danger = false }) {
  const d = $('#confirm-dialog');
  $('#confirm-title').textContent = title;
  const b = $('#confirm-body');
  b.replaceChildren(...(Array.isArray(body) ? body : [el('p', { text: body })]));
  const okBtn = $('#confirm-ok');
  okBtn.textContent = ok;
  okBtn.className = danger ? 'big-btn danger' : 'big-btn';
  d.returnValue = '';
  d.showModal();
  return new Promise((resolve) => d.addEventListener('close', () => resolve(d.returnValue === 'ok'), { once: true }));
}

async function busy(button, label, fn) {
  const before = button.textContent;
  button.disabled = true;
  button.textContent = label;
  try {
    return await fn();
  } finally {
    button.disabled = false;
    button.textContent = before;
  }
}

// ---------------------------------------------------------------------------
// Login
// ---------------------------------------------------------------------------
function showLogin(message = '') {
  $('#app-view').hidden = true;
  $('#login-view').hidden = false;
  $('#login-error').textContent = message;
  $('#password').value = '';
  $('#password').focus();
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = e.target.querySelector('button');
  $('#login-error').textContent = '';
  await busy(btn, 'Checking…', async () => {
    try {
      await api('/admin/api/login', { method: 'POST', json: { password: $('#password').value } });
      $('#password').value = '';
      startApp();
    } catch (err) {
      $('#login-error').textContent = err.message;
      $('#password').select();
    }
  });
});

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------
const loaders = { week: loadWeek, orders: loadOrders, products: loadProducts, reviews: loadReviews, settings: loadSettings };

function showTab(name) {
  for (const t of document.querySelectorAll('.tab')) {
    if (t.dataset.tab === name) t.setAttribute('aria-current', 'page');
    else t.removeAttribute('aria-current');
  }
  for (const p of document.querySelectorAll('.tab-panel')) p.hidden = p.id !== `tab-${name}`;
  history.replaceState(null, '', `#${name}`);
  loaders[name]();
}
for (const t of document.querySelectorAll('.tab')) t.addEventListener('click', () => showTab(t.dataset.tab));

// ---------------------------------------------------------------------------
// This Week
// ---------------------------------------------------------------------------
const STATE_WORDS = { open: 'Open for orders', closed: 'Closed', soldout: 'Sold out', paused: 'Paused' };

async function loadWeek() {
  const panel = $('#tab-week');
  let w;
  try {
    w = await api('/admin/api/week');
  } catch (err) {
    panel.replaceChildren(el('p', { class: 'form-error', text: err.message }));
    return;
  }
  $('#test-badge').hidden = !w.testMode;

  const status = el('div', { class: 'store-status', 'data-state': w.status.state },
    el('div', { class: 'label', text: 'Your store is' }),
    el('div', { class: 'big', text: STATE_WORDS[w.status.state] }),
    el('p', { text: w.status.message }));

  const startBtn = el('button', { type: 'button', class: 'big-btn go', text: 'Start New Week' });
  startBtn.addEventListener('click', () => startNewWeek(w, startBtn));

  const pauseBtn = w.paused
    ? el('button', { type: 'button', class: 'big-btn', text: 'Open the store again' })
    : el('button', { type: 'button', class: 'big-btn secondary', text: 'Pause the store (vacation)' });
  pauseBtn.addEventListener('click', () => togglePause(w, pauseBtn));

  const list = el('ul', { class: 'stock-list' },
    ...w.products.filter((p) => p.visible).map((p) => el('li', {},
      el('div', { class: 'stock-head' }, el('span', { text: p.name }), el('span', { text: `${p.remainingQty} left` })),
      el('div', { class: 'stock-nums', text: `Sold ${p.sold}${p.held ? ` · ${p.held} in someone's checkout` : ''} · Baking ${p.batchQty} this week` }),
      el('meter', { min: '0', max: String(Math.max(p.batchQty, 1)), value: String(p.sold + p.held), 'aria-label': `${p.name}: ${p.sold} sold of ${p.batchQty}` }))));

  const bake = el('div', { class: 'card' },
    el('h2', { text: 'Baking list for Monday' }),
    w.bakingList.length
      ? el('ul', { class: 'bake-list' }, ...w.bakingList.map((b) => el('li', {}, el('span', { class: 'qty', text: String(b.qty) }), el('span', { text: b.name }))))
      : el('p', { class: 'muted', text: 'No orders yet this week.' }),
    w.totals.orders
      ? el('p', { class: 'summary-line', text: `${w.totals.orders} order${w.totals.orders === 1 ? '' : 's'} · ${w.totals.shipping} to ship · ${w.totals.pickup} pickup · ${money(w.totals.revenueCents)} total` })
      : null,
    el('div', { class: 'btn-row' },
      el('a', { class: 'big-btn secondary', href: '/admin/print.html', target: '_blank', text: 'Print slips' }),
      el('button', { type: 'button', class: 'big-btn secondary', text: 'See orders', onclick: () => showTab('orders') })));

  panel.replaceChildren(
    status,
    bake,
    el('div', { class: 'card' },
      el('h2', { text: "This week's stock" }),
      w.products.some((p) => p.visible) ? list : el('p', { class: 'muted', text: 'No products are showing in the shop.' })),
    el('div', { class: 'card' },
      el('h2', { text: 'Weekly buttons' }),
      el('p', { class: 'muted', text: 'Press Start New Week after you ship on Tuesday. It refills every product to its full batch and opens the store.' }),
      startBtn,
      pauseBtn));
}

async function startNewWeek(w, btn) {
  const lines = w.products.filter((p) => p.visible).map((p) => el('li', { text: `${p.name}: ${p.batchQty}` }));
  const body = [el('p', { text: 'Every product will be set back to its full batch:' }), el('ul', {}, ...lines)];
  if (w.unshippedOrders) {
    body.push(el('p', { class: 'form-error', text: `Heads up: ${w.unshippedOrders} order${w.unshippedOrders === 1 ? ' is' : 's are'} not marked shipped yet.` }));
  }
  if (w.paused) body.push(el('p', { text: 'The store is paused, so it will stay closed until you open it again.' }));
  else body.push(el('p', { text: 'The store will open for orders right away.' }));
  if (!(await confirmBox({ title: 'Start a new week?', body, ok: 'Yes, start new week' }))) return;
  await busy(btn, 'Starting…', async () => {
    try {
      await api('/admin/api/week/start', { method: 'POST' });
      toast('New week started!');
      loadWeek();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

async function togglePause(w, btn) {
  if (w.paused) {
    await busy(btn, 'Opening…', async () => {
      try {
        await api('/admin/api/pause', { method: 'POST', json: { paused: false } });
        toast('Store is open again!');
        loadWeek();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
    return;
  }
  const msg = el('textarea', { id: 'pause-msg', maxlength: '300' });
  msg.value = w.pauseMessage;
  const ok = await confirmBox({
    title: 'Pause the store?',
    body: [
      el('p', { text: 'Customers will see this message and won’t be able to order:' }),
      el('label', { for: 'pause-msg', class: 'visually-hidden', text: 'Message for customers' }),
      msg,
    ],
    ok: 'Pause now',
  });
  if (!ok) return;
  await busy(btn, 'Pausing…', async () => {
    try {
      await api('/admin/api/pause', { method: 'POST', json: { paused: true, message: msg.value.trim() || w.pauseMessage } });
      toast('Store paused.');
      loadWeek();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

// ---------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------
let products = [];

async function loadProducts() {
  const panel = $('#tab-products');
  try {
    products = (await api('/admin/api/products')).products;
  } catch (err) {
    panel.replaceChildren(el('p', { class: 'form-error', text: err.message }));
    return;
  }
  const addBtn = el('button', { type: 'button', class: 'big-btn go', text: '+ Add a product', onclick: () => openEditor(null) });
  const rows = products.map((p) => el('div', { class: 'product-row' },
    el('img', { src: p.photoUrl || '/img/placeholder.svg', alt: '', width: '84', height: '84' }),
    el('div', {},
      el('h2', {}, p.name, p.visible ? null : el('span', { class: 'pill hidden-pill', text: 'HIDDEN' })),
      el('div', { class: 'meta', text: `${money(p.priceCents)} · ${p.remainingQty} left of ${p.batchQty}` }),
      el('button', { type: 'button', class: 'big-btn secondary', text: 'Edit', 'aria-label': `Edit ${p.name}`, onclick: () => openEditor(p) }))));
  panel.replaceChildren(addBtn, el('div', { class: 'card' }, ...(rows.length ? rows : [el('p', { class: 'muted', text: 'No products yet.' })])));
}

/** Shrinks a phone photo (often 3–8 MB) to at most 1600px wide, ~200–400 KB. */
async function compressPhoto(file) {
  let source;
  try {
    source = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    source = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('That photo could not be opened. Try a different one.'));
      img.src = URL.createObjectURL(file);
    });
  }
  const w = source.width;
  const h = source.height;
  const scale = Math.min(1, 1600 / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
  const toBlob = (type, q) => new Promise((r) => canvas.toBlob(r, type, q));
  let blob = await toBlob('image/webp', 0.82);
  if (!blob || blob.type !== 'image/webp') blob = await toBlob('image/jpeg', 0.85); // older iPhones
  if (!blob) throw new Error('That photo could not be processed. Try a different one.');
  return blob;
}

function openEditor(p) {
  const isNew = !p;
  const d = $('#product-dialog');
  const form = $('#product-form');
  let photoUrl = p?.photoUrl ?? null;

  const preview = el('img', { src: photoUrl || '/img/placeholder.svg', alt: 'Product photo', width: '120', height: '90' });
  const fileInput = el('input', { type: 'file', accept: 'image/*', class: 'file-input', id: 'photo-file' });
  const photoBtn = el('label', { for: 'photo-file', class: 'big-btn secondary', text: photoUrl ? 'Change photo' : 'Add a photo' });
  photoBtn.setAttribute('role', 'button');
  photoBtn.tabIndex = 0;
  photoBtn.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    photoBtn.textContent = 'Uploading…';
    try {
      const blob = await compressPhoto(file);
      const fd = new FormData();
      fd.append('photo', blob, blob.type === 'image/webp' ? 'photo.webp' : 'photo.jpg');
      photoUrl = (await api('/admin/api/photos', { method: 'POST', form: fd })).url;
      preview.src = photoUrl;
      photoBtn.textContent = 'Change photo';
    } catch (err) {
      photoBtn.textContent = photoUrl ? 'Change photo' : 'Add a photo';
      toast(err.message, 'error');
    }
    fileInput.value = '';
  });

  const field = (id, label, input, hint) => [el('label', { for: id }, label, hint ? el('span', { class: 'hint', text: hint }) : null), input];
  const name = el('input', { id: 'f-name', type: 'text', maxlength: '80', required: true, value: p?.name ?? '', autocomplete: 'off' });
  const desc = el('textarea', { id: 'f-desc', maxlength: '500' });
  desc.value = p?.description ?? '';
  const price = el('input', { id: 'f-price', type: 'text', inputmode: 'decimal', required: true, value: p ? (p.priceCents / 100).toFixed(2) : '', placeholder: '0.00' });
  const batch = el('input', { id: 'f-batch', type: 'number', inputmode: 'numeric', min: '0', max: '1000', required: true, value: p ? String(p.batchQty) : '' });
  const left = el('input', { id: 'f-left', type: 'number', inputmode: 'numeric', min: '0', max: '1000', value: p ? String(p.remainingQty) : '' });
  const sort = el('input', { id: 'f-sort', type: 'number', inputmode: 'numeric', value: String(p?.sortOrder ?? (products.length ? Math.max(...products.map((x) => x.sortOrder)) + 1 : 1)) });
  const visible = el('input', { id: 'f-visible', type: 'checkbox', checked: p ? p.visible : true });
  const error = el('p', { class: 'form-error', role: 'alert' });
  const saveBtn = el('button', { type: 'submit', class: 'big-btn go', text: isNew ? 'Add product' : 'Save changes' });

  form.replaceChildren(
    el('h2', { text: isNew ? 'Add a product' : 'Edit product' }),
    el('div', { class: 'photo-picker' }, preview, el('div', {}, photoBtn, fileInput)),
    ...field('f-name', 'Name', name),
    ...field('f-desc', 'Description', desc, 'A sentence or two customers will see.'),
    el('div', { class: 'row2' },
      el('div', {}, ...field('f-price', 'Price', el('div', { class: 'money' }, price))),
      el('div', {}, ...field('f-batch', 'Bake each week', batch))),
    el('div', { class: 'row2' },
      el('div', {}, ...field('f-left', 'Left right now', left, isNew ? 'Leave empty to start full' : null)),
      el('div', {}, ...field('f-sort', 'Position', sort, '1 = first on the page'))),
    el('label', { class: 'switch-row' }, el('span', { text: 'Show in the shop' }), visible),
    error,
    saveBtn,
    el('button', { type: 'button', class: 'big-btn secondary', text: 'Cancel', onclick: () => d.close() }),
    isNew ? null : el('button', { type: 'button', class: 'big-btn danger', text: 'Delete this product', onclick: () => deleteProduct(p) }),
  );

  form.onsubmit = async (e) => {
    e.preventDefault();
    error.textContent = '';
    const cents = Math.round(Number(price.value.replace(/[$,\s]/g, '')) * 100);
    if (!name.value.trim()) return (error.textContent = 'Please enter a name.');
    if (!Number.isFinite(cents) || cents < 0 || price.value.trim() === '') return (error.textContent = 'Please enter a price, like 12.50');
    if (batch.value === '') return (error.textContent = 'How many do you bake each week?');
    const payload = {
      name: name.value,
      description: desc.value,
      priceCents: cents,
      batchQty: Number(batch.value),
      sortOrder: Number(sort.value || 0),
      visible: visible.checked,
      photoUrl,
      remainingQty: left.value === '' ? undefined : Number(left.value),
      remainingWas: p?.remainingQty,
    };
    await busy(saveBtn, 'Saving…', async () => {
      try {
        if (isNew) await api('/admin/api/products', { method: 'POST', json: payload });
        else await api(`/admin/api/products/${p.id}`, { method: 'PUT', json: payload });
        d.close();
        toast('Saved!');
        loadProducts();
      } catch (err) {
        error.textContent = err.message;
        if (err.data?.code === 'stock_changed') {
          left.value = String(err.data.remainingQty);
          p.remainingQty = err.data.remainingQty;
        }
      }
    });
  };

  d.showModal();
  if (isNew) name.focus();
}

async function deleteProduct(p) {
  const ok = await confirmBox({
    title: `Delete “${p.name}”?`,
    body: [
      el('p', { text: 'This removes it for good. Past orders are not affected.' }),
      el('p', { class: 'muted', text: 'Tip: to take it off the shop for a while, use “Show in the shop” instead.' }),
    ],
    ok: 'Yes, delete it',
    danger: true,
  });
  if (!ok) return;
  try {
    await api(`/admin/api/products/${p.id}`, { method: 'DELETE' });
    $('#product-dialog').close();
    toast('Deleted.');
    loadProducts();
  } catch (err) {
    toast(err.message, 'error');
  }
}

// ---------------------------------------------------------------------------
// Account
// ---------------------------------------------------------------------------
function accountCards() {
  const cur = el('input', { id: 'pw-current', type: 'password', autocomplete: 'current-password' });
  const next = el('input', { id: 'pw-new', type: 'password', autocomplete: 'new-password', minlength: '10' });
  const again = el('input', { id: 'pw-again', type: 'password', autocomplete: 'new-password' });
  const error = el('p', { class: 'form-error', role: 'alert' });
  const save = el('button', { type: 'submit', class: 'big-btn', text: 'Change password' });
  const form = el('form', { class: 'card', novalidate: true },
    el('h2', { text: 'Change your password' }),
    el('label', { for: 'pw-current', text: 'Current password' }), cur,
    el('label', { for: 'pw-new' }, 'New password', el('span', { class: 'hint', text: 'At least 10 characters. A short sentence works well.' })), next,
    el('label', { for: 'pw-again', text: 'New password again' }), again,
    error, save);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.textContent = '';
    if (next.value.length < 10) return (error.textContent = 'Please use at least 10 characters.');
    if (next.value !== again.value) return (error.textContent = "The two new passwords don't match.");
    await busy(save, 'Saving…', async () => {
      try {
        await api('/admin/api/password', { method: 'POST', json: { current: cur.value, next: next.value } });
        form.reset();
        toast('Password changed!');
      } catch (err) {
        error.textContent = err.message;
      }
    });
  });
  const logout = el('button', { type: 'button', class: 'big-btn secondary', text: 'Log out' });
  logout.addEventListener('click', async () => {
    await api('/admin/api/logout', { method: 'POST' }).catch(() => {});
    showLogin();
  });
  return [form, el('div', { class: 'card' }, el('h2', { text: 'Log out' }), el('p', { class: 'muted', text: 'Only needed on a shared computer.' }), logout)];
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------
function startApp() {
  $('#login-view').hidden = true;
  $('#app-view').hidden = false;
  const tab = location.hash.slice(1);
  showTab(loaders[tab] ? tab : 'week');
}

(async () => {
  try {
    const me = await api('/admin/api/me');
    $('#test-badge').hidden = !me.testMode;
    if (me.loggedIn) startApp();
    else showLogin(me.setUp ? '' : 'The admin password has not been set up yet. See SETUP.md.');
  } catch (err) {
    showLogin(err.message);
  }
})();

// ---------------------------------------------------------------------------
// Small form dialog (shipping options, tracking number)
// ---------------------------------------------------------------------------
/** Shows a dialog built from `fields`; resolves with the form element on Save, or null. */
function formDialog({ title, fields, save = 'Save', intro }) {
  const d = $('#edit-dialog');
  const form = $('#edit-form');
  const error = el('p', { class: 'form-error', role: 'alert' });
  const saveBtn = el('button', { type: 'submit', class: 'big-btn go', text: save });
  form.replaceChildren(
    el('h2', { text: title }),
    intro ? el('p', { class: 'muted', text: intro }) : null,
    ...fields,
    error,
    el('div', { class: 'dialog-actions' },
      el('button', { type: 'button', class: 'big-btn secondary', text: 'Cancel', onclick: () => d.close('cancel') }),
      saveBtn));
  d.showModal();
  return { d, form, error, saveBtn };
}

// ---------------------------------------------------------------------------
// Orders
// ---------------------------------------------------------------------------
let ordersWeek = null;
const STATUS_LABEL = { paid: 'PAID · TO BAKE', baked: 'BAKED', shipped: 'SHIPPED', refunded: 'REFUNDED' };

async function loadOrders() {
  const panel = $('#tab-orders');
  let data;
  try {
    data = await api(`/admin/api/orders${ordersWeek ? `?week=${ordersWeek}` : ''}`);
  } catch (err) {
    panel.replaceChildren(el('p', { class: 'form-error', text: err.message }));
    return;
  }
  const orders = data.orders;
  const count = (st) => orders.filter((o) => o.status === st).length;
  const weekQ = `?week=${data.week}`;

  const weekPicker = data.weeks.length > 1
    ? el('div', {},
        el('label', { for: 'week-pick', text: 'Which week?' }),
        el('select', { id: 'week-pick', onchange: (e) => { ordersWeek = Number(e.target.value); loadOrders(); } },
          ...data.weeks.map((w) => el('option', { value: String(w), selected: w === data.week, text: w === data.currentWeek ? `This week (week ${w})` : `Week ${w}` }))))
    : null;

  const markAll = count('paid')
    ? el('button', { type: 'button', class: 'big-btn', text: `Mark all as baked (${count('paid')})` })
    : null;
  markAll?.addEventListener('click', async () => {
    if (!(await confirmBox({ title: 'Mark everything as baked?', body: `All ${count('paid')} paid orders will be marked Baked.`, ok: 'Yes, mark baked' }))) return;
    await busy(markAll, 'Saving…', async () => {
      try {
        const r = await api(`/admin/api/orders/mark-baked${weekQ}`, { method: 'POST' });
        toast(`Saved! ${r.count} marked baked.`);
        loadOrders();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  panel.replaceChildren(
    el('div', { class: 'card' },
      weekPicker,
      el('p', { class: 'summary-line', text: orders.length ? `To bake: ${count('paid')} · Baked: ${count('baked')} · Shipped: ${count('shipped')}` : 'No orders for this week yet.' }),
      data.inCheckout ? el('p', { class: 'muted', text: `${data.inCheckout} customer${data.inCheckout === 1 ? ' is' : 's are'} checking out right now.` }) : null,
      orders.length
        ? el('div', { class: 'btn-row' },
            el('a', { class: 'big-btn secondary', href: `/admin/print.html${weekQ}`, target: '_blank', text: 'Print slips' }),
            el('a', { class: 'big-btn secondary', href: `/admin/api/orders.csv${weekQ}`, download: '', text: 'Spreadsheet' }))
        : null,
      markAll),
    ...orders.map((o) => orderCard(o, data.emailReady)));
}

function orderCard(o, emailReady) {
  const pickup = o.shipping.kind === 'pickup';
  const label = o.status === 'shipped' && pickup ? 'PICKED UP' : STATUS_LABEL[o.status];
  const a = o.address;
  const card = el('article', { class: 'order', 'data-status': o.status, 'aria-label': `Order ${o.number}` },
    el('div', { class: 'order-head' },
      el('h2', { text: `#${o.number} · ${o.customer.name || 'No name'}` }),
      el('span', { class: `status-pill ${o.status}`, text: label })),
    el('ul', {}, ...o.items.map((i) => el('li', { text: `${i.qty} × ${i.name}` }))),
    el('div', { class: 'muted', text: `${o.shipping.label}${o.distanceMiles != null ? ` · ${Math.round(o.distanceMiles)} mi` : ''} · ${money(o.totalCents)} paid` }),
    a ? el('address', {},
          el('div', { text: a.name || o.customer.name || '' }),
          el('div', { text: a.line1 || '' }),
          a.line2 ? el('div', { text: a.line2 }) : null,
          el('div', { text: `${a.city || ''}, ${a.state || ''} ${a.postal || ''}` }))
      : el('address', { text: 'Local pickup' }),
    el('div', { class: 'contact' },
      o.customer.phone ? el('a', { href: `tel:${o.customer.phone}`, text: o.customer.phone }) : null,
      o.customer.email ? el('a', { href: `mailto:${o.customer.email}`, text: o.customer.email }) : null),
    o.trackingNumber ? el('p', {}, 'Tracking: ', el('a', { href: `https://tools.usps.com/go/TrackConfirmAction?tLabels=${encodeURIComponent(o.trackingNumber.replace(/\s/g, ''))}`, target: '_blank', rel: 'noopener', text: o.trackingNumber })) : null,
    o.note ? el('div', { class: 'note', text: o.note }) : null);

  const setStatus = async (status, extra = {}, btn) => {
    const run = async () => {
      try {
        const r = await api(`/admin/api/orders/${o.id}`, { method: 'PATCH', json: { status, ...extra } });
        const emailMsg = { sent: ' Customer emailed.', failed: ' (The email to the customer didn’t send.)' }[r.email] ?? '';
        toast(`Saved!${emailMsg}`, r.email === 'failed' ? 'error' : 'ok');
        loadOrders();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
    return btn ? busy(btn, 'Saving…', run) : run();
  };

  if (o.status === 'paid') {
    const b = el('button', { type: 'button', class: 'big-btn', text: 'Mark as baked' });
    b.addEventListener('click', () => setStatus('baked', {}, b));
    card.append(b);
  }
  if (o.status === 'paid' || o.status === 'baked') {
    const b = el('button', { type: 'button', class: 'big-btn go', text: pickup ? 'Mark as picked up' : 'Mark as shipped' });
    b.addEventListener('click', () => (pickup ? setStatus('shipped', {}, b) : shipDialog(o, emailReady, setStatus)));
    card.append(b);
  }
  if (o.status !== 'refunded') {
    const links = el('div', { class: 'small-links' },
      el('button', { type: 'button', class: 'link-btn', text: pickup ? 'Edit note' : 'Edit tracking or note', onclick: () => editOrderDialog(o, pickup) }));
    if (o.status !== 'paid') {
      const back = o.status === 'shipped' ? 'baked' : 'paid';
      links.append(el('button', { type: 'button', class: 'link-btn', text: 'Undo last step', onclick: () => setStatus(back) }));
    }
    card.append(links);
  }
  return card;
}

function shipDialog(o, emailReady, setStatus) {
  const input = el('input', { id: 'tracking', type: 'text', inputmode: 'text', autocomplete: 'off', placeholder: 'Paste the USPS tracking number' });
  const { d, form, error } = formDialog({
    title: `Ship order #${o.number}`,
    intro: emailReady ? 'If you add the tracking number, the customer gets an email with a tracking link.' : 'Tracking number is optional.',
    fields: [el('label', { for: 'tracking', text: 'Tracking number' }), input],
    save: 'Mark as shipped',
  });
  input.focus();
  form.onsubmit = async (e) => {
    e.preventDefault();
    error.textContent = '';
    d.close('ok');
    await setStatus('shipped', { trackingNumber: input.value });
  };
}

function editOrderDialog(o, pickup) {
  const tracking = el('input', { id: 'e-tracking', type: 'text', value: o.trackingNumber || '', autocomplete: 'off' });
  const note = el('textarea', { id: 'e-note', maxlength: '1000' });
  note.value = o.note || '';
  const { d, form, error, saveBtn } = formDialog({
    title: `Order #${o.number}`,
    fields: [
      pickup ? null : el('label', { for: 'e-tracking', text: 'Tracking number' }),
      pickup ? null : tracking,
      el('label', { for: 'e-note' }, 'Note', el('span', { class: 'hint', text: 'Only you see this.' })),
      note,
    ].filter(Boolean),
  });
  form.onsubmit = async (e) => {
    e.preventDefault();
    await busy(saveBtn, 'Saving…', async () => {
      try {
        await api(`/admin/api/orders/${o.id}`, { method: 'PATCH', json: pickup ? { note: note.value } : { trackingNumber: tracking.value, note: note.value } });
        d.close('ok');
        toast('Saved!');
        loadOrders();
      } catch (err) {
        error.textContent = err.message;
      }
    });
  };
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
async function loadSettings() {
  const panel = $('#tab-settings');
  let data;
  try {
    data = await api('/admin/api/settings');
  } catch (err) {
    panel.replaceChildren(el('p', { class: 'form-error', text: err.message }));
    return;
  }
  const s = data.settings;

  /** A settings card with its own Save button that sends only its own fields. */
  const section = (title, intro, fields, collect) => {
    const error = el('p', { class: 'form-error', role: 'alert' });
    const save = el('button', { type: 'submit', class: 'big-btn', text: 'Save' });
    const form = el('form', { class: 'card', novalidate: true }, el('h2', { text: title }), intro ? el('p', { class: 'muted', text: intro }) : null, ...fields, error, save);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      error.textContent = '';
      let payload;
      try {
        payload = collect();
      } catch (err) {
        error.textContent = err.message;
        return;
      }
      await busy(save, 'Saving…', async () => {
        try {
          await api('/admin/api/settings', { method: 'PUT', json: payload });
          toast('Saved!');
        } catch (err) {
          error.textContent = err.message;
        }
      });
    });
    return form;
  };
  const daySelect = (id, value) => el('select', { id }, ...data.days.map((d, i) => el('option', { value: String(i), selected: i === value, text: d })));
  const switchRow = (id, label, checked) => {
    const input = el('input', { id, type: 'checkbox', checked });
    return [el('label', { class: 'switch-row' }, el('span', { text: label }), input), input];
  };

  // 1. Schedule
  const cutDay = daySelect('s-cut-day', s.cutoff_day);
  cutDay.setAttribute('aria-label', 'Last day to order');
  const cutTime = el('input', { id: 's-cut-time', type: 'time', value: s.cutoff_time, 'aria-label': 'Last time to order' });
  const reDay = daySelect('s-re-day', s.reopen_day);
  reDay.setAttribute('aria-label', 'Day the store reopens');
  const reTime = el('input', { id: 's-re-time', type: 'time', value: s.reopen_time, 'aria-label': 'Time the store reopens' });
  const [autoRow, auto] = switchRow('s-auto', 'Start each new week automatically', s.auto_reset);
  const schedule = section('Order deadline', 'Times are Eastern time.', [
    el('p', { class: 'field-title', text: 'Last day to order' }),
    el('div', { class: 'row2' }, el('div', {}, cutDay), el('div', {}, cutTime)),
    el('p', { class: 'field-title', text: 'Store reopens' }),
    el('div', { class: 'row2' }, el('div', {}, reDay), el('div', {}, reTime)),
    autoRow,
    el('p', { class: 'muted', text: 'When on, every product refills to its full batch and the store opens at the reopen time. When off, the store stays closed until you press Start New Week.' }),
  ], () => ({ cutoff_day: Number(cutDay.value), cutoff_time: cutTime.value, reopen_day: Number(reDay.value), reopen_time: reTime.value, auto_reset: auto.checked }));

  // 2. Shipping options + where we ship
  const optionRows = data.shipping.map((o) => el('div', { class: 'option-row' },
    el('div', {},
      el('strong', { text: o.label }), o.enabled ? null : el('span', { class: 'pill hidden-pill', text: 'OFF' }),
      el('div', { class: 'muted', text: `${o.kind === 'pickup' ? 'Pickup' : 'Shipping'} · ${o.pricing === 'distance' ? 'priced by distance' : o.priceCents ? money(o.priceCents) : 'Free'}` })),
    el('button', { type: 'button', class: 'big-btn secondary', text: 'Edit', 'aria-label': `Edit ${o.label}`, onclick: () => shippingDialog(o) })));
  const allStates = s.allowed_states.length === 0;
  const radioAll = el('input', { type: 'radio', name: 'where', id: 'where-all', checked: allStates });
  const radioSome = el('input', { type: 'radio', name: 'where', id: 'where-some', checked: !allStates });
  const grid = el('div', { class: 'state-grid', hidden: allStates },
    ...data.states.map((st) => el('label', {}, el('input', { type: 'checkbox', value: st.code, checked: s.allowed_states.includes(st.code) }), st.name)));
  radioAll.addEventListener('change', () => (grid.hidden = true));
  radioSome.addEventListener('change', () => (grid.hidden = false));
  const shipping = el('div', { class: 'card' },
    el('h2', { text: 'Shipping & pickup' }),
    ...optionRows,
    el('button', { type: 'button', class: 'big-btn secondary', text: '+ Add an option', onclick: () => shippingDialog(null) }));
  const where = section('Where we ship', null, [
    el('label', { class: 'radio-row' }, radioAll, el('span', { text: 'All 50 states + DC' })),
    el('label', { class: 'radio-row' }, radioSome, el('span', { text: 'Only some states' })),
    grid,
  ], () => {
    if (radioAll.checked) return { allowed_states: [] };
    const picked = [...grid.querySelectorAll('input:checked')].map((i) => i.value);
    if (!picked.length) throw new Error('Pick at least one state, or choose "All 50 states".');
    return { allowed_states: picked };
  });

  // 3. Website text
  const ta = (id, value, cls) => { const t = el('textarea', { id, class: cls || '' }); t.value = value; return t; };
  const banner = el('input', { id: 's-banner', type: 'text', value: s.banner_text, maxlength: '300' });
  const about = ta('s-about', s.about_text, 'tall');
  const faq = ta('s-faq', s.faq_text, 'tall');
  const shipPol = ta('s-shippol', s.shipping_policy_text);
  const refund = ta('s-refund', s.refund_policy_text);
  const texts = section('Website text', 'Tips: start a line with ## to make a heading, or "- " for a bullet point. Leave a blank line between paragraphs.', [
    el('label', { for: 's-banner' }, 'Banner on the home page', el('span', { class: 'hint', text: '{cutoff} becomes the order deadline, like "Saturday 11:59 PM".' })), banner,
    el('label', { for: 's-about', text: 'About us' }), about,
    el('label', { for: 's-faq', text: 'Questions & answers (FAQ)' }), faq,
    el('label', { for: 's-shippol', text: 'Shipping policy' }), shipPol,
    el('label', { for: 's-refund', text: 'Refund policy' }), refund,
  ], () => ({ banner_text: banner.value, about_text: about.value, faq_text: faq.value, shipping_policy_text: shipPol.value, refund_policy_text: refund.value }));

  // 4. Contact & shop details
  const name = el('input', { id: 's-name', type: 'text', value: s.store_name });
  const cEmail = el('input', { id: 's-email', type: 'email', value: s.contact_email, autocomplete: 'email' });
  const phone = el('input', { id: 's-phone', type: 'text', inputmode: 'tel', value: s.contact_phone, placeholder: 'Optional' });
  const low = el('input', { id: 's-low', type: 'number', inputmode: 'numeric', min: '0', max: '100', value: String(s.low_stock_threshold) });
  const contact = section('Contact & shop details', null, [
    el('label', { for: 's-name', text: 'Shop name' }), name,
    el('label', { for: 's-email', text: 'Contact email (shown to customers)' }), cEmail,
    el('label', { for: 's-phone', text: 'Phone (shown to customers)' }), phone,
    el('label', { for: 's-low' }, 'Show "Only a few left!" at', el('span', { class: 'hint', text: 'When this many or fewer are left.' })), low,
  ], () => ({ store_name: name.value, contact_email: cEmail.value, contact_phone: phone.value, low_stock_threshold: Number(low.value) }));

  // 5. Emails & tax
  const [emailRow, emailOn] = switchRow('s-shipmail', 'Email customers when their order ships', s.shipped_email_enabled);
  const [taxRow, taxOn] = switchRow('s-tax', 'Collect sales tax (Stripe Tax)', s.stripe_tax_enabled);
  const extras = section('Emails & sales tax', null, [
    emailRow,
    el('p', { class: data.emailSetUp ? 'notice ok' : 'notice', text: data.emailSetUp ? 'Email sending is set up.' : 'Email sending isn’t set up yet, so no emails go out. (Ask your helper; see SETUP.md.)' }),
    taxRow,
    el('p', { class: 'muted', text: 'Only turn this on after sales tax is set up in your Stripe account (Settings → Tax). Stripe charges a small fee per order for this.' }),
  ], () => ({ shipped_email_enabled: emailOn.checked, stripe_tax_enabled: taxOn.checked }));

  panel.replaceChildren(schedule, meetSection(s, section), await tiersCard(), shipping, where, texts, contact, extras, await notificationsCard(), await backupCard(), ...accountCards());
}

function shippingDialog(o) {
  const isNew = !o;
  const label = el('input', { id: 'o-label', type: 'text', maxlength: '60', value: o?.label ?? '' });
  const desc = el('input', { id: 'o-desc', type: 'text', maxlength: '200', value: o?.description ?? '' });
  const price = el('input', { id: 'o-price', type: 'text', inputmode: 'decimal', value: o ? (o.priceCents / 100).toFixed(2) : '' });
  const kind = el('select', { id: 'o-kind' },
    el('option', { value: 'ship', selected: o?.kind !== 'pickup', text: 'Shipping (asks for an address)' }),
    el('option', { value: 'pickup', selected: o?.kind === 'pickup', text: 'Pickup (no address needed)' }));
  const enabled = el('input', { id: 'o-on', type: 'checkbox', checked: o ? o.enabled : true });
  const pricing = el('select', { id: 'o-pricing' },
    el('option', { value: 'distance', selected: o ? o.pricing === 'distance' : true, text: 'By distance (from the ZIP code)' }),
    el('option', { value: 'flat', selected: o ? o.pricing !== 'distance' : false, text: 'Same price everywhere' }));
  const syncPricing = () => { pricing.disabled = kind.value === 'pickup'; if (kind.value === 'pickup') pricing.value = 'flat'; };
  kind.addEventListener('change', syncPricing);
  syncPricing();
  const fields = [
    el('label', { for: 'o-label', text: 'Name customers see' }), label,
    el('label', { for: 'o-desc', text: 'Short description' }), desc,
    el('label', { for: 'o-price', text: 'Price' }), el('div', { class: 'money' }, price),
    el('label', { for: 'o-kind', text: 'Type' }), kind,
    el('label', { for: 'o-pricing', text: 'Price' }), pricing,
    el('p', { class: 'muted', text: '“By distance” uses your delivery price steps (Settings → Delivery area & prices). The price above is then ignored.' }),
    el('label', { class: 'switch-row' }, el('span', { text: 'Offer this option' }), enabled),
  ];
  const { d, form, error, saveBtn } = formDialog({ title: isNew ? 'Add a shipping option' : 'Edit shipping option', fields });
  if (!isNew) {
    form.append(el('button', { type: 'button', class: 'big-btn danger', text: 'Delete this option', onclick: async () => {
      d.close('cancel');
      if (!(await confirmBox({ title: `Delete “${o.label}”?`, body: 'Customers won’t see it anymore. Past orders are not affected.', ok: 'Yes, delete it', danger: true }))) return;
      try {
        await api(`/admin/api/shipping/${o.id}`, { method: 'DELETE' });
        toast('Deleted.');
        loadSettings();
      } catch (err) {
        toast(err.message, 'error');
      }
    } }));
  }
  form.onsubmit = async (e) => {
    e.preventDefault();
    const cents = Math.round(Number(price.value.replace(/[$,\s]/g, '')) * 100);
    if (!label.value.trim()) return (error.textContent = 'Please enter a name.');
    if (price.value.trim() === '' || !Number.isFinite(cents) || cents < 0) return (error.textContent = 'Please enter a price, like 15.00 (or 0 for free).');
    const payload = { label: label.value, description: desc.value, priceCents: cents, kind: kind.value, pricing: pricing.value, enabled: enabled.checked, sortOrder: o?.sortOrder ?? 99 };
    await busy(saveBtn, 'Saving…', async () => {
      try {
        const r = isNew ? await api('/admin/api/shipping', { method: 'POST', json: payload }) : await api(`/admin/api/shipping/${o.id}`, { method: 'PUT', json: payload });
        d.close('ok');
        toast(r.warning || 'Saved!', r.warning ? 'error' : 'ok');
        loadSettings();
      } catch (err) {
        error.textContent = err.message;
      }
    });
  };
}

async function backupCard() {
  const card = el('div', { class: 'card' }, el('h2', { text: 'Backups' }));
  let data = { lastBackupAt: null, backups: [] };
  try {
    data = await api('/admin/api/backups');
  } catch {
    /* show the card anyway */
  }
  const when = (t) => new Date(t).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  card.append(
    el('p', { class: 'muted', text: 'A copy of everything (products, orders, settings) is saved automatically once a week. The last 8 are kept.' }),
    el('p', { class: data.lastBackupAt ? 'notice ok' : 'notice', text: data.lastBackupAt ? `Last backup: ${when(data.lastBackupAt)}` : 'No backup yet. The first one happens automatically soon.' }));
  if (data.backups.length) {
    card.append(el('ul', {}, ...data.backups.slice(0, 8).map((b) =>
      el('li', {}, el('a', { href: `/admin/api/backups/download?key=${encodeURIComponent(b.key)}`, download: '', text: when(b.uploaded) }), ` (${Math.max(1, Math.round(b.size / 1024))} KB)`))));
  }
  const now = el('button', { type: 'button', class: 'big-btn secondary', text: 'Back up now' });
  now.addEventListener('click', () => busy(now, 'Backing up…', async () => {
    try {
      await api('/admin/api/backups', { method: 'POST' });
      toast('Backup saved!');
      loadSettings();
    } catch (err) {
      toast(err.message, 'error');
    }
  }));
  card.append(now);
  return card;
}

// Installable app: lets "Add to Home Screen" work and shows a friendly page when offline.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/admin/sw.js', { scope: '/admin/' }).catch(() => {});
}

// ---------------------------------------------------------------------------
// Reviews (customer reviews to approve) + testimonials (added by you)
// ---------------------------------------------------------------------------
const starText = (n) => '★'.repeat(n) + '☆'.repeat(5 - n);

async function loadReviews() {
  const panel = $('#tab-reviews');
  let reviews, testimonials;
  try {
    [{ reviews }, { testimonials }] = await Promise.all([api('/admin/api/reviews'), api('/admin/api/testimonials')]);
  } catch (err) {
    panel.replaceChildren(el('p', { class: 'form-error', text: err.message }));
    return;
  }
  const setStatus = async (r, status, msg) => {
    try {
      await api(`/admin/api/reviews/${r.id}`, { method: 'PATCH', json: { status } });
      toast(msg);
      loadReviews();
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  const reviewCard = (r) => {
    const card = el('article', { class: 'review-card', 'data-status': r.status, 'aria-label': `Review from ${r.name}` },
      el('div', { class: 'order-head' },
        el('span', { class: 'stars', 'aria-label': `${r.rating} out of 5 stars`, text: starText(r.rating) }),
        el('span', { class: `status-pill ${r.status === 'approved' ? 'shipped' : r.status === 'pending' ? 'paid' : 'refunded'}`, text: { pending: 'WAITING FOR YOU', approved: 'ON THE SITE', hidden: 'HIDDEN' }[r.status] })),
      el('blockquote', { text: r.body }),
      el('div', { class: 'muted', text: `Shown as “${r.name}” · order #${1000 + r.orderId}${r.customerName ? ` (${r.customerName})` : ''} · ${new Date(r.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}` }));
    if (r.status !== 'approved') card.append(el('button', { type: 'button', class: 'big-btn go', text: 'Show on the site', onclick: () => setStatus(r, 'approved', 'Saved! The review is on the site.') }));
    if (r.status !== 'hidden') card.append(el('button', { type: 'button', class: 'big-btn secondary', text: r.status === 'approved' ? 'Take it off the site' : 'Don’t show it', onclick: () => setStatus(r, 'hidden', 'Saved! The review is hidden.') }));
    card.append(el('div', { class: 'small-links' }, el('button', { type: 'button', class: 'link-btn', text: 'Delete', onclick: async () => {
      if (!(await confirmBox({ title: 'Delete this review?', body: 'It will be gone for good, and this customer can’t leave another one for this order.', ok: 'Yes, delete it', danger: true }))) return;
      await api(`/admin/api/reviews/${r.id}`, { method: 'DELETE' }).catch((e) => toast(e.message, 'error'));
      toast('Deleted.');
      loadReviews();
    } })));
    return card;
  };
  const pending = reviews.filter((r) => r.status === 'pending');
  const others = reviews.filter((r) => r.status !== 'pending');

  const testimonialRows = testimonials.map((t) => el('div', { class: 'option-row' },
    el('div', {}, el('strong', { text: t.name }), t.visible ? null : el('span', { class: 'pill hidden-pill', text: 'HIDDEN' }),
      el('div', { class: 'muted', text: `“${t.quote.length > 80 ? `${t.quote.slice(0, 80)}…` : t.quote}”${t.town ? ` · ${t.town}` : ''}` })),
    el('button', { type: 'button', class: 'big-btn secondary', text: 'Edit', 'aria-label': `Edit testimonial from ${t.name}`, onclick: () => testimonialDialog(t) })));

  panel.replaceChildren(
    el('div', { class: 'card' },
      el('h2', { text: 'Customer reviews' }),
      el('p', { class: 'muted', text: 'After an order ships, the customer gets a link to leave a review. Reviews stay hidden until you choose “Show on the site”.' }),
      pending.length ? null : el('p', { class: 'notice ok', text: reviews.length ? 'No new reviews waiting.' : 'No reviews yet. They’ll appear here after your first orders ship.' })),
    ...pending.map(reviewCard),
    ...(others.length ? [el('h2', { text: 'Earlier reviews' }), ...others.map(reviewCard)] : []),
    el('div', { class: 'card' },
      el('h2', { text: 'Testimonials' }),
      el('p', { class: 'muted', text: 'Kind words people told you in person, by text or email. Add them here (with their permission) to show on the home page.' }),
      ...testimonialRows,
      el('button', { type: 'button', class: 'big-btn secondary', text: '+ Add a testimonial', onclick: () => testimonialDialog(null) })));
}

function testimonialDialog(t) {
  const isNew = !t;
  const name = el('input', { id: 't-name', type: 'text', maxlength: '60', value: t?.name ?? '' });
  const town = el('input', { id: 't-town', type: 'text', maxlength: '60', value: t?.town ?? '', placeholder: 'Optional' });
  const quote = el('textarea', { id: 't-quote', maxlength: '600' });
  quote.value = t?.quote ?? '';
  const visible = el('input', { id: 't-on', type: 'checkbox', checked: t ? t.visible : true });
  const { d, form, error, saveBtn } = formDialog({
    title: isNew ? 'Add a testimonial' : 'Edit testimonial',
    fields: [
      el('label', { for: 't-quote', text: 'What they said' }), quote,
      el('label', { for: 't-name', text: 'Their name' }), name,
      el('label', { for: 't-town', text: 'Their town' }), town,
      el('label', { class: 'switch-row' }, el('span', { text: 'Show on the site' }), visible),
    ],
  });
  if (!isNew) {
    form.append(el('button', { type: 'button', class: 'big-btn danger', text: 'Delete this testimonial', onclick: async () => {
      d.close('cancel');
      if (!(await confirmBox({ title: 'Delete this testimonial?', body: 'It will be removed from the site for good.', ok: 'Yes, delete it', danger: true }))) return;
      await api(`/admin/api/testimonials/${t.id}`, { method: 'DELETE' }).catch((e) => toast(e.message, 'error'));
      toast('Deleted.');
      loadReviews();
    } }));
  }
  form.onsubmit = async (e) => {
    e.preventDefault();
    const payload = { name: name.value, town: town.value, quote: quote.value, visible: visible.checked, sortOrder: t?.sortOrder ?? 0 };
    await busy(saveBtn, 'Saving…', async () => {
      try {
        await api(isNew ? '/admin/api/testimonials' : `/admin/api/testimonials/${t.id}`, { method: isNew ? 'POST' : 'PUT', json: payload });
        d.close('ok');
        toast('Saved!');
        loadReviews();
      } catch (err) {
        error.textContent = err.message;
      }
    });
  };
}


// ---- Settings: Meet Sam ----
function meetSection(s, section) {
  let photoUrl = s.meet_photo_url;
  const preview = el('img', { src: photoUrl || '/img/baker-placeholder.svg', alt: 'Your photo', width: '120', height: '150' });
  const file = el('input', { type: 'file', accept: 'image/*', class: 'file-input', id: 'meet-file' });
  const pick = el('label', { for: 'meet-file', class: 'big-btn secondary', role: 'button', tabindex: '0', text: 'Change photo' });
  pick.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); file.click(); } });
  file.addEventListener('change', async () => {
    const f = file.files?.[0];
    if (!f) return;
    pick.textContent = 'Uploading…';
    try {
      const blob = await compressPhoto(f);
      const fd = new FormData();
      fd.append('photo', blob, blob.type === 'image/webp' ? 'photo.webp' : 'photo.jpg');
      photoUrl = (await api('/admin/api/photos', { method: 'POST', form: fd })).url;
      preview.src = photoUrl;
      toast('Photo uploaded. Press Save to use it.');
    } catch (err) {
      toast(err.message, 'error');
    }
    pick.textContent = 'Change photo';
    file.value = '';
  });
  const on = el('input', { id: 'm-on', type: 'checkbox', checked: s.meet_enabled });
  const title = el('input', { id: 'm-title', type: 'text', maxlength: '80', value: s.meet_title });
  const tagline = el('input', { id: 'm-tagline', type: 'text', maxlength: '120', value: s.meet_tagline });
  const bio = el('textarea', { id: 'm-bio', maxlength: '1200' });
  bio.value = s.meet_bio;
  const facts = [0, 1, 2, 3].map((i) => ({
    label: el('input', { type: 'text', maxlength: '40', value: s.meet_facts[i]?.label ?? '', 'aria-label': `Fun fact ${i + 1}: title`, placeholder: ['Off the clock', 'Signature bake', 'Secret weapon', 'Looking for'][i] }),
    value: el('input', { type: 'text', maxlength: '160', value: s.meet_facts[i]?.value ?? '', 'aria-label': `Fun fact ${i + 1}: answer` }),
  }));
  return section('Meet Sam', 'The card at the top of the home page (and on the About page). Replace every “[Placeholder…]”: they show with a dashed outline on the site until you do.', [
    el('label', { class: 'switch-row' }, el('span', { text: 'Show the card' }), on),
    el('p', { class: 'field-title', text: 'Photo' }),
    el('div', { class: 'meet-preview' }, preview, el('div', {}, pick, file)),
    el('label', { for: 'm-title', text: 'Headline' }), title,
    el('label', { for: 'm-tagline', text: 'Line under the headline' }), tagline,
    el('label', { for: 'm-bio', text: 'About you' }), bio,
    el('p', { class: 'field-title', text: 'Fun facts (up to 4)' }),
    ...facts.map((f) => el('div', { class: 'fact-row' }, f.label, f.value)),
  ], () => ({
    meet_enabled: on.checked,
    meet_title: title.value,
    meet_tagline: tagline.value,
    meet_bio: bio.value,
    meet_photo_url: photoUrl || '/img/baker-placeholder.svg',
    meet_facts: facts.map((f) => ({ label: f.label.value.trim(), value: f.value.value.trim() })).filter((f) => f.label && f.value),
  }));
}

// ---- Settings: delivery area & distance prices ----
async function tiersCard() {
  let data;
  try {
    data = await api('/admin/api/shipping-tiers');
  } catch {
    data = { tiers: [], radiusMiles: 0 };
  }
  const rows = el('div', {});
  const radius = el('p', { class: 'notice ok' });
  const updateRadius = () => {
    const miles = [...rows.querySelectorAll('input[data-k=miles]')].map((i) => Number(i.value) || 0);
    const max = Math.max(0, ...miles);
    radius.textContent = max ? `We deliver up to ${max} miles from Springfield, IL (ZIP 62701).` : 'Add at least one step to offer shipping.';
  };
  const addRow = (t = { maxMiles: '', priceCents: null }) => {
    const n = rows.children.length + 1;
    const miles = el('input', { type: 'number', inputmode: 'numeric', min: '1', max: '3000', value: String(t.maxMiles), 'data-k': 'miles', id: `tier-m-${n}` });
    const price = el('input', { type: 'text', inputmode: 'decimal', value: t.priceCents == null ? '' : (t.priceCents / 100).toFixed(2), 'data-k': 'price', id: `tier-p-${n}` });
    miles.addEventListener('input', updateRadius);
    const row = el('div', { class: 'tier-row' },
      el('div', {}, el('label', { for: miles.id, text: 'Up to (miles)' }), miles),
      el('div', {}, el('label', { for: price.id, text: 'Shipping price' }), el('div', { class: 'money' }, price)),
      el('button', { type: 'button', class: 'big-btn danger', text: '✕', 'aria-label': 'Remove this step', onclick: () => { row.remove(); updateRadius(); } }));
    rows.append(row);
    updateRadius();
  };
  data.tiers.forEach(addRow);
  const error = el('p', { class: 'form-error', role: 'alert' });
  const save = el('button', { type: 'submit', class: 'big-btn', text: 'Save' });
  const form = el('form', { class: 'card', novalidate: true },
    el('h2', { text: 'Delivery area & prices' }),
    el('p', { class: 'muted', text: 'Shipping is priced by straight-line distance from your ZIP code. The last step’s miles is how far you deliver.' }),
    rows,
    el('button', { type: 'button', class: 'big-btn secondary', text: '+ Add a step', onclick: () => addRow() }),
    radius, error, save);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.textContent = '';
    const tiers = [...rows.children].map((r) => ({
      maxMiles: Number(r.querySelector('[data-k=miles]').value),
      priceCents: Math.round(Number(r.querySelector('[data-k=price]').value.replace(/[$,\s]/g, '')) * 100),
    }));
    if (!tiers.length) return (error.textContent = 'Add at least one step.');
    if (tiers.some((t) => !Number.isInteger(t.maxMiles) || t.maxMiles < 1 || !Number.isFinite(t.priceCents) || t.priceCents < 0)) {
      return (error.textContent = 'Every step needs miles (a whole number) and a price, like 8.00.');
    }
    await busy(save, 'Saving…', async () => {
      try {
        const r = await api('/admin/api/shipping-tiers', { method: 'PUT', json: { tiers } });
        toast(`Saved! You deliver up to ${r.radiusMiles} miles.`);
        loadSettings();
      } catch (err) {
        error.textContent = err.message;
      }
    });
  });
  return form;
}

// ---- Settings: notifications on this phone ----
function urlB64ToBytes(b64) {
  const s = (b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

function deviceName() {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Android/.test(ua)) return 'Android phone';
  if (/Mac/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows computer';
  return 'This device';
}

async function notificationsCard() {
  const card = el('div', { class: 'card' }, el('h2', { text: 'New-order notifications' }));
  let info;
  try {
    info = await api('/admin/api/push');
  } catch {
    info = { configured: false, devices: [] };
  }
  const isIos = /iPhone|iPad/.test(navigator.userAgent);
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

  if (!info.configured) {
    card.append(el('p', { class: 'notice', text: 'Notifications aren’t set up on the website yet. Ask your helper (SETUP.md, “Push notifications”).' }));
    return card;
  }
  if (isIos && !standalone) {
    card.append(
      el('p', { class: 'notice', text: 'On iPhone, notifications only work from the app on your Home Screen.' }),
      el('ol', {}, el('li', { text: 'In Safari, tap the Share button (square with an arrow).' }), el('li', { text: 'Tap “Add to Home Screen”, then “Add”.' }), el('li', { text: 'Open the pretzel app from your Home Screen and come back here.' })));
    return card;
  }
  if (!supported) {
    card.append(el('p', { class: 'notice', text: 'This browser can’t show notifications. Try Chrome, or the Home Screen app on iPhone.' }));
    return card;
  }

  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  const here = sub && info.devices.some((d) => d.endpoint === sub.endpoint);
  card.append(el('p', { class: here ? 'notice ok' : 'muted', text: here ? 'This phone gets a notification for every new order.' : 'Get a notification on this phone whenever someone places an order.' }));

  if (!here) {
    const on = el('button', { type: 'button', class: 'big-btn go', text: 'Notify me on new orders' });
    on.addEventListener('click', () => busy(on, 'Turning on…', async () => {
      try {
        // Must come straight from a tap (iPhone rule).
        const perm = await Notification.requestPermission();
        if (perm !== 'granted') throw new Error('Notifications are blocked. Allow them in your phone’s Settings for this app, then try again.');
        const s = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToBytes(info.publicKey) }));
        await api('/admin/api/push/subscribe', { method: 'POST', json: { subscription: s.toJSON(), label: deviceName() } });
        await api('/admin/api/push/test', { method: 'POST' });
        toast('Notifications are on! A test one is on its way.');
        loadSettings();
      } catch (err) {
        toast(err.message, 'error');
      }
    }));
    card.append(on);
  } else {
    const test = el('button', { type: 'button', class: 'big-btn secondary', text: 'Send a test notification' });
    test.addEventListener('click', () => busy(test, 'Sending…', async () => {
      const r = await api('/admin/api/push/test', { method: 'POST' }).catch((e) => toast(e.message, 'error'));
      if (r) toast(r.sent ? 'Sent! It should arrive in a few seconds.' : 'It didn’t go through. Try turning notifications off and on.', r.sent ? 'ok' : 'error');
    }));
    const off = el('button', { type: 'button', class: 'big-btn danger', text: 'Turn off on this phone' });
    off.addEventListener('click', async () => {
      await api('/admin/api/push/unsubscribe', { method: 'POST', json: { endpoint: sub.endpoint } }).catch(() => {});
      await sub.unsubscribe().catch(() => {});
      toast('Notifications are off on this phone.');
      loadSettings();
    });
    card.append(test, off);
  }
  const others = info.devices.filter((d) => !sub || d.endpoint !== sub.endpoint);
  if (others.length) {
    card.append(el('p', { class: 'field-title', text: 'Other devices getting notifications' }),
      ...others.map((d) => el('div', { class: 'device-row' }, el('span', { text: d.label }),
        el('button', { type: 'button', class: 'link-btn', text: 'Remove', onclick: async () => {
          await api('/admin/api/push/unsubscribe', { method: 'POST', json: { id: d.id } }).catch(() => {});
          loadSettings();
        } }))));
  }
  card.append(el('p', { class: 'muted', text: 'Backup: the Stripe app on your phone also tells you about every payment.' }));
  return card;
}
