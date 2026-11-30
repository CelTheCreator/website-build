import { fetchJSON, fillContact, meetCompact, renderRichText } from './common.js';

try {
  const data = await fetchJSON('/api/content');
  fillContact(data.store);
  // The About text is the top of the page, so its "## " lines become main headings.
  const about = document.getElementById('about');
  renderRichText(about, data.about, 2);
  if (data.meet?.enabled) about.prepend(meetCompact(data.meet));
  for (const el of document.querySelectorAll('[data-content]')) renderRichText(el, data[el.dataset.content], 3);
  // Jump to #faq / #refunds etc. now that the content has loaded.
  if (location.hash) document.querySelector(location.hash)?.scrollIntoView();
} catch {
  document.getElementById('about').textContent = "Sorry, this page didn't load. Please refresh.";
}
