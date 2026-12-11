// Offline support. The build writes precache.json (every emitted file); we
// cache those on install, serve assets cache-first (they're content-hashed)
// and the page network-first, so updates arrive when online.
const VERSION = 'v3';
const CACHE = `chitro-${VERSION}`;

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    let files = [];
    try { files = await (await fetch('./precache.json', { cache: 'no-store' })).json(); } catch { /* dev or offline */ }
    await cache.addAll(['./', ...files.map((f) => './' + f)]);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('graphite-') && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      try {
        const res = await fetch(req);
        (await caches.open(CACHE)).put('./', res.clone());
        return res;
      } catch {
        return (await caches.match('./', { ignoreVary: true })) ?? Response.error();
      }
    })());
    return;
  }
  e.respondWith((async () => {
    const hit = await caches.match(req, { ignoreVary: true });
    if (hit) return hit;
    const res = await fetch(req);
    if (res.ok && new URL(req.url).pathname.includes('/assets/')) (await caches.open(CACHE)).put(req, res.clone());
    return res;
  })());
});
