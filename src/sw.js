/* Keeps the app itself available offline. Notes never pass through here: API calls go straight to the network. */
const VERSION = '__VERSION__';
const SHELL = `flint-shell-${VERSION}`;
const EXTRAS = 'flint-extras';
const FILES = '__FILES__';

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL).then((cache) => cache.addAll(FILES.map((url) => new Request(url, { cache: 'reload' })))));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) if (name.startsWith('flint-shell-') && name !== SHELL) await caches.delete(name);
    const extras = await caches.open(EXTRAS);
    const kept = await extras.keys();
    for (const old of kept.slice(0, Math.max(0, kept.length - 150))) await extras.delete(old);
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data === 'activate') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  if (request.mode === 'navigate') {
    // The cached page matches the cached scripts; a new version arrives through the update prompt.
    event.respondWith(caches.match('/', { cacheName: SHELL }).then((hit) => hit ?? fetch(request)));
    return;
  }
  event.respondWith((async () => {
    const hit = await caches.match(request, { ignoreVary: true });
    if (hit) return hit;
    const response = await fetch(request);
    if (!url.pathname.startsWith('/assets/')) return response;
    // A file from an older version is answered with the app's page. Never keep or run that in its place.
    if ((response.headers.get('content-type') ?? '').includes('text/html')) return new Response(null, { status: 404 });
    if (response.ok) {
      const copy = response.clone();
      event.waitUntil(caches.open(EXTRAS).then((cache) => cache.put(request, copy)));
    }
    return response;
  })());
});
