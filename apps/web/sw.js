/* Lets the editor open without a connection. The build fills in FILES and VERSION. */
const FILES = __FILES__
const CACHE = 'app-__VERSION__'

self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES))))
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  // Only our own old versions: speech models have a cache of their own.
  for (const name of await caches.keys()) if (name.startsWith('app-') && name !== CACHE) await caches.delete(name)
  await self.clients.claim()
})()))
// Only when the user asks: swapping files under an open project could break it.
self.addEventListener('message', (e) => { if (e.data === 'update') self.skipWaiting() })
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url)
  if (e.request.method !== 'GET' || url.origin !== location.origin) return
  e.respondWith((async () => {
    const cache = await caches.open(CACHE)
    const hit = await cache.match(e.request.mode === 'navigate' ? '/' : e.request, { ignoreSearch: true })
    if (hit) return hit
    const response = await fetch(e.request)
    // Big files that not everyone needs, like the speech runtime, are kept once used.
    if (response.ok && url.pathname.startsWith('/assets/')) await cache.put(e.request, response.clone())
    return response
  })())
})
