// The only cache managed here is this project's explicit offline installation.
const prefix='rendezvous-shell:'
const name=prefix+'25dafc2467467fb279'
const files=[
  "approach.js",
  "choices.js",
  "controls.js",
  "data.html",
  "direct.css",
  "direct.js",
  "directory-worker.js",
  "directory.js",
  "entrances.js",
  "fonts/fraunces-italic-latin.woff2",
  "fonts/fraunces-latin.woff2",
  "fonts/inter-latin.woff2",
  "guidance.js",
  "index.html",
  "international.js",
  "journey.css",
  "journey.js",
  "leaflet/images/layers-2x.png",
  "leaflet/images/layers.png",
  "leaflet/images/marker-icon-2x.png",
  "leaflet/images/marker-icon.png",
  "leaflet/images/marker-shadow.png",
  "leaflet/leaflet.css",
  "leaflet/leaflet.js",
  "lib/engines/cached.js",
  "lib/engines/graphhopper.js",
  "lib/engines/offline.js",
  "lib/engines/openrouteservice.js",
  "lib/engines/osrm.js",
  "lib/engines/valhalla.js",
  "lib/geo.js",
  "lib/geohash/base32.js",
  "lib/geohash/core.js",
  "lib/geohash/coverage.js",
  "lib/geohash/geodesy.js",
  "lib/geohash/geometry.js",
  "lib/geohash/nostr.js",
  "lib/geohash/planar.js",
  "lib/geohash/radius.js",
  "lib/geohash/regions.js",
  "lib/geohash/sets.js",
  "lib/geohash/subdivision.js",
  "lib/guidance.js",
  "lib/hull.js",
  "lib/index.js",
  "lib/planner.js",
  "lib/qr/encode.js",
  "lib/qr/errors.js",
  "lib/qr/svg.js",
  "lib/qr/tables.js",
  "lib/rendezvous.js",
  "lib/speeds.js",
  "lib/types.js",
  "lib/validate.js",
  "lib/venues.js",
  "lookup.js",
  "map/archive.js",
  "map/cities.json.gz",
  "map/glyphs/0-255.pbf",
  "map/glyphs/1024-1279.pbf",
  "map/glyphs/1280-1535.pbf",
  "map/glyphs/1536-1791.pbf",
  "map/glyphs/1792-2047.pbf",
  "map/glyphs/256-511.pbf",
  "map/glyphs/512-767.pbf",
  "map/glyphs/768-1023.pbf",
  "map/glyphs/8192-8447.pbf",
  "map/glyphs/8448-8703.pbf",
  "map/index.js",
  "map/land.json",
  "map/maplibre.js",
  "map/names.js",
  "map/overview.json.gz",
  "map/tiles.wasm",
  "map/vector.js",
  "map/venues.json.gz",
  "maps.js",
  "mark.svg",
  "meet.css",
  "overview.js",
  "places.js",
  "planner.js",
  "qr.js",
  "recovery.js",
  "room.js",
  "saved.js",
  "scenarios/bristol.json",
  "scenarios/east-midlands.json",
  "scenarios/edinburgh.json",
  "scenarios/lake-district.json",
  "scenarios/london.json",
  "scenarios/manchester.json",
  "scenarios/severn-estuary.json",
  "scenarios/thames-estuary.json",
  "services.js",
  "session.js",
  "shortlist.js",
  "style.css",
  "together.js",
  "trips.js",
  "voice.js"
]
const scope=self.registration.scope
const paths=new Set(files.map(file=>new URL(file,scope).href))
self.addEventListener('install',e=>e.waitUntil((async()=>{
 const cache=await caches.open(name)
 await cache.addAll([...paths].map(url=>new Request(url,{cache:'reload'})))
 await self.skipWaiting()
})()))
self.addEventListener('activate',e=>e.waitUntil((async()=>{
 for(const key of await caches.keys())if(key.startsWith(prefix)&&key!==name)await caches.delete(key)
 await self.clients.claim()
})()))
self.addEventListener('fetch',event=>{
 if(event.request.method!=='GET')return
 const url=new URL(event.request.url)
 url.hash=''
 const key=url.href===scope?scope+'index.html':url.href
 if(paths.has(key))event.respondWith(caches.match(key,{cacheName:name}).then(hit=>hit||fetch(event.request)))
})
