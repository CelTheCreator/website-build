import { MAX_PER_ITEM, emptyReviews, fetchJSON, fillContact, fillMeetHero, formatMoney, getCart, quoteCard, setCartQty, showToast } from './common.js';

const grid = document.getElementById('product-grid');
const statusEl = document.getElementById('status');

function renderStatus(status) {
  statusEl.hidden = false;
  statusEl.dataset.state = status.state;
  statusEl.querySelector('strong').textContent = status.headline;
  statusEl.querySelector('p').textContent = status.message;
  const banner = document.getElementById('banner-text');
  banner.textContent = status.banner;
  banner.hidden = status.state !== 'open'; // "Order by…" only makes sense while open
  document.getElementById('step-cutoff').textContent = status.cutoffLabel.replace(/^(\w{3})\w*/, '$1');
  document.getElementById('step-bake').textContent = status.bakeDateLabel.split(',')[0];
  document.getElementById('step-ship').textContent = status.shipDateLabel.split(',')[0];
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else node.setAttribute(k, v);
  }
  node.append(...children);
  return node;
}

function productCard(p, canOrder, index) {
  const inCart = getCart()[p.id] || 0;
  const maxAdd = Math.max(0, Math.min(p.remaining, MAX_PER_ITEM) - inCart);
  const available = canOrder && !p.soldOut;
  const titleId = `p-${p.id}-name`;

  const photo = el('div', { class: 'card-photo' },
    el('img', {
      src: p.photoUrl, alt: p.name, width: '800', height: '600',
      loading: index < 2 ? 'eager' : 'lazy', decoding: 'async',
    }));
  if (p.soldOut) photo.append(el('span', { class: 'badge out', text: 'Sold out this week' }));
  else if (p.lowStock) photo.append(el('span', { class: 'badge low', text: `Only ${p.remaining} left!` }));

  const card = el('article', { class: 'card', 'aria-labelledby': titleId, 'data-soldout': String(p.soldOut) }, photo);
  const body = el('div', { class: 'card-body' },
    el('h3', { id: titleId, text: p.name }),
    el('p', { class: 'desc', text: p.description }),
    el('div', { class: 'price', text: formatMoney(p.priceCents) }));
  card.append(body);

  const buy = el('div', { class: 'card-buy' });
  if (p.soldOut) {
    buy.append(el('button', { class: 'btn block', type: 'button', disabled: '', text: 'Sold out this week' }));
  } else if (!canOrder) {
    buy.append(el('button', { class: 'btn block', type: 'button', disabled: '', text: 'Ordering closed' }));
  } else {
    const input = el('input', {
      type: 'number', inputmode: 'numeric', min: '1', max: String(Math.max(1, maxAdd)), value: '1',
      'aria-label': `Quantity of ${p.name}`,
    });
    const minus = el('button', { type: 'button', 'aria-label': `One fewer ${p.name}`, text: '−' });
    const plus = el('button', { type: 'button', 'aria-label': `One more ${p.name}`, text: '+' });
    const add = el('button', { class: 'btn', type: 'button', text: 'Add to cart' });

    const clamp = () => {
      const max = Math.max(1, maxAdd);
      let v = Math.floor(Number(input.value)) || 1;
      v = Math.min(Math.max(v, 1), max);
      input.value = String(v);
      minus.disabled = v <= 1;
      plus.disabled = v >= max;
      return v;
    };
    minus.addEventListener('click', () => { input.value = String(Number(input.value) - 1); clamp(); });
    plus.addEventListener('click', () => { input.value = String(Number(input.value) + 1); clamp(); });
    input.addEventListener('change', clamp);
    add.addEventListener('click', () => {
      const qty = clamp();
      const current = getCart()[p.id] || 0;
      const limit = Math.min(p.remaining, MAX_PER_ITEM);
      const next = Math.min(current + qty, limit);
      setCartQty(p.id, next);
      const added = next - current;
      if (added <= 0) {
        showToast(`You already have all ${limit} available in your cart.`, { href: '/cart', text: 'View cart' });
      } else {
        showToast(`Added ${added} × ${p.name}`, { href: '/cart', text: 'View cart' });
      }
      render(lastData); // refresh limits
    });
    if (maxAdd === 0) {
      buy.append(el('a', { class: 'btn secondary block', href: '/cart', text: `All ${p.remaining} are in your cart` }));
    } else {
      buy.append(el('div', { class: 'stepper' }, minus, input, plus), add);
      clamp();
    }
  }
  body.append(buy);
  if (available && !p.lowStock && p.remaining > 0) {
    // Screen readers get availability even without the visual badge.
    body.append(el('span', { class: 'visually-hidden', text: 'In stock' }));
  }
  return card;
}

let lastData;
function render(data) {
  lastData = data;
  renderStatus(data.status);
  fillContact(data.store);
  if (!data.products.length) {
    grid.replaceChildren(el('p', { class: 'empty', text: 'No baked goods listed yet. Check back soon!' }));
    return;
  }
  grid.replaceChildren(...data.products.map((p, i) => productCard(p, data.status.canOrder, i)));
}

async function load() {
  try {
    render(await fetchJSON('/api/store'));
  } catch {
    grid.replaceChildren(
      el('p', { class: 'empty', text: "Sorry, we couldn't load the menu. Please refresh the page." }));
  }
}

load();
loadHomeExtras();

/** Meet Sam hero + "Kind words" (testimonials and approved reviews). */
async function loadHomeExtras() {
  const kind = document.getElementById('kind-root');
  try {
    const { meet, testimonials, reviews } = await fetchJSON('/api/home');
    if (meet.enabled) {
      fillMeetHero(meet);
    } else {
      // No Meet card: the schedule heading becomes the page's main heading.
      document.getElementById('meet').remove();
      const h2 = document.getElementById('hero-title');
      const h1 = document.createElement('h1');
      h1.id = 'hero-title';
      h1.className = 'hero-title';
      h1.textContent = h2.textContent;
      h2.replaceWith(h1);
    }
    const cards = [
      ...reviews.reviews.map((r) => quoteCard({ quote: r.body, name: r.name, rating: r.rating })),
      ...testimonials.map((t) => quoteCard({ quote: t.quote, name: t.town ? `${t.name}, ${t.town}` : t.name })),
    ].slice(0, 3);
    if (!cards.length) {
      kind.replaceChildren(emptyReviews());
      return;
    }
    const grid = el('div', { class: 'quote-grid' }, ...cards);
    const parts = [];
    if (reviews.count) parts.push(el('p', { class: 'rating-summary' }, el('span', { class: 'big', text: reviews.average.toFixed(1) }), el('span', { text: `out of 5 · ${reviews.count} review${reviews.count === 1 ? '' : 's'}` })));
    kind.replaceChildren(...parts, grid, el('a', { class: 'see-all', href: '/reviews', text: 'Read all reviews →' }));
  } catch {
    kind.replaceChildren(emptyReviews());
  }
}

// Refresh stock when the shopper comes back to the tab.
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') load(); });
