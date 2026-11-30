import { MAX_PER_ITEM, fetchJSON, fillContact, formatMoney, getCart, saveCart } from './common.js';

const PENDING_KEY = 'goldentwist-pending-session';
const SHIP_KEY = 'goldentwist-shipping';
const STATE_KEY = 'goldentwist-ship-state';
const ZIP_KEY = 'goldentwist-ship-zip';
let quote = null; // last shipping quote: { optionId, zip, ok, priceCents, miles, message }

const root = document.getElementById('cart-root');
const alertBox = document.getElementById('cart-alert');
let store;
let notes = {}; // product id -> note shown under that line

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v === undefined || v === null) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

function showAlert(message, kind = 'error') {
  alertBox.replaceChildren();
  if (!message) return;
  alertBox.append(el('div', { class: `alert ${kind}`, text: message }));
  alertBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

/** Makes the saved cart match what's actually for sale right now. */
function reconcile() {
  const cart = getCart();
  const byId = new Map(store.products.map((p) => [String(p.id), p]));
  const changes = [];
  for (const [id, qty] of Object.entries(cart)) {
    const p = byId.get(id);
    if (!p) {
      delete cart[id];
      changes.push('An item in your cart is no longer available, so we removed it.');
    } else if (p.remaining <= 0) {
      delete cart[id];
      changes.push(`${p.name} sold out, so we removed it from your cart.`);
    } else if (qty > p.remaining) {
      cart[id] = p.remaining;
      notes[id] = `Only ${p.remaining} left. We lowered your quantity.`;
    }
  }
  saveCart(cart);
  return changes;
}

function selectedShipping() {
  const saved = Number(localStorage.getItem(SHIP_KEY));
  return store.shipping.find((s) => s.id === saved) ?? store.shipping[0];
}

function render() {
  const cart = getCart();
  const lines = store.products.filter((p) => cart[p.id]).map((p) => ({ p, qty: cart[p.id] }));

  if (!lines.length) {
    root.replaceChildren(
      el('div', { class: 'panel center' },
        el('p', { text: 'Your cart is empty.' }),
        el('a', { class: 'btn', href: '/', text: 'See this week’s menu' })),
    );
    return;
  }

  // ---- Items ----
  const list = el('ul', { class: 'cart-lines' });
  for (const { p, qty } of lines) {
    const max = Math.min(p.remaining, MAX_PER_ITEM);
    const setQty = (q) => {
      const c = getCart();
      if (q <= 0) delete c[p.id];
      else c[p.id] = Math.min(q, max);
      delete notes[p.id];
      saveCart(c);
      render();
    };
    const input = el('input', {
      type: 'number', inputmode: 'numeric', min: '1', max: String(max), value: String(qty),
      'aria-label': `Quantity of ${p.name}`,
      onchange: (e) => setQty(Math.max(1, Math.floor(Number(e.target.value)) || 1)),
    });
    list.append(el('li', { class: 'cart-line' },
      el('img', { src: p.photoUrl, alt: '', width: '72', height: '72', loading: 'lazy' }),
      el('div', {},
        el('h3', { text: p.name }),
        el('span', { class: 'unit', text: `${formatMoney(p.priceCents)} each` })),
      el('div', { class: 'cart-line-controls' },
        el('div', { class: 'stepper' },
          el('button', { type: 'button', 'aria-label': `One fewer ${p.name}`, text: '−', disabled: qty <= 1, onclick: () => setQty(qty - 1) }),
          input,
          el('button', { type: 'button', 'aria-label': `One more ${p.name}`, text: '+', disabled: qty >= max, onclick: () => setQty(qty + 1) })),
        el('button', { type: 'button', class: 'link-btn', text: 'Remove', 'aria-label': `Remove ${p.name}`, onclick: () => setQty(0) }),
        el('span', { class: 'line-total', text: formatMoney(p.priceCents * qty) })),
      notes[p.id] ? el('p', { class: 'line-note', text: notes[p.id] }) : null,
    ));
  }

  // ---- Shipping ----
  const ship = selectedShipping();
  const shipField = el('fieldset', {},
    el('legend', { text: 'How would you like to get your order?' }),
    ...store.shipping.map((s) => el('label', { class: 'choice' },
      el('input', {
        type: 'radio', name: 'shipping', value: String(s.id), checked: s.id === ship?.id,
        onchange: () => {
          localStorage.setItem(SHIP_KEY, String(s.id));
          const zip = localStorage.getItem(ZIP_KEY);
          if (s.kind === 'ship' && zip && /^\d{5}$/.test(zip)) getQuote(s, zip);
          else render();
        },
      }),
      el('span', { class: 'choice-main' },
        el('span', { class: 'choice-title' }, el('span', { text: s.label }), el('span', { text: s.pricing === 'distance' ? `from ${formatMoney(s.fromCents)}` : s.priceCents ? formatMoney(s.priceCents) : 'Free' })),
        s.description ? el('span', { class: 'choice-desc', text: s.description }) : null))));

  // ZIP code: shipping is limited to a radius and priced by distance.
  let zipInput = null;
  const quoteOk = ship?.kind !== 'ship' || (quote && quote.ok && quote.optionId === ship.id && quote.zip === (localStorage.getItem(ZIP_KEY) || ''));
  if (ship?.kind === 'ship') {
    zipInput = el('input', {
      id: 'ship-zip', type: 'text', inputmode: 'numeric', autocomplete: 'shipping postal-code', maxlength: '10',
      placeholder: '62701', value: localStorage.getItem(ZIP_KEY) || '', 'aria-describedby': 'zip-result',
    });
    const checkBtn = el('button', { type: 'button', class: 'btn secondary', text: 'Check' });
    const result = el('p', { id: 'zip-result', class: 'zip-result', 'aria-live': 'polite' });
    if (quote && quote.optionId === ship.id && quote.zip === zipInput.value) {
      result.className = `zip-result ${quote.ok ? 'ok' : 'bad'}`;
      result.textContent = quote.ok ? `✓ ${quote.zip} is about ${Math.round(quote.miles)} miles from us. Shipping ${formatMoney(quote.priceCents)}.` : quote.message;
    } else if (store.radiusMiles) {
      result.className = 'zip-result';
      result.textContent = `We deliver within ${store.radiusMiles} miles of Springfield, IL.`;
    }
    const run = () => getQuote(ship, zipInput.value);
    checkBtn.addEventListener('click', run);
    zipInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); run(); } });
    zipInput.addEventListener('input', () => { if (/^\d{5}$/.test(zipInput.value.trim())) run(); });
    shipField.append(el('label', { class: 'field', for: 'ship-zip', text: 'Shipping ZIP code' }), el('div', { class: 'zip-row' }, zipInput, checkBtn), result);
  }

  let stateSelect = null;
  if (ship?.kind === 'ship' && store.allowedStates.length) {
    const saved = localStorage.getItem(STATE_KEY) || '';
    stateSelect = el('select', { id: 'ship-state', required: true, onchange: (e) => localStorage.setItem(STATE_KEY, e.target.value) },
      el('option', { value: '', text: 'Choose a state…' }),
      ...store.allowedStates.map((s) => el('option', { value: s.code, text: s.name, selected: s.code === saved })));
    shipField.append(
      el('label', { class: 'field', for: 'ship-state', text: 'Which state are we shipping to?' }),
      stateSelect,
      el('p', { class: 'fine-print', text: `Right now we ship to: ${store.allowedStates.map((s) => s.name).join(', ')}.` }));
  }

  // ---- Totals ----
  const subtotal = lines.reduce((sum, { p, qty }) => sum + p.priceCents * qty, 0);
  const shipKnown = ship?.kind !== 'ship' || quoteOk;
  const shipCost = ship?.kind === 'ship' ? (quoteOk ? quote.priceCents : 0) : ship?.priceCents ?? 0;
  const totals = el('dl', { class: 'totals' },
    el('dt', { text: 'Subtotal' }), el('dd', { text: formatMoney(subtotal) }),
    el('dt', { text: ship?.kind === 'pickup' ? 'Pickup' : 'Shipping' }), el('dd', { text: !shipKnown ? 'Enter your ZIP' : shipCost ? formatMoney(shipCost) : 'Free' }),
    el('dt', { class: 'grand', text: store.taxEnabled ? 'Total before tax' : 'Total' }),
    el('dd', { class: 'grand', text: shipKnown ? formatMoney(subtotal + shipCost) : `${formatMoney(subtotal)} + shipping` }));

  const canOrder = store.status.canOrder && !!ship;
  const zipRefused = ship?.kind === 'ship' && quote && !quote.ok && quote.optionId === ship.id && /^\d{5}$/.test(quote.zip || '');
  const label = !canOrder ? 'Ordering is closed' : zipRefused ? 'Can’t ship to that ZIP' : !shipKnown ? 'Enter your ZIP code first' : 'Check out securely';
  const button = el('button', { type: 'button', class: 'btn block', text: label, disabled: !canOrder || !shipKnown });
  button.addEventListener('click', () => checkout(button, ship, stateSelect));

  const summary = el('section', { class: 'panel', 'aria-labelledby': 'summary-h' },
    el('h2', { id: 'summary-h', text: 'Order summary' }),
    shipField,
    totals,
    !store.status.canOrder ? el('div', { class: 'alert warn', text: store.status.message }) : null,
    button,
    el('p', { class: 'fine-print', text: `You'll enter your ${ship?.kind === 'pickup' ? 'contact details' : 'address'} and payment on Stripe's secure page. Apple Pay and Google Pay work too.` }),
    store.status.canOrder ? el('p', { class: 'fine-print', text: `This order will be baked ${store.status.bakeDateLabel} and ${ship?.kind === 'pickup' ? 'ready for pickup' : 'shipped'} ${store.status.shipDateLabel}.` }) : null);

  root.replaceChildren(el('div', { class: 'cart-layout' },
    el('section', { class: 'panel', 'aria-labelledby': 'items-h' }, el('h2', { id: 'items-h', class: 'visually-hidden', text: 'Items' }), list),
    summary));
}

