import { emptyReviews, fetchJSON, fillContact, quoteCard } from './common.js';

const root = document.getElementById('reviews-root');
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) k === 'text' ? (n.textContent = v) : n.setAttribute(k, v);
  n.append(...kids);
  return n;
};

try {
  const [{ reviews, testimonials }, store] = await Promise.all([fetchJSON('/api/reviews'), fetchJSON('/api/content').catch(() => null)]);
  if (store) fillContact(store.store);
  const parts = [];
  if (reviews.count) {
    parts.push(
      el('p', { class: 'rating-summary' }, el('span', { class: 'big', text: reviews.average.toFixed(1) }), el('span', { text: `out of 5 · ${reviews.count} review${reviews.count === 1 ? '' : 's'} from customers` })),
      el('div', { class: 'quote-grid' }, ...reviews.reviews.map((r) => quoteCard({ quote: r.body, name: r.name, rating: r.rating }))),
    );
  }
  if (testimonials.length) {
    parts.push(
      el('h2', { text: 'Kind words' }),
      el('div', { class: 'quote-grid' }, ...testimonials.map((t) => quoteCard({ quote: t.quote, name: t.town ? `${t.name}, ${t.town}` : t.name }))),
    );
  }
  root.replaceChildren(...(parts.length ? parts : [emptyReviews()]));
} catch {
  root.replaceChildren(emptyReviews());
}
