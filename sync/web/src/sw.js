/**
 * Keeps the whole app in the browser, so that it starts without internet, and gives its pages the two headers that
 * threads need where the host does not.
 */

const VERSION = '@VERSION@';
const FILES = '@FILES@';
const APP = `seeker-sync-app-${VERSION}`;
/** The big files have a fingerprint in their path, so they are never fetched twice. */
const BIG = 'seeker-sync-big';
const BIG_NOW = '@BIG@';

/** Pages from before `update.js` never say when to take over, and would keep the version that they have. */
async function beforeUpdates() {
  for (const name of await caches.keys()) {
    if (!name.startsWith('seeker-sync-app-') || name === APP) continue;
    if (!(await (await caches.open(name)).match(new URL('update.js', registration.scope)))) return true;
  }
  return false;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(APP)
      .then((cache) => cache.addAll(FILES.map((name) => new Request(name, { cache: 'no-cache' }))))
      .then(async () => {
        if (await beforeUpdates()) await self.skipWaiting();
      }),
  );
});

// When to change from one version to the next is up to the page: see `update.js`.
self.addEventListener('message', ({ data }) => data === 'take over' && self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys())
        if (name.startsWith('seeker-sync-app-') && name !== APP) await caches.delete(name);
      const big = await caches.open(BIG);
      // What was fetched when the app was in another folder is the same, and need not be fetched again.
      for (const request of await big.keys()) {
        const folder = BIG_NOW.find((each) => request.url.includes(`/${each}`));
        const here =
          folder &&
          new URL(request.url.slice(request.url.indexOf(`/${folder}`) + 1), registration.scope).href;
        if (here && here !== request.url && !(await big.match(here)))
          await big.put(here, await big.match(request));
      }
      for (const request of await big.keys())
        if (!BIG_NOW.some((folder) => request.url.startsWith(new URL(folder, registration.scope).href)))
          await big.delete(request);
      await clients.claim();
    })(),
  );
});

function isolated(answer) {
  const headers = new Headers(answer.headers);
  headers.set('cross-origin-opener-policy', 'same-origin');
  headers.set('cross-origin-embedder-policy', 'require-corp');
  headers.set('cross-origin-resource-policy', 'same-origin');
  return new Response(answer.body, { status: answer.status, statusText: answer.statusText, headers });
}

async function answer(request) {
  const url = new URL(request.url);
  if (url.searchParams.has('newest')) return isolated(await fetch(request)); // the host's, whatever is kept
  if (url.pathname.endsWith('/version.txt')) return isolated(new Response(VERSION));
  const big = BIG_NOW.some((folder) => url.href.startsWith(new URL(folder, registration.scope).href));
  const cache = await caches.open(big ? BIG : APP);
  const found = await cache.match(request, { ignoreSearch: true });
  if (found) return isolated(found);
  const fetched = await fetch(request);
  if (big && fetched.status === 200) {
    // Without room for it, it is fetched again the next time.
    const copy = fetched.clone();
    await cache.put(request, copy).catch(() => undefined);
  }
  return isolated(fetched);
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method === 'GET' && request.url.startsWith(registration.scope))
    event.respondWith(answer(request));
});
