// Twin feeds service worker: opens offline, shows feed reminders, snoozes from the notification.
const CACHE = 'twin-feeds-v2';
const SHELL = [
  '/',
  '/fonts/nunito-latin-wght-normal.woff2',
  '/icons/icon-192.png',
  '/icons/badge-72.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// The page: network first so updates show up, the saved copy when offline or slow.
async function page(req) {
  const cache = await caches.open(CACHE);
  const net = fetch(req).then(res => {
    if (res.ok) cache.put('/', res.clone());
    return res;
  });
  net.catch(() => {});
  const timeout = new Promise(r => setTimeout(r, 4000));
  try {
    const res = await Promise.race([net, timeout]);
    if (res) return res;
  } catch (e) { /* offline */ }
  return (await cache.match('/')) || net;
}

// Fonts, icons and scripts: the saved copy straight away, refreshed in the background.
async function asset(req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req);
  const net = fetch(req).then(res => {
    if (res.ok) cache.put(req, res.clone());
    return res;
  });
  if (hit) {
    net.catch(() => {});
    return hit;
  }
  return net;
}

self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/sw.js') return;
  if (req.mode === 'navigate') e.respondWith(page(req));
  else e.respondWith(asset(req));
});

self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { body: e.data ? e.data.text() : '' }; }
  const due = d.tag === 'feed-due';
  e.waitUntil(self.registration.showNotification(d.title || 'Twin feeds', {
    body: d.body || '',
    tag: d.tag || 'twin-feeds',
    renotify: true,
    requireInteraction: due,
    icon: '/icons/icon-192.png',
    badge: '/icons/badge-72.png',
    vibrate: [200, 100, 200],
    data: d,
    actions: due && d.key ? [{ action: 'snooze', title: 'Snooze 15 min' }] : [],
  }));
});

self.addEventListener('notificationclick', e => {
  const n = e.notification, d = n.data || {};
  n.close();
  if (e.action === 'snooze') {
    e.waitUntil(fetch('/api/snooze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: d.key, babies: d.babies || [] }),
    }).catch(() => {}));
    return;
  }
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) if ('focus' in c) return c.focus();
    return self.clients.openWindow(d.url || '/');
  }));
});