async function checkout(button, ship, stateSelect) {
  showAlert('');
  if (stateSelect && !stateSelect.value) {
    showAlert('Please choose the state we’re shipping to.');
    stateSelect.focus();
    return;
  }
  const cart = getCart();
  const items = Object.entries(cart).map(([id, qty]) => ({ id: Number(id), qty }));
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  button.textContent = 'Opening secure checkout…';
  try {
    const data = await fetchJSON('/api/checkout', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        items,
        shippingOptionId: ship.id,
        state: stateSelect?.value || undefined,
        zip: ship.kind === 'ship' ? localStorage.getItem(ZIP_KEY) || undefined : undefined,
        previousSessionId: localStorage.getItem(PENDING_KEY) || undefined,
      }),
    });
    localStorage.setItem(PENDING_KEY, data.sessionId);
    location.href = data.url;
  } catch (e) {
    const shortages = e.data?.shortages;
    if (shortages?.length) {
      const c = getCart();
      for (const s of shortages) {
        if (s.available > 0) {
          c[s.productId] = s.available;
          notes[s.productId] = `Only ${s.available} left. We lowered your quantity.`;
        } else delete c[s.productId];
      }
      saveCart(c);
    }
    if (e.data?.code === 'out_of_range' || e.data?.code === 'zip') quote = null;
    await reload(false);
    showAlert(e.message || 'Something went wrong. Please try again.');
  }
}

