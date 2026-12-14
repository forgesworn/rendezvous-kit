import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { routeRequest } from '../server/limits.mjs'
import { driveFetch } from '../docs/drive.js'
import { home } from '../docs/places.js'
import { clearOf, clearChoices } from '../docs/detours.js'
import { alertsNear, loadTraffic, reportChanges, parseBulletin, readBulletin } from '../docs/traffic-data.js'
import { prepareTrack } from '../docs/map/index.js'
import { distanceFromCoords } from '../docs/lib/geohash/geodesy.js'

const locations = [
  { lat: 51.5, lon: -3.3 },
  { lat: 51.5, lon: -3.1 },
]
const bypass = { lat: 51.5, lon: -3.2 }
const body = { locations, costing: 'auto', bypass, avoid: ['tolls'], exclude_polygons: [[[0, 0]]] }
const request = routeRequest('route', body)
assert.equal(request.costing_options.auto.use_tolls, 0)
assert.equal(request.exclude_polygons.length, 1)
const ring = request.exclude_polygons[0]
assert.ok(ring.length >= 8 && ring.length <= 20)
for (const [lon, lat] of ring) {
  const r = distanceFromCoords(lat, lon, bypass.lat, bypass.lon)
  assert.ok(r > 150 && r < 160)
}
for (const bad of [null, [], {}, { lat: 200, lon: 0 }, { lat: 51, lon: '1' }])
  assert.throws(() => routeRequest('route', { ...body, bypass: bad }))
assert.throws(() => routeRequest('route', { ...body, costing: 'bicycle', avoid: undefined }))
assert.throws(() => routeRequest('sources_to_targets', { ...body, sources: locations, targets: locations }))
assert.equal(routeRequest('route', { ...body, bypass: undefined }).exclude_polygons, undefined)

const now = Date.now()
const alert = {
  ...bypass,
  kind: 'works',
  title: 'A1 : Northbound : Lane closure : Nights only',
  times: '14/12/2026 20:00 – 15/12/2026 06:00',
}
const data = {
  version: 1,
  asOf: now - 60000,
  credit: 'Traffic Wales © Crown copyright 2026',
  reports: [alert, { ...alert, kind: 'event', lon: -3.23, lat: 51.501 }, { ...alert, lat: 51.51 }],
}
const track = prepareTrack(locations.map((p) => [p.lat, p.lon]))
await loadTraffic(readFileSync(new URL('../docs/traffic-kit/traffic.wasm', import.meta.url)))
const near = alertsNear(track, parseBulletin(data, now))
assert.deepEqual(
  near.map((n) => n.report.kind),
  ['event', 'works'],
)
assert.ok(near[0].offsetMetres > 100 && near[0].offsetMetres < 115)
assert.ok(near[1].metres > 6800 && near[1].metres < 7000)
assert.equal(clearOf(track, bypass), false)
assert.equal(clearOf(track, { ...bypass, lat: 51.501 }), false)
assert.equal(clearOf(track, { ...bypass, lat: 51.502 }), true)
// A common title is not a common incident. Match only the same snapshot entry.
const other = { ...alert, lon: -3.11 }
const changes = reportChanges(near, [{ report: other }, near[1]])
assert.deepEqual(changes.shared, [near[1]])
assert.deepEqual(changes.added, [{ report: other }])
assert.deepEqual(changes.removed, [near[0]])
assert.deepEqual(reportChanges([], []), { shared: [], added: [], removed: [] })

// Each alternative must keep previous restrictions as well as the new mark.
const first = prepareTrack([
  [51.51, -3.3],
  [51.51, -3.1],
])
const second = prepareTrack([
  [51.52, -3.3],
  [51.52, -3.1],
])
const part = { selected: track, choices: [track, first, second] }
const identify = (path) => path
assert.deepEqual(clearChoices(part, [], identify), [first, second])
assert.deepEqual(clearChoices(part, [bypass, { ...bypass, lat: 51.51 }], identify), [second])
assert.deepEqual(clearChoices({ selected: track }, [], identify), [])

for (const bad of [
  { version: 2 },
  { asOf: now - 1200001 },
  { asOf: now + 600000 },
  { reports: Array(1001).fill(alert) },
  { reports: [{ ...alert, lat: 0 }] },
  { reports: [{ ...alert, title: 'a'.repeat(501) }] },
  { reports: [{ ...alert, kind: 'other' }] },
  { credit: '' },
])
  assert.throws(() => parseBulletin({ ...data, ...bad }, now))
assert.equal(parseBulletin({ ...data, reports: [] }, now).reports.length, 0)

