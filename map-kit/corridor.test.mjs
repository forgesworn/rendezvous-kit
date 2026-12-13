import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { routeTiles } from './corridor.js'
import { tileAt } from './index.js'

const sparse = [
  [0, -120],
  [0, 30],
]
assert.deepEqual(routeTiles(sparse, 3, 0, 4), [
  [1, 4],
  [2, 4],
  [3, 4],
  [4, 4],
])
assert.equal(routeTiles(sparse, 3, 0, 3), null)
assert.equal(routeTiles(sparse, 24, 1, 80), null)
assert.equal(routeTiles([[0, 0]], 15, 1, 9).length, 9)
assert.deepEqual(routeTiles([[0, 0]], 0, 1, 1), [[0, 0]])
assert.deepEqual(
  routeTiles(
    [
      [90, 180],
      [-90, 180],
    ],
    2,
    0,
    4,
  ),
  [
    [3, 0],
    [3, 1],
    [3, 2],
    [3, 3],
  ],
)
assert.deepEqual(
  routeTiles(
    [
      [0, 179],
      [0, -179],
      [0, 179],
    ],
    8,
    0,
    2,
  ),
  [
    [0, 128],
    [255, 128],
  ],
)
assert.deepEqual(routeTiles([[90, -180]], 2, 1, 6), [
  [0, 0],
  [0, 1],
  [1, 0],
  [1, 1],
  [3, 0],
  [3, 1],
])
for (const args of [
  [[], 3],
  [[[0, NaN]], 3],
  [[[91, 0]], 3],
  [sparse, 25],
  [sparse, 2, 2],
  [sparse, 2, 0, 0],
])
  assert.throws(() => routeTiles(...args), RangeError)

const vectors = [
  [sparse, 3, 0, 4],
  [sparse, 24, 1, 80],
  [
    [
      [0, -179],
      [0, 179],
    ],
    12,
    1,
    100,
  ],
  [
    [
      [90, 180],
      [-90, -180],
    ],
    4,
    0,
    48,
  ],
]
let seed = 6112
const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32
for (let i = 0; i < 1024; i++) {
  const z = i % 25,
    n = 2 ** z,
    lon = random() * 360 - 180,
    lat = random() * 156 - 78
  const path = Array.from({ length: 4 }, () => [
    lat + (random() - 0.5) * Math.min(20, 1600 / n),
    ((lon + (random() - 0.5) * Math.min(180, 2400 / n) + 540) % 360) - 180,
  ])
  const args = [z, i % 2, i % 5 ? 240 : 3]
  const tiles = routeTiles(path, ...args)
  assert.deepEqual(tiles, routeTiles(path.slice().reverse(), ...args))
  if (tiles) for (const point of path) assert.ok(tiles.some((p) => String(p) === String(tileAt(...point, z))))
  vectors.push([path, ...args])
}
const input = vectors.map(([path, ...args]) => [...args, ...path.flat()].join(' ')).join('\n')
const native = execFileSync(
  'cargo',
  ['run', '--quiet', '--locked', '--manifest-path', 'map-kit/rust/Cargo.toml', '--example', 'corridor'],
  { input, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 },
)
assert.deepEqual(
  native
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line)),
  vectors.map((v) => routeTiles(...v)),
)
console.log('JS and Rust agree on', vectors.length, 'route tile sets and size limits')
