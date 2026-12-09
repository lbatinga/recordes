// Recordes de Corrida — service worker.
// Keeps the app shell available offline. The page itself is always fetched
// from the network first so updates show up on the next open; Strava data
// is never cached here (it goes through the backend with no-store).
const CACHE = 'rc-shell-v72';
const SHELL = ['./', './index.html', './treino.html', './manifest.json', './icon-192.png', './icon-512.png', './badge-96.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/_vercel/')) return; // analytics goes straight to the network
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok && !url.search) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req).then((r) => r || caches.match('./')))
  );
});

// Streak reminders sent by the backend (Web Push).
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) { d = { title: 'Recordes', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Recordes', {
    body: d.body || '',
    icon: './icon-192.png',
    badge: './badge-96.png',
    tag: d.tag || 'recordes',
    // open: a screen to land on ("conferencia" for the owner's new-account notice).
    data: { url: d.open ? './#' + d.open : './', reload: !!d.reload },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const dest = (e.notification.data && e.notification.data.url) || './';
  const target = new URL(dest, self.registration.scope).href;
  // Update notices reload an app left open in the background, so the tap lands on the new version.
  // A notice that opens a screen also takes an open app there.
  const reload = !!(e.notification.data && e.notification.data.reload) || dest.indexOf('#') >= 0;
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if (!c.url.startsWith(self.registration.scope) || !('focus' in c)) continue;
        if (!reload || !c.navigate) return c.focus();
        return c.navigate(target).then((w) => (w || c).focus()).catch(() => c.focus());
      }
      return self.clients.openWindow(target);
    })
  );
});
