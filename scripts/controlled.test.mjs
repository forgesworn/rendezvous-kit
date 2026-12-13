import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { routeRequest, extractBox } from '../server/limits.mjs'
import { towns, postcode, fromPack } from '../docs/places.js'
const rows = JSON.parse(gunzipSync(readFileSync('docs/map/cities.json.gz')))
for (const q of ['Rye', 'rye, UK', 'Rye UK', 'Rye, England', 'rye, gb']) {
  const v = towns(rows, q)[0]
  assert.match(v.name, /Rye/)
  assert.ok(Math.abs(v.lat - 50.951) < 0.01)
}
assert.match(towns(rows, 'Bloomsbury, UK')[0].name, /Bloomsbury/)
assert.equal(postcode(' sw1a 0AA '), 'SW')
assert.equal(postcode('Harrogate'), null)
assert.equal(fromPack([['SW1A 0AA', 'London', 51.4998, -0.1247]], 'sw1a0aa')[0].lon, -0.1247)
const h = readFileSync('docs/index.html', 'utf8')
assert.doesNotMatch(h, /value="https:\/\/(?:photon\.komoot|valhalla1\.openstreetmap|tiles\.openfreemap)/)
const a = { lat: 51.5144, lon: -0.13535 },
  b = { lat: 51.522, lon: -0.13144 },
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
const wide = routeRequest('sources_to_targets', {
  costing,
  sources: Array(5).fill(a),
  targets: Array(25).fill(remote),
})
assert.equal(wide.targets.length, 25)
assert.ok(wide.targets.every((t) => t.search_cutoff === 500))
for (const [name, req] of [
  ['isochrone', { ...iso, contours: [{ time: 721 }] }],
  ['route', { ...route, costing: 'truck' }],
  ['route', { ...route, locations: [a, { lat: 999, lon: 2 }] }],
  ['route', { ...route, locations: [a] }],
  ['status', {}],
  ['sources_to_targets', { costing, sources: Array(6).fill(a), targets: [b] }],
  ['sources_to_targets', { costing, sources: [a], targets: Array(26).fill(b) }],
])
  assert.throws(() => routeRequest(name, req))
assert.deepEqual(extractBox({ bbox: [-0.16, 51.49, -0.1, 51.55], maxzoom: 15 }), [-0.16, 51.49, -0.1, 51.55])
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
assert.equal(towns(rows, 'London')[0].name, 'London, GB')
assert.equal(towns(rows, 'Manchester')[0].name, 'Manchester, GB')
assert.equal(towns(rows, 'London, CA')[0].name, 'London, CA')
assert.ok(
  towns(rows, 'Newport, UK')
    .filter((p) => p.name === 'Newport, GB')
    .every((p) => p.hint),
)
assert.equal(routeRequest('route', route).directions_type, 'instructions')

// London foot journeys can otherwise board a passenger ferry with no timetable.
for (const [action, body] of [
  ['route', route],
  ['isochrone', iso],
  ['sources_to_targets', { sources: [a], targets: [b] }],
]) {
  for (const costing of ['pedestrian', 'bicycle', 'auto']) {
    const request = routeRequest(action, {
      ...body,
      costing,
      costing_options: { [costing]: { use_ferry: 1, speed: 300 } },
    })
    assert.deepEqual(request.costing_options, { [costing]: { use_ferry: 0 } })
  }
}

// A single road request may ask for at most two extra paths. Keep matrix,
// contour, ordinary directions and recovery requests unchanged.
assert.equal(routeRequest('route', route).alternates, undefined)
for (const alternates of [1, 2]) {
  assert.equal(routeRequest('route', { ...route, alternates }).alternates, alternates)
  assert.equal(routeRequest('isochrone', { ...iso, alternates }).alternates, undefined)
  assert.equal(
    routeRequest('sources_to_targets', { costing, sources: [a], targets: [b], alternates }).alternates,
    undefined,
  )
}
for (const alternates of [true, '2', -1, 0.5, 3, {}, [1], null])
  assert.throws(() => routeRequest('route', { ...route, alternates }))
console.log('Bounded alternatives only for directions passed')
