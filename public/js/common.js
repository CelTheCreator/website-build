// Shared helpers for every public page: cart storage, money formatting,
// the header cart count, footer contact info, and safe text formatting.

const CART_KEY = 'goldentwist-cart-v1';
export const MAX_PER_ITEM = 20;

export function formatMoney(cents) {
  return (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
}

// ---- Cart (stored in this browser only: product id -> quantity) ----
export function getCart() {
  try {
    const raw = JSON.parse(localStorage.getItem(CART_KEY) || '{}');
    const cart = {};
    for (const [id, qty] of Object.entries(raw)) {
      const n = Math.floor(Number(qty));
      if (/^\d+$/.test(id) && n > 0) cart[id] = Math.min(n, MAX_PER_ITEM);
    }
    return cart;
  } catch {
    return {};
  }
}

export function saveCart(cart) {
  localStorage.setItem(CART_KEY, JSON.stringify(cart));
  updateCartCount();
}

export function setCartQty(id, qty) {
  const cart = getCart();
  if (qty > 0) cart[id] = Math.min(qty, MAX_PER_ITEM);
  else delete cart[id];
  saveCart(cart);
}

export function cartItemCount(cart = getCart()) {
  return Object.values(cart).reduce((a, b) => a + b, 0);
}

export function clearCart() {
  localStorage.removeItem(CART_KEY);
  updateCartCount();
}

export function updateCartCount() {
  const n = cartItemCount();
  for (const el of document.querySelectorAll('[data-cart-count]')) {
    el.textContent = String(n);
    el.dataset.empty = String(n === 0);
  }
  for (const el of document.querySelectorAll('[data-cart-label]')) {
    el.textContent = n === 1 ? 'Cart, 1 item' : `Cart, ${n} items`;
  }
}

// Keep the count in sync if the cart changes in another tab.
window.addEventListener('storage', (e) => {
  if (e.key === CART_KEY) updateCartCount();
});

// ---- Server data ----
export async function fetchJSON(url, options) {
  const res = await fetch(url, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Request failed'), { data, status: res.status });
  return data;
}

export function fillContact(store) {
  if (!store) return;
  for (const el of document.querySelectorAll('[data-contact-email]')) {
    el.textContent = store.contactEmail;
    if (el.tagName === 'A') el.href = `mailto:${store.contactEmail}`;
  }
  for (const el of document.querySelectorAll('[data-contact-phone]')) {
    if (!store.contactPhone) { el.hidden = true; continue; }
    el.hidden = false;
    const target = el.querySelector('a') || el;
    target.textContent = store.contactPhone;
    if (target.tagName === 'A') target.href = `tel:${store.contactPhone.replace(/[^\d+]/g, '')}`;
  }
  for (const el of document.querySelectorAll('[data-store-name]')) el.textContent = store.name;
}

// ---- Safe formatted text (for text the owner edits in the admin) ----
// Supports: blank line = new paragraph, "## " = heading, "- " = bullet list,
// **bold**, and automatic links for web addresses and email addresses.
// Built with DOM nodes only, so no HTML from the text is ever run.
const INLINE = /(\*\*[^*]+\*\*|https?:\/\/[^\s<]+[^\s<.,;:!?)]|[\w.+-]+@[\w-]+\.[\w.-]*\w)/g;

function appendInline(parent, text) {
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) parent.append(text.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith('**')) {
      const b = document.createElement('strong');
      b.textContent = tok.slice(2, -2);
      parent.append(b);
    } else {
      const a = document.createElement('a');
      a.textContent = tok;
      a.href = tok.includes('@') && !tok.startsWith('http') ? `mailto:${tok}` : tok;
      if (tok.startsWith('http')) a.rel = 'noopener';
      parent.append(a);
    }
    last = m.index + tok.length;
  }
  if (last < text.length) parent.append(text.slice(last));
}

export function renderRichText(container, text, headingLevel = 3) {
  container.replaceChildren();
  const blocks = String(text || '').replace(/\r\n?/g, '\n').split(/\n\s*\n/);
  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim());
    if (!lines.length) continue;
    let para = [];
    let list = null;
    const flushPara = () => {
      if (!para.length) return;
      const p = document.createElement('p');
      para.forEach((l, i) => {
        if (i) p.append(document.createElement('br'));
        appendInline(p, l);
      });
      container.append(p);
      para = [];
    };
    for (const line of lines) {
      const t = line.trim();
      if (t.startsWith('## ')) {
        flushPara();
        list = null;
        const h = document.createElement(`h${headingLevel}`);
        appendInline(h, t.slice(3));
        container.append(h);
      } else if (t.startsWith('- ')) {
        flushPara();
        if (!list) {
          list = document.createElement('ul');
          container.append(list);
        }
        const li = document.createElement('li');
        appendInline(li, t.slice(2));
        list.append(li);
      } else {
        list = null;
        para.push(t);
      }
    }
    flushPara();
  }
}

