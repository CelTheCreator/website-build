import { fetchJSON } from './common.js';

const root = document.getElementById('review-root');
const token = new URLSearchParams(location.search).get('t') || '';
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v == null) continue;
    if (k === 'text') n.textContent = v;
    else n.setAttribute(k, v === true ? '' : v);
  }
  n.append(...kids.filter(Boolean));
  return n;
};
const message = (title, text, link = { href: '/', label: 'Back to the shop' }) =>
  root.replaceChildren(el('div', { class: 'thanks-hero' }, el('h1', { text: title }), el('p', { text })), el('p', { class: 'center' }, el('a', { class: 'btn', href: link.href, text: link.label })));

async function start() {
  let info;
  try {
    info = await fetchJSON(`/api/review?t=${encodeURIComponent(token)}`);
  } catch {
    return message('Review link not found', 'This link doesn’t look right. Please use the link from your email or thank-you page.');
  }
  if (info.alreadyReviewed) return message('Thank you!', 'You’ve already reviewed this order. We really appreciate it.');
  if (info.notYet) return message('Almost!', `Come back once order #${info.orderNumber} arrives and you’ve tried everything. We’d love to hear what you think!`);

  const starRow = el('div', { class: 'star-row' });
  const stars = el('fieldset', { class: 'star-input' }, el('legend', { text: 'How many stars?' }), starRow);
  for (let i = 5; i >= 1; i--) {
    // Reverse order + flex-direction: row-reverse lets CSS highlight "this star and the ones before it".
    starRow.append(
      el('input', { type: 'radio', name: 'rating', id: `star-${i}`, value: String(i), required: i === 5 }),
      el('label', { for: `star-${i}`, title: `${i} star${i > 1 ? 's' : ''}`, text: '★', 'aria-label': `${i} star${i > 1 ? 's' : ''}` }),
    );
  }
  const body = el('textarea', { id: 'r-body', maxlength: '1000', required: true });
  const name = el('input', { id: 'r-name', type: 'text', maxlength: '60', value: info.defaultName, autocomplete: 'name', required: true });
  const error = el('p', { class: 'form-error', role: 'alert' });
  const submit = el('button', { type: 'submit', class: 'btn block', text: 'Send my review' });
  const form = el('form', { class: 'section-card', novalidate: true },
    el('h1', { text: info.firstName ? `How was it, ${info.firstName}?` : 'How was your order?' }),
    el('p', { class: 'muted', text: `Order #${info.orderNumber}: ${info.items.map((i) => `${i.qty} × ${i.name}`).join(', ')}` }),
    stars,
    el('div', { class: 'form-field' }, el('label', { for: 'r-body', text: 'Your review' }), body),
    el('div', { class: 'form-field' }, el('label', { for: 'r-name', text: 'Name to show' }), name, el('p', { class: 'form-hint', text: 'Shown with your review. Change it if you like.' })),
    error, submit,
    el('p', { class: 'form-hint', text: 'Reviews appear on the site after the bakery reads them.' }));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.textContent = '';
    const rating = Number(form.querySelector('input[name=rating]:checked')?.value || 0);
    if (!rating) return (error.textContent = 'Please pick 1 to 5 stars.');
    if (body.value.trim().length < 3) return (error.textContent = 'Please write a few words.');
    submit.disabled = true;
    submit.textContent = 'Sending…';
    try {
      await fetchJSON('/api/review', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ t: token, rating, body: body.value, displayName: name.value }) });
      message('Thank you so much!', 'Your review was sent. It will show on the site once the bakery has read it.', { href: '/reviews', label: 'See reviews' });
    } catch (err) {
      error.textContent = err.message;
      submit.disabled = false;
      submit.textContent = 'Send my review';
    }
  });
  root.replaceChildren(form);
}
start();
