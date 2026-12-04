// Banshee Watch service worker.
// 1. Web Share Target: Android "Share -> Banshee" POSTs the shared text to ./share. We keep it in this browser
//    (Cache Storage) and redirect to the Seance, which reads it back. The text never reaches any server.
// 2. App shell: network first, cache as fallback, so the installed app opens offline.
const SHELL = 'banshee-shell-v1';
const SHARE = 'banshee-share';
const SHARED_KEY = './__shared';

self.addEventListener('install', (e) => { self.skipWaiting(); });
self.addEventListener('activate', (e) => { e.waitUntil(self.clients.claim()); });

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method === 'POST' && url.origin === self.location.origin && url.pathname.endsWith('/share')) {
    event.respondWith((async () => {
      let shared = { title: '', text: '', url: '' };
      try {
        const form = await event.request.formData();
        shared = { title: String(form.get('title') || ''), text: String(form.get('text') || ''), url: String(form.get('url') || '') };
      } catch { /* keep empty */ }
      const cache = await caches.open(SHARE);
      await cache.put(new URL(SHARED_KEY, self.registration.scope).href, new Response(JSON.stringify({ ...shared, at: Date.now() }), { headers: { 'content-type': 'application/json' } }));
      return Response.redirect(new URL('./?scene=seance#shared', self.registration.scope).href, 303);
    })());
    return;
  }
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  event.respondWith((async () => {
    try {
      const res = await fetch(event.request);
      if (res.ok) { const c = await caches.open(SHELL); c.put(event.request, res.clone()); }
      return res;
    } catch {
      const hit = await caches.match(event.request, { ignoreSearch: true });
      return hit || Response.error();
    }
  })());
});
