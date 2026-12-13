import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { routeRequest, extractBox } from '../server/limits.mjs'
import { towns, postcode, fromPack } from '../docs/places.js'
const rows = JSON.parse(gunzipSync(readFileSync('docs/map/cities.json.gz')))
for (const q of ['Wirksworth', 'wirksworth, UK', 'Wirksworth UK', 'Wirksworth, England', 'wirksworth, gb']) {
  const v = towns(rows, q)[0]
  assert.match(v.name, /Wirksworth/)
  assert.ok(Math.abs(v.lat - 53.082) < 0.01)
}
assert.match(towns(rows, 'Cromford, UK')[0].name, /Cromford/)
assert.equal(postcode(' de4 4EU '), 'DE')
assert.equal(postcode('Harrogate'), null)
assert.equal(fromPack([['DE4 4EU', 'Wirksworth', 53.08, -1.57]], 'de44eu')[0].lon, -1.57)
const h = readFileSync('docs/index.html', 'utf8')
assert.doesNotMatch(h, /value="https:\/\/(?:photon\.komoot|valhalla1\.openstreetmap|tiles\.openfreemap)/)
const a = { lat: 53.08, lon: -1.57 },
  b = { lat: 53.12, lon: -1.57 },
  costing = 'pedestrian'
const route = { costing, locations: [a, b], callback: 'abc' }
const iso = { costing, locations: [a], contours: [{ time: 20 }] }
assert.equal(routeRequest('isochrone', iso).polygons, true)
// A remote ferry terminal can be the nearest edge for a town outside the graph.
// Keep the server limit on every point even if the caller requests a wider search.
const remote = { lat: 53.3498, lon: -6.2603, search_cutoff: 35000 }
const matrix = routeRequest('sources_to_targets', { costing, sources: [a, remote], targets: [remote, b] })
for (const point of [
  ...routeRequest('isochrone', { ...iso, locations: [remote] }).locations,
  ...routeRequest('route', { ...route, locations: [a, remote] }).locations,
  ...matrix.sources,
  ...matrix.targets,
])
  assert.equal(point.search_cutoff, 500)
assert.equal(routeRequest('route', route).callback, undefined)
assert.equal(routeRequest('sources_to_targets', { costing, sources: [a], targets: [b] }).targets.length, 1)
for (const [name, req] of [
  ['isochrone', { ...iso, contours: [{ time: 721 }] }],
  ['route', { ...route, costing: 'truck' }],
  ['route', { ...route, locations: [a, { lat: 999, lon: 2 }] }],
  ['route', { ...route, locations: [a] }],
  ['status', {}],
  ['sources_to_targets', { costing, sources: [a], targets: Array(6).fill(b) }],
])
  assert.throws(() => routeRequest(name, req))
assert.deepEqual(extractBox({ bbox: [-1.6, 53, -1.5, 53.1], maxzoom: 15 }), [-1.6, 53, -1.5, 53.1])
for (const box of [
  [1, 53, -1, 54],
  [-1, 52, 1, 54],
  [140, 32, 140.1, 32.1],
])
  assert.throws(() => extractBox({ bbox: box, maxzoom: 15 }))
console.log('Small towns, UK postcodes, first-party settings and bounded routing requests passed')

const policy = h.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i)?.[1]
assert.ok(policy?.includes("script-src 'self' 'wasm-unsafe-eval'"))
assert.ok(policy.includes("object-src 'none'") && policy.includes("base-uri 'none'"))
assert.ok(!policy.includes("'unsafe-inline'"))
for (const m of h.matchAll(/<script[^>]+src="([^"]+)"/gi))
  assert.equal(new URL(m[1], 'https://planner.test/').origin, 'https://planner.test')
console.log('First-party script policy passed')
