// Printable shipping list and packing slips for a week of orders.
const root = document.getElementById('root');
const params = new URLSearchParams(location.search);
const money = (c) => (c / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });

function el(tag, attrs = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else n.setAttribute(k, v);
  }
  n.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return n;
}

let data;
async function load() {
  const res = await fetch(`/admin/api/orders${params.get('week') ? `?week=${encodeURIComponent(params.get('week'))}` : ''}`);
  if (res.status === 401) {
    root.replaceChildren(el('p', {}, 'Please ', el('a', { href: '/admin/', text: 'log in' }), ' first, then come back to this page.'));
    return;
  }
  data = await res.json();
  render();
}

function addressLines(o) {
  const a = o.address;
  if (!a) return ['LOCAL PICKUP', o.customer.name || ''];
  return [a.name || o.customer.name || '', a.line1 || '', a.line2 || '', `${a.city || ''}, ${a.state || ''} ${a.postal || ''}`].filter(Boolean);
}

function render() {
  const hideShipped = document.getElementById('hide-shipped').checked;
  const orders = data.orders.filter((o) => o.status !== 'refunded' && !(hideShipped && o.status === 'shipped'));
  if (!orders.length) {
    root.replaceChildren(el('div', { class: 'sheet' }, el('h1', { text: 'No orders to print' }), el('p', { text: 'There are no orders for this week yet.' })));
    return;
  }
  const totals = new Map();
  for (const o of orders) for (const i of o.items) totals.set(i.name, (totals.get(i.name) ?? 0) + i.qty);

  const list = el('section', { class: 'sheet' },
    el('h1', { text: `Shipping list · Week ${data.week}` }),
    el('p', { class: 'sub', text: `${orders.length} order${orders.length === 1 ? '' : 's'} · printed ${new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}` }),
    el('h2', { text: 'Bake' }),
    el('table', { class: 'bake' }, el('tbody', {}, ...[...totals].map(([name, qty]) => el('tr', {}, el('td', { text: String(qty) }), el('td', { text: name }))))),
    el('h2', { text: 'Orders' }),
    el('table', {},
      el('thead', {}, el('tr', {}, ...['#', 'Ship to', 'Items', 'Method'].map((h) => el('th', { text: h })))),
      el('tbody', {}, ...orders.map((o) => el('tr', {},
        el('td', { text: o.number }),
        el('td', {}, ...addressLines(o).flatMap((l, i) => (i ? [el('br'), l] : [l]))),
        el('td', {}, ...o.items.flatMap((i, n) => (n ? [el('br'), `${i.qty} × ${i.name}`] : [`${i.qty} × ${i.name}`]))),
        el('td', { text: o.shipping.label }))))));

  const slips = orders.map((o) => el('section', { class: 'sheet' },
    el('div', { class: 'slip-head' },
      el('div', {}, el('h1', { text: data.store.name }), el('div', { text: data.store.contactEmail })),
      el('div', {}, el('img', { src: '/favicon.svg', alt: '' }))),
    el('h2', { text: `Packing slip · Order #${o.number}` }),
    el('div', { class: 'ship-to' }, el('span', { class: 'label', text: o.address ? 'Ship to' : 'Pickup for' }), ...addressLines(o).flatMap((l, i) => (i ? [el('br'), l] : [l]))),
    el('table', { class: 'items' },
      el('thead', {}, el('tr', {}, el('th', { text: '✓' }), el('th', { text: 'Qty' }), el('th', { text: 'Item' }))),
      el('tbody', {}, ...o.items.map((i) => el('tr', {}, el('td', { class: 'check', text: '☐' }), el('td', { class: 'qty', text: String(i.qty) }), el('td', { text: i.name }))))),
    el('p', { text: `${o.shipping.label} · Total paid ${money(o.totalCents)}` }),
    o.note ? el('div', { class: 'note', text: `Note: ${o.note}` }) : null,
    el('div', { class: 'thanks' },
      el('strong', { text: `Thank you${o.customer.name ? `, ${o.customer.name.split(/\s+/)[0]}` : ''}!` }),
      el('p', { text: 'Your order was baked fresh this week, just for you. Enjoy within 2–3 days, or freeze for later and warm at 300°F for a few minutes.' }),
      el('p', { text: `Questions? Email ${data.store.contactEmail}` }))));

  root.replaceChildren(list, ...slips);
}

document.getElementById('print-btn').addEventListener('click', () => window.print());
document.getElementById('hide-shipped').addEventListener('change', render);
load();
