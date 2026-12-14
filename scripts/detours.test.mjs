import assert from 'node:assert/strict'
import { routeRequest } from '../server/limits.mjs'
import { driveFetch } from '../docs/drive.js'
import { prepareGuide, journeyFor } from '../docs/guidance.js'
import { roadParts } from '../docs/stops.js'
import { liveEngine } from '../docs/services.js'
import { packJourney, unpackJourney } from '../docs/route-map.js'
import { home } from '../docs/places.js'
import { encodeLine } from './route-fixture.mjs'

const points = [
  { lat: 51.5, lon: -3.21 },
  { lat: 51.5, lon: -3.19 },
  { lat: 51.5, lon: -3.17 },
]
const locations = points.slice(0, 2)
const areas = [
  { lat: 51.503, lon: -3.2 },
  { lat: 51.497, lon: -3.2 },
  { lat: 51.506, lon: -3.2 },
]
const body = { costing: 'auto', locations, bypass: areas, avoid: ['tolls'] }
const rings = routeRequest('route', body).exclude_polygons
assert.equal(rings.length, 3)
for (const [i, bypass] of areas.entries())
  assert.deepEqual(rings[i], routeRequest('route', { ...body, bypass }).exclude_polygons[0])
for (const bypass of [
  [],
  [null],
  [...areas, areas[1]],
  areas.map((p) => ({ ...p, lat: 0 })),
  [areas[0], areas[0]],
])
  assert.throws(() => routeRequest('route', { ...body, bypass }))
const route = {
  geometry: { coordinates: locations.map((p) => [p.lon, p.lat]) },
  legs: [
    { beginShapeIndex: 0, instruction: 'Start', durationMinutes: 5 },
    { beginShapeIndex: 1, instruction: 'Arrive', durationMinutes: 0 },
  ],
  avoid: ['tolls'],
  detours: areas,
}
const journey = journeyFor(route, 'Library', 'drive')
assert.deepEqual(journey.detours, areas)
assert.equal(journeyFor(route, 'Library', 'cycle').detours, undefined)
const restored = (await unpackJourney(packJourney(journey))).journey
assert.deepEqual(restored.detours, areas)
prepareGuide(restored)
prepareGuide({ ...journey, detours: undefined })
for (const detours of [
  null,
  [],
  [1],
  [areas[0], areas[0]],
  [...areas, areas[0]],
  [{ lat: 0, lon: 0 }],
  [{ lat: 51.5, lon: -3.2 }],
  [{ ...areas[0], label: 'unused' }],
  [...areas.slice(1), { lat: 51.501, lon: -3.2 }],
])
  assert.throws(() => prepareGuide({ ...journey, detours }))
assert.throws(() => prepareGuide({ ...journey, avoid: undefined, mode: 'walk' }))

const original = globalThis.fetch
const calls = []
const opts = { body: JSON.stringify({ locations, costing: 'auto' }) }
try {
  globalThis.fetch = async (url, options) => {
    assert.equal(url, home + 'api/route')
    const data = JSON.parse(options.body)
    calls.push(data)
    const [a, b] = data.locations
    const path = (middle) => ({
      trip: {
        summary: { length: 1.6, time: 300, has_toll: false },
        legs: [
          {
            shape: encodeLine([a, middle, b]),
            maneuvers: [
              { instruction: 'Drive', begin_shape_index: 0, time: 300 },
              { instruction: 'Arrive', begin_shape_index: 2, time: 0 },
            ],
          },
        ],
      },
    })
    return Response.json({
      ...path(areas[0]),
      alternates: [path(areas[1]), path({ ...a, lon: (a.lon + b.lon) / 2 })],
    })
  }
  const service = liveEngine(new URL(home + 'api'), null, undefined, ['tolls'])
  const pins = points.map((p, i) => ({ ...p, name: 'Place ' + i }))
  const signal = new AbortController().signal
  const parts = await roadParts(service, pins, 'drive', signal, [areas, undefined])
  assert.equal(parts.length, 2)
  assert.deepEqual(
    calls.map((r) => r.bypass),
    [areas, undefined],
  )
  assert.deepEqual(
    calls.map((r) => r.avoid),
    [['tolls'], ['tolls']],
  )
  assert.equal(parts[0].choices.length, 1)
  assert.deepEqual(parts[0].selected.journey.detours, areas)
  assert.equal(parts[1].selected.journey.detours, undefined)
  assert.equal(parts[0].selected.journey.path[1][0], 51.5)
  const saved = await unpackJourney(
    packJourney({ version: 2, index: 0, stays: [10], parts: parts.map((p) => p.selected.journey) }),
  )
  assert.deepEqual(
    saved.journey.parts.map((p) => p.detours),
    [areas, undefined],
  )
  await roadParts(service, pins, 'walk', signal, [areas, areas])
  assert.ok(calls.slice(2).every((c) => !c.bypass && !c.avoid))
  const before = calls.length
  const other = liveEngine(new URL('https://example.invalid/route'))
  await assert.rejects(other.computeRoutes(...locations, 'drive', signal, areas))
  await assert.rejects(driveFetch(home + 'api/sources_to_targets', opts, [], areas))
  await assert.rejects(driveFetch(home + 'api/route', opts, [], [...areas, areas[0]]))
  assert.equal(calls.length, before)
} finally {
  globalThis.fetch = original
}
console.log('Multi-area detours, geometry rejection, per-leg disclosure and saved drives passed')
