import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { openDirectory } from '../docs/directory.js'
import { detours } from '../docs/along-search.js'

const path = [
  [51.5, -0.18],
  [51.5, -0.14],
  [51.51, -0.14],
]
const pins = [
  { lat: 51.5, lon: -0.18 },
  { lat: 51.51, lon: -0.14 },
]
const rows = [
  ['By start', 'cafe', 5150000, -18000],
  ['Across field', 'cafe', 5149000, -16700],
  ['Mórning', 'cafe', 5150010, -17000, null, null, ['Red Bean']],
  ['Dinner', 'restaurant', 5150000, -16700],
  ['At the bend', 'cafe', 5150000, -14000],
  ['Garden gate', 'cafe', 5150400, -13300, [[5150400, -13998, 'main']]],
  ['At end', 'cafe', 5151000, -14000],
  ['On chord', 'cafe', 5150500, -16000],
].sort((a, b) => a[2] - b[2])
const search = await openDirectory(new TextEncoder().encode(JSON.stringify(rows)))
const run = (options = {}) => search({ path, pins, types: ['cafe'], metres: 100, ...options })
const results = run()
assert.deepEqual(
  results.map((p) => p.name),
  ['Mórning', 'At the bend', 'Garden gate'],
)
assert.equal(results[2].entry, 1)
assert.equal(results[2].lon, -0.13998)
assert.ok(
  results[0].offset > 10 && results[0].offset < 12 && results[0].along > 680 && results[0].along < 710,
)
assert.equal(run({ query: 'morn' })[0].name, 'Mórning')
assert.equal(run({ query: 'RED bean' })[0].name, 'Mórning')
assert.deepEqual(
  run({ section: 1 }).map((p) => p.name),
  ['Mórning'],
)
assert.deepEqual(
  run({ section: 3 }).map((p) => p.name),
  ['At the bend', 'Garden gate'],
)
assert.equal(run({ types: ['restaurant'] })[0].name, 'Dinner')
assert.equal(run({ metres: 5 }).length, 2)
assert.deepEqual(
  run({ path: path.toReversed() }).map((p) => p.name),
  results.map((p) => p.name).reverse(),
)
const dense = Array.from({ length: 257 }, (_, i) => [51.5, -0.18 + (i * 0.04) / 256])
assert.equal(run({ path: [...dense, ...path.slice(1)] }).length, 3)
const other = run({ path: [...dense, ...path.slice(1)] })
assert.ok(Math.abs(other[2].along - results[2].along) < 0.01)
const signal = new AbortController().signal
const costs = await detours(
  {
    async computeRouteMatrix(origins, targets, mode, s) {
      assert.equal(mode, 'cycle')
      assert.equal(s, signal)
      assert.deepEqual(origins, [pins[0], ...results])
      assert.deepEqual(targets, [...results, pins[1]])
      const matrix = [
        [3, 4, 7, 8],
        [0, 1, 2, 9],
        [1, 0, 2, 5],
        [1, 2, 0, -1],
      ]
      return {
        entries: matrix
          .flatMap((row, i) =>
            row.map((n, j) => ({ originIndex: i, destinationIndex: j, durationMinutes: n })),
          )
          .reverse(),
      }
    },
  },
  pins,
  results,
  'cycle',
  signal,
)
assert.deepEqual(costs, [4, 1, null])
assert.deepEqual(
  await detours({ computeRouteMatrix: async () => ({ entries: [] }) }, pins, results, 'walk', signal),
  [null, null, null],
)
const directory = await openDirectory(readFileSync('docs/map/venues.json.gz'))
const start = performance.now()
const finds = directory({
  path: [
    [51.51882, -0.12624],
    [51.50713, -0.09988],
  ],
  pins: [],
  types: ['cafe'],
  metres: 250,
})
assert.ok(
  finds.length >= 8 && finds.length <= 40 && finds.every((p) => p.offset <= 250 && p.venueType === 'cafe'),
)
assert.ok(new Set(finds.slice(0, 4).map((p) => Math.floor(p.along / 530))).size >= 3)
console.log(
  'Along-route matches, entrances, progress, detours and the full venue pack passed in',
  Math.round(performance.now() - start),
  'ms for the real query',
)
