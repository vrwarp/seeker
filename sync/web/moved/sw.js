/**
 * Seeker Sync was here before it was in `sync/`. Browsers that know it here would show what they kept for good: this takes
 * the place of its service worker, sends them on, and is gone with the last page that is still open.
 */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(registration.unregister()));
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const home = registration.scope;
  const path = request.url.slice(home.length);
  if (request.method !== 'GET' || !request.url.startsWith(home) || path.startsWith('sync/')) return;
  const there = new URL(`sync/${path}`, home).href;
  if (request.mode === 'navigate') return event.respondWith(Response.redirect(there, 302));
  // A page that is open goes on with the files that it began with.
  event.respondWith(caches.match(request, { ignoreSearch: true }).then((kept) => kept ?? fetch(there)));
});
