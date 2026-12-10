'use strict';

// Offline cache. Static files: served from the cache and refreshed in the background. The bar page, the guest menu and
// their data: network first, the last copy when the network is gone (a party in a garden with weak Wi-Fi). Writes are never cached.
const V = '__V__';
const STATIC = `ph-static-${V}`;
const DATA = `ph-data-${V}`;
const DATA_PATHS = new Set(['/api/bar', '/api/menu', '/api/scenes', '/bar', '/menu', '/recipes']);

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== STATIC && k !== DATA) await caches.delete(k);
  await self.clients.claim();
})()));

async function staleWhileRevalidate(req) {
  const cache = await caches.open(STATIC);
  const hit = await cache.match(req);
  const net = fetch(req).then((r) => { if (r.ok) cache.put(req, r.clone()); return r; }).catch(() => null);
  return hit || (await net) || Response.error();
}
async function networkFirst(req) {
  const cache = await caches.open(DATA);
  try {
    const r = await fetch(req);
    if (r.ok && !r.redirected) cache.put(req, r.clone());
    return r;
  } catch {
    return (await cache.match(req)) || Response.error();
  }
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (/^\/(assets|i18n|brand|fonts|img)\//.test(url.pathname)) e.respondWith(staleWhileRevalidate(req));
  else if (DATA_PATHS.has(url.pathname)) e.respondWith(networkFirst(req));
});