// ---- Toast message ----
let toastTimer;
export function showToast(message, link) {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.className = 'toast';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    document.body.append(el);
  }
  el.replaceChildren(document.createElement('span'));
  el.firstChild.textContent = message;
  if (link) {
    const a = document.createElement('a');
    a.href = link.href;
    a.textContent = link.text;
    el.append(a);
  }
  el.dataset.show = 'true';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.dataset.show = 'false'), 4000);
}

document.addEventListener('DOMContentLoaded', updateCartCount);
updateCartCount();

// ---- Meet Sam, reviews and testimonials (shared by several pages) ----
const FACT_ICONS = ['🐾', '🥨', '🧂', '💛'];

function txt(tag, text, cls) {
  const n = document.createElement(tag);
  n.textContent = text;
  // Owner-editable text that still has "[Placeholder…" gets a dashed outline so it's obvious.
  if (/^\s*\[placeholder/i.test(text)) n.classList.add('placeholder-text');
  if (cls) n.classList.add(...cls.split(' '));
  return n;
}

/** Fills the fun-fact rows. */
export function renderFacts(dl, facts) {
  dl.replaceChildren(...facts.map((f, i) => {
    const row = document.createElement('div');
    row.className = 'meet-fact';
    const icon = document.createElement('span');
    icon.className = 'icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = FACT_ICONS[i % FACT_ICONS.length];
    row.append(icon, txt('dt', f.label), txt('dd', f.value));
    return row;
  }));
  dl.hidden = facts.length === 0;
}

/** Fills the existing home-page hero elements. */
export function fillMeetHero(meet) {
  document.getElementById('meet-photo').src = meet.photoUrl;
  for (const [id, value] of [['meet-title', meet.title], ['meet-tagline', meet.tagline], ['meet-bio', meet.bio]]) {
    const el = document.getElementById(id);
    el.textContent = value;
    el.classList.toggle('placeholder-text', /^\s*\[placeholder/i.test(value));
    el.hidden = !value;
  }
  renderFacts(document.getElementById('meet-facts'), meet.facts);
}

/** Compact card (About page). */
export function meetCompact(meet) {
  const card = document.createElement('div');
  card.className = 'meet-compact';
  const img = document.createElement('img');
  img.src = meet.photoUrl;
  img.alt = 'Sam, the baker';
  img.width = 300;
  img.height = 375;
  img.loading = 'lazy';
  const head = document.createElement('div');
  head.className = 'meet-head';
  head.append(txt('h2', meet.title), meet.tagline ? txt('p', meet.tagline, 'meet-tagline') : '');
  const rest = document.createElement('div');
  rest.className = 'meet-rest';
  const facts = document.createElement('dl');
  facts.className = 'meet-facts';
  renderFacts(facts, meet.facts);
  rest.append(txt('p', meet.bio), facts);
  card.append(img, head, rest);
  return card;
}

export function starsEl(rating) {
  const s = document.createElement('span');
  s.className = 'stars';
  s.setAttribute('role', 'img');
  s.setAttribute('aria-label', `${rating} out of 5 stars`);
  for (let i = 1; i <= 5; i++) {
    const star = document.createElement('span');
    star.textContent = '★';
    star.setAttribute('aria-hidden', 'true');
    if (i > rating) star.className = 'off';
    s.append(star);
  }
  return s;
}

export function quoteCard({ quote, name, rating }) {
  const fig = document.createElement('figure');
  fig.className = 'quote-card';
  if (rating) fig.append(starsEl(rating));
  const bq = document.createElement('blockquote');
  bq.textContent = quote;
  const cap = document.createElement('figcaption');
  cap.textContent = `— ${name}`;
  fig.append(bq, cap);
  return fig;
}

export function emptyReviews() {
  const d = document.createElement('div');
  d.className = 'empty-card';
  const strong = document.createElement('strong');
  strong.textContent = 'Be one of our first reviewers!';
  const p = document.createElement('p');
  p.textContent = 'Order this week, and once your box arrives you’ll get a link to tell everyone what you thought.';
  d.append(strong, p);
  return d;
}
