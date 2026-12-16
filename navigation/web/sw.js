// Offline shell. Serves only the application's own fixed files. Routes,
// traffic and postcode packs are never cached here, and a saved journey
// lives in a separate cache that only the page reads.
const shell = 'navigation-shell-v8'
const files = [
  './',
  './index.html',
  './app.css',
  './app.js',
  './core.js',
  './host.js',
  './map.js',
  './glyphs.js',
  './picker.js',
  './stops.js',
  './street.js',
  './style.js',
  './service.js',
  './core.wasm',
  './manifest.webmanifest',
  './icon.svg',
  './shared/cities.json.gz',
  './shared/landmarks.json.gz',
  './shared/centres.bin.gz',
  './shared/land.json',
  './map/maplibre.js',
  './map/maplibre-LICENSE.txt',
  './map/glyphs/0-255.pbf',
  './map/glyphs/1024-1279.pbf',
  './map/glyphs/1280-1535.pbf',
  './map/glyphs/1536-1791.pbf',
  './map/glyphs/1792-2047.pbf',
  './map/glyphs/256-511.pbf',
  './map/glyphs/512-767.pbf',
  './map/glyphs/768-1023.pbf',
  './map/glyphs/8192-8447.pbf',
  './map/glyphs/8448-8703.pbf',
  './map/glyphs/Noto-OFL.txt',
]
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(shell).then((cache) => cache.addAll(files)).then(() => self.skipWaiting()))
})
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('navigation-shell-') && k !== shell).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  const scope = new URL(self.registration.scope)
  if (event.request.method !== 'GET' || url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return
  const path = './' + url.pathname.slice(scope.pathname.length)
  if (!files.includes(path === './' ? './' : path)) return
  // Network first keeps the shell current; the cache answers when offline.
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone()
          caches.open(shell).then((cache) => cache.put(event.request, copy))
        }
        return res
      })
      .catch(() => caches.match(event.request, { cacheName: shell }).then((hit) => hit ?? Response.error())),
  )
})