const original = globalThis.fetch
try {
  let calls = 0
  globalThis.fetch = async (url, options) => {
    calls++
    assert.equal(url, home + 'traffic/wales-v1.json')
    assert.equal(options.credentials, 'omit')
    assert.equal(options.redirect, 'error')
    assert.equal(options.referrerPolicy, 'no-referrer')
    assert.equal(options.cache, 'no-store')
    assert.equal(options.body, undefined)
    return Response.json(data)
  }
  assert.deepEqual((await readBulletin(new AbortController().signal)).reports, data.reports)
  assert.equal(calls, 1)
  globalThis.fetch = async () => new Response(' '.repeat(524289) + JSON.stringify(data))
  await assert.rejects(readBulletin(new AbortController().signal))
  const options = { body: JSON.stringify({ locations, costing: 'auto' }) }
  globalThis.fetch = async (url, init) => {
    calls++
    assert.equal(url, home + 'api/route')
    assert.deepEqual(JSON.parse(init.body), { locations, costing: 'auto', lanes: true, bypass })
    return Response.json({})
  }
  await driveFetch(home + 'api/route', options, [], { ...bypass, title: 'should stay local' })
  await assert.rejects(driveFetch('https://example.invalid/route', options, [], bypass))
  assert.equal(calls, 2)
} finally {
  globalThis.fetch = original
}
console.log('Traffic freshness, corridor, local matching and bounded road avoidance passed')

// A fresh copy of the module fetches the kit itself: once for concurrent
// loads, never with credentials, and again after a failed load. One caller
// abandoning its wait does not fail the others.
{
  const fresh = await import('../docs/traffic-data.js?kit-fetch')
  const wasm = readFileSync(new URL('../docs/traffic-kit/traffic.wasm', import.meta.url))
  const original = globalThis.fetch
  let calls = 0
  try {
    globalThis.fetch = async (url, options) => {
      calls++
      assert.ok(String(url).endsWith('/docs/traffic-kit/traffic.wasm'), String(url))
      assert.equal(options.credentials, 'omit')
      assert.equal(options.redirect, 'error')
      assert.ok(options.signal)
      return new Response('missing', { status: 404 })
    }
    await assert.rejects(fresh.loadTraffic(), /unavailable/)
    await assert.rejects(fresh.loadTraffic(undefined, AbortSignal.abort()), { name: 'AbortError' })
    assert.equal(calls, 1)
    let arrive
    globalThis.fetch = () =>
      new Promise((resolve) => {
        calls++
        arrive = () => resolve(new Response(wasm))
      })
    const job = new AbortController()
    const abandoned = fresh.loadTraffic(undefined, job.signal)
    const waiting = [fresh.loadTraffic(), fresh.loadTraffic(undefined, new AbortController().signal)]
    job.abort()
    await assert.rejects(abandoned, { name: 'AbortError' })
    arrive()
    const [a, b] = await Promise.all(waiting)
    assert.equal(a, b)
    assert.equal(calls, 2)
    assert.equal(await fresh.loadTraffic(), a)
    assert.equal(calls, 2)
    assert.equal(fresh.parseBulletin(data, now).reports.length, data.reports.length)
  } finally {
    globalThis.fetch = original
  }
  console.log('Traffic Kit loads once, without credentials, retries after a failure, and one caller abandoning its wait leaves the others waiting')
}

// The planner reads Welsh snapshots through Traffic Kit and matches them with
// Map Kit's track: check that path against the shared vectors.
{
  const vectors = JSON.parse(readFileSync(new URL('../traffic-kit/vectors.json', import.meta.url)))
  const expand = (v) =>
    Array.isArray(v) ? v.map(expand)
    : v && typeof v === 'object' ? ('$repeat' in v ? Array(v.$repeat).fill(v.item) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, expand(x)])))
    : v
  let checked = 0
  for (const c of vectors.cases.filter((c) => c.source === 'wales')) {
    const snapshot = expand(c.snapshot)
    if (c.expect.error) {
      assert.throws(() => parseBulletin(snapshot, c.now), c.name)
    } else {
      const bulletin = parseBulletin(snapshot, c.now)
      assert.equal(bulletin.reports.length, c.expect.reports, c.name)
      assert.equal(bulletin.expires, c.expect.expires, c.name)
      const titles = alertsNear(prepareTrack(vectors.routes[c.route]), bulletin).map((hit) => hit.report.title)
      assert.deepEqual(titles, c.expect.alerts, c.name)
    }
    checked++
  }
  assert.ok(checked >= 20)
}