/** Asks the server for the shipping price to this ZIP (checked again at checkout). */
async function getQuote(ship, rawZip) {
  const zip = (rawZip || '').trim().slice(0, 5);
  localStorage.setItem(ZIP_KEY, zip);
  if (!/^\d{5}$/.test(zip)) {
    quote = { optionId: ship.id, zip, ok: false, message: 'Please enter a 5-digit ZIP code.' };
    return rerenderKeepingFocus();
  }
  try {
    const q = await fetchJSON(`/api/shipping-quote?zip=${zip}&option=${ship.id}`);
    quote = { optionId: ship.id, ...q, zip };
  } catch (e) {
    quote = { optionId: ship.id, zip, ok: false, message: e.data?.message || e.message };
  }
  rerenderKeepingFocus();
}

function rerenderKeepingFocus() {
  const hadFocus = document.activeElement?.id === 'ship-zip';
  render();
  if (hadFocus) {
    const z = document.getElementById('ship-zip');
    z?.focus();
    z?.setSelectionRange(z.value.length, z.value.length);
  }
}

async function reload(withReconcile = true) {
  store = await fetchJSON('/api/store');
  // Re-price a remembered ZIP (prices or the radius may have changed).
  const ship = store.shipping.find((s) => s.id === Number(localStorage.getItem(SHIP_KEY))) ?? store.shipping[0];
  const savedZip = localStorage.getItem(ZIP_KEY);
  if (ship?.kind === 'ship' && savedZip && /^\d{5}$/.test(savedZip)) {
    try {
      quote = { optionId: ship.id, ...(await fetchJSON(`/api/shipping-quote?zip=${savedZip}&option=${ship.id}`)), zip: savedZip };
    } catch (e) {
      quote = { optionId: ship.id, zip: savedZip, ok: false, message: e.data?.message || e.message };
    }
  }
  fillContact(store.store);
  const changes = withReconcile ? reconcile() : [];
  render();
  if (changes.length) showAlert(changes.join(' '), 'warn');
}

async function start() {
  // Came back from Stripe with "Back" / cancel: free the held items right away.
  const params = new URLSearchParams(location.search);
  const pending = localStorage.getItem(PENDING_KEY);
  if (params.has('canceled') && pending) {
    localStorage.removeItem(PENDING_KEY);
    await fetch('/api/checkout/cancel', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: pending }),
    }).catch(() => {});
    history.replaceState(null, '', '/cart');
  }
  try {
    await reload();
    if (params.has('canceled')) showAlert('Checkout canceled. You weren’t charged, and your cart is still here.', 'info');
  } catch {
    root.replaceChildren(el('p', { class: 'empty', text: 'Sorry, we couldn’t load your cart. Please refresh the page.' }));
  }
}

start();
// Back button from Stripe can restore this page from cache; refresh stock if so.
window.addEventListener('pageshow', (e) => { if (e.persisted) reload(); });
