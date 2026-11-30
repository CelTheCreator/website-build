// Bakery Admin service worker. It caches nothing private: orders and settings
// always come fresh from the server. It only exists so the admin can be installed
// as an app, and shows a friendly message when there's no internet.
const OFFLINE = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>No internet</title></head>
<body style="font:18px/1.5 system-ui,sans-serif;background:#fbf5ec;color:#2f2118;text-align:center;padding:3rem 1.5rem">
<h1 style="color:#7a3e1d;font-family:Georgia,serif">No internet connection</h1>
<p>Bakery Admin needs the internet. Check your Wi-Fi or signal, then try again.</p>
<p><a href="/admin/" style="display:inline-block;background:#a94b22;color:#fff;padding:.8rem 1.6rem;border-radius:12px;text-decoration:none;font-weight:700">Try again</a></p>
</body></html>`;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate') return; // let the browser handle everything else normally
  event.respondWith(
    fetch(event.request).catch(() => new Response(OFFLINE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })),
  );
});

// ---- "New order" notifications (Web Push) ----
// iPhone requires every push to show a notification, so we always show one.
self.addEventListener('push', (event) => {
  let msg = { title: 'Golden Twist Bakery', body: 'You have a new order.', url: '/admin/#orders' };
  try {
    if (event.data) msg = { ...msg, ...event.data.json() };
  } catch {
    /* keep the default text */
  }
  event.waitUntil(
    self.registration.showNotification(msg.title, {
      body: msg.body,
      icon: '/img/icon-192.png',
      badge: '/img/icon-192.png',
      tag: msg.tag,
      data: { url: msg.url },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || '/admin/#orders', self.location.origin).href;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const w of windows) {
        if (new URL(w.url).pathname.startsWith('/admin')) {
          await w.focus();
          return w.navigate(target);
        }
      }
      return self.clients.openWindow(target);
    })(),
  );
});
