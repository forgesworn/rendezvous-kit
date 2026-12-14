import assert from 'node:assert/strict'
import { tilePlan, downloadMap, packJourney, unpackJourney } from '../docs/route-map.js'
import { tileAt } from '../docs/map/index.js'

const journey = {
  path: [
    [51.5, -0.2],
    [51.51, -0.08],
  ],
}
const walks = {
  ...journey,
  firstWalk: { path: [[51.51, -0.215], journey.path[0]] },
  walk: { path: [journey.path[1], [51.5, -0.06]] },
}
const plan = tilePlan(walks)
assert.equal(plan.zoom, 15)
for (const point of [[51.505, -0.14], walks.firstWalk.path[0], walks.walk.path.at(-1)])
  assert.ok(plan.keys.includes('15/' + tileAt(...point, 15).join('/')))
assert.deepEqual(tilePlan({ path: journey.path.slice().reverse() }), tilePlan(journey))
assert.ok(
  tilePlan({
    path: [
      [51.5, -0.2],
      [52.4, -1.9],
    ],
  }).zoom < 15,
)
assert.equal(
  tilePlan({
    path: [
      [50, -5],
      [60, -4],
    ],
  }),
  null,
)
assert.equal(
  tilePlan({
    path: [
      [10, -5],
      [10.1, -4],
    ],
  }),
  null,
)
const tile = new Uint8Array([1, 2, 3, 4])
const tiles = new Map(plan.keys.map((key) => [key, tile]))
const packed = packJourney(walks, tiles)
assert.deepEqual(await unpackJourney(packed.clone()), { journey: walks, tiles })
assert.deepEqual(await unpackJourney(Response.json(journey)), { journey })
const bytes = await packed.arrayBuffer()
for (const binary of [bytes.slice(0, -1), bytes.slice(0, 3), new Uint8Array(4).fill(255)])
  await assert.rejects(unpackJourney(new Response(binary, { headers: packed.headers })))
await assert.rejects(unpackJourney(packJourney(walks, new Map([['15/1/../bad', tile]]))))
await assert.rejects(unpackJourney(packJourney(journey, tiles)))
const original = globalThis.fetch
try {
  let calls = 0
  globalThis.fetch = async () => {
    calls++
    return new Response(new Uint8Array(2 ** 21 + 1))
  }
  await assert.rejects(
    downloadMap(plan, new AbortController().signal, () => {}),
    /large/,
  )
  assert.ok(calls <= 3)
  globalThis.fetch = async () => new Response(new Uint8Array([10, 0]))
  await assert.rejects(
    downloadMap(plan, new AbortController().signal, () => {}),
    /Invalid tile/,
  )
  const cancelled = AbortSignal.abort()
  globalThis.fetch = () => assert.fail('request after cancellation')
  await assert.rejects(
    downloadMap(plan, cancelled, () => {}),
    { name: 'AbortError' },
  )
} finally {
  globalThis.fetch = original
}
console.log('Checked route map coverage, bounded reads and offline format')

// A saved trip keeps one bounded set of tiles across every selected leg.
// Do not infer a route or request tiles in the gap between legs.
const second = {
  path: [
    [51.5, 0.1],
    [51.5, 0.12],
  ],
}
const multi = { version: 2, parts: [journey, second], stays: [15], index: 1 }
const combined = tilePlan(multi)
assert.deepEqual(new Set(combined.keys), new Set([...tilePlan(journey).keys, ...tilePlan(second).keys]))
const combinedTiles = new Map(combined.keys.map((k) => [k, tile]))
assert.deepEqual(await unpackJourney(packJourney(multi, combinedTiles)), {
  journey: multi,
  tiles: combinedTiles,
})
assert.equal(tilePlan({ ...multi, parts: Array(6).fill(second) }), null)

// The long drive has a coarse corridor. Its turns and marked lane junctions
// should still have street detail, including both ends of the trip.
const longPath = [
  [51.5, -0.2],
  [51.52, -0.92],
  [51.5, -1.2],
  [51.54, -1.47],
  [51.6, -1.9],
]
const trip = { path: longPath, steps: [0, 1, 3, 4].map((index) => ({ index })), laneGuidance: [{ index: 2 }] }
const streetKey = (p) => '15/' + tileAt(...p, 15).join('/')
const mixed = tilePlan(trip)
assert.ok(mixed.zoom < 15)
assert.ok(mixed.keys.length <= 80)
for (const point of longPath) assert.ok(mixed.keys.includes(streetKey(point)), 'Missing junction detail')
assert.equal(new Set(mixed.keys).size, mixed.keys.length)
const previous = tilePlan({ path: longPath })
const saved = (plan) => new Map(plan.keys.map((k) => [k, tile]))
for (const map of [saved(previous), saved(mixed)]) {
  const unpacked = await unpackJourney(packJourney(trip, map))
  assert.deepEqual(unpacked.tiles, map)
}
const missing = saved(mixed)
missing.delete(streetKey(longPath[0]))
await assert.rejects(unpackJourney(packJourney(trip, missing)))
const huge = {
  path: Array.from({ length: 120 }, (_, i) => [50 + i / 12, -4]),
  steps: Array.from({ length: 120 }, (_, index) => ({ index })),
}
const sparse = tilePlan(huge)
assert.equal(sparse.zoom, null)
assert.equal(sparse.keys.length, 80)
assert.ok(sparse.keys.includes(streetKey(huge.path[0])))
assert.ok(sparse.keys.includes(streetKey(huge.path.at(-1))))
assert.ok(sparse.keys.includes(streetKey(huge.path[60])) || sparse.keys.includes(streetKey(huge.path[59])))
assert.equal(tilePlan({ ...huge, path: huge.path.map(([lat, lon]) => [lat, lon + 40]) }), null)
const secondLeg = {
  path: [
    [52, -3],
    [52.01, -3.01],
  ],
  steps: [{ index: 0 }, { index: 1 }],
}
const longTrip = tilePlan({ version: 2, parts: [huge, secondLeg] })
assert.ok(longTrip.keys.includes(streetKey(secondLeg.path[0])))
assert.ok(longTrip.keys.includes(streetKey(secondLeg.path[1])))
console.log('Checked detailed junctions, long drives, bounded fallback and old saved maps')
