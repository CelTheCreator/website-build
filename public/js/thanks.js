import { clearCart, fetchJSON, formatMoney } from './common.js';

const root = document.getElementById('thanks-root');
const sessionId = new URLSearchParams(location.search).get('session_id');

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else node.setAttribute(k, v);
  }
  node.append(...children.filter(Boolean));
  return node;
}

function renderPaid(o) {
  clearCart();
  localStorage.removeItem('goldentwist-pending-session');
  const pickup = o.shipping.kind === 'pickup';
  const rows = o.items.map((i) =>
    el('tr', {}, el('td', { text: `${i.qty} × ${i.name}` }), el('td', { class: 'num', text: formatMoney(i.unitPriceCents * i.qty) })));
  const total = (label, cents, strong) =>
    el('tr', {}, el(strong ? 'th' : 'td', { text: label }), el(strong ? 'th' : 'td', { class: 'num', text: formatMoney(cents) }));

  document.title = `Thank you! Order #${o.orderNumber} · Golden Twist Bakery`;
  root.replaceChildren(
    el('div', { class: 'thanks-hero' },
      el('div', { class: 'big-check', 'aria-hidden': 'true', text: '✓' }),
      el('h1', { text: o.firstName ? `Thank you, ${o.firstName}!` : 'Thank you!' }),
      el('p', { text: `Your order #${o.orderNumber} is confirmed.` })),
    el('section', { class: 'section-card', 'aria-labelledby': 'when-h' },
      el('h2', { id: 'when-h', text: 'What happens next' }),
      el('ol', { class: 'timeline' },
        el('li', {}, el('span', { class: 'when', text: o.bakeDate.split(',')[0] }), el('span', { text: `We bake your order fresh (${o.bakeDate}).` })),
        el('li', {}, el('span', { class: 'when', text: o.shipDate.split(',')[0] }), el('span', {
          text: pickup
            ? `Ready for pickup (${o.shipDate}). We’ll email you the address and time.`
            : `We ship it with USPS Priority Mail${o.shipTo ? ` to ${o.shipTo}` : ''} (${o.shipDate}). You’ll get tracking by email.`,
        }))),
      o.email ? el('p', { text: `A receipt is on its way to ${o.email}.` }) : null),
    el('section', { class: 'section-card', 'aria-labelledby': 'items-h' },
      el('h2', { id: 'items-h', text: 'Your order' }),
      el('table', { class: 'order-items' },
        el('tbody', {}, ...rows,
          total('Subtotal', o.subtotalCents),
          total(o.shipping.label, o.shipping.priceCents),
          o.taxCents ? total('Sales tax', o.taxCents) : null,
          total('Total paid', o.totalCents, true)))),
    o.reviewUrl
      ? el('section', { class: 'section-card thanks-review', 'aria-labelledby': 'review-h' },
          el('h2', { id: 'review-h', text: o.canReview ? 'How was it?' : 'After you’ve tried them…' }),
          el('p', { text: o.canReview
            ? 'We’d love to hear what you thought!'
            : 'Save this link. Once your order arrives, we’d love a quick review. (It works after we ship.)' }),
          el('p', {}, el('a', { class: 'btn', href: o.reviewUrl, text: 'Leave a review ★' })))
      : null,
    el('p', { class: 'center' }, 'Questions? Email ', el('a', { href: `mailto:${o.contactEmail}`, text: o.contactEmail }), '.'),
    el('p', { class: 'center' }, el('a', { class: 'btn secondary', href: '/', text: 'Back to the shop' })),
  );
}

function renderMessage(title, text, link = { href: '/cart', label: 'Back to your cart' }) {
  root.replaceChildren(
    el('div', { class: 'thanks-hero' }, el('h1', { text: title }), el('p', { text })),
    el('p', { class: 'center' }, el('a', { class: 'btn', href: link.href, text: link.label })));
}

async function load(attempt = 0) {
  if (!sessionId) return renderMessage('Order not found', 'This link is missing its order details.', { href: '/', label: 'Go to the shop' });
  try {
    const o = await fetchJSON(`/api/order?session_id=${encodeURIComponent(sessionId)}`);
    if (['paid', 'baked', 'shipped'].includes(o.status)) return renderPaid(o);
    if (o.status === 'pending' && attempt < 15) {
      root.replaceChildren(el('p', { class: 'loading', text: 'Confirming your payment… this only takes a moment.' }));
      return setTimeout(() => load(attempt + 1), 2000);
    }
    if (o.status === 'refunded') return renderMessage('Order refunded', `Order #${o.orderNumber} was refunded. Questions? Email ${o.contactEmail}.`, { href: '/', label: 'Go to the shop' });
    if (o.status === 'pending') return renderMessage('Still confirming…', `We haven’t received confirmation of your payment yet. Please refresh in a minute, or email ${o.contactEmail}.`, { href: location.href, label: 'Refresh' });
    return renderMessage('This checkout expired', 'You weren’t charged. Your cart is still saved if you’d like to try again.');
  } catch (e) {
    if (e.status === 404) return renderMessage('Order not found', 'We couldn’t find this order. If you were charged, please email us.', { href: '/', label: 'Go to the shop' });
    if (attempt < 3) return setTimeout(() => load(attempt + 1), 2000);
    renderMessage('Something went wrong', 'We couldn’t load your order. Please refresh the page.', { href: location.href, label: 'Refresh' });
  }
}

load();
