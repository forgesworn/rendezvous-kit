import { execFileSync } from 'node:child_process'
import { strict as assert } from 'node:assert'
import { prepareTrack, projectFraction } from './index.js'

const close = (a, b, tolerance = 1e-5) => assert.ok(Math.abs(a - b) < tolerance, a + ' expected ' + b)
close(projectFraction(0.001, 180, 0, 179.999, 0, -179.999), 0.5)
assert.equal(projectFraction(0, -1, 0, 0, 0, 1), 0)
assert.equal(projectFraction(0, 2, 0, 0, 0, 1), 1)
assert.equal(projectFraction(0, 0, 1, 1, 1, 1), 0)
assert.throws(() => projectFraction(93, 1, 1, 1, 2, 2))
const path = [
  [0, 179.999],
  [0, 179.999],
  [0, -179.999],
  [0.001, -179.999],
]
const track = prepareTrack(path)
path[1][0] = 41
close(track.lengthMetres, 333.585, 0.01)
close(track.distanceAt(2), 222.39, 0.01)
const mid = track.locate(0.0001, -180)
assert.deepEqual(track.pointAt(-12), [0, 179.999])
assert.deepEqual(track.pointAt(1e6), [0.001, -179.999])
assert.deepEqual(track.pointAt(track.distanceAt(2)), [0, -179.999])
close(Math.abs(track.pointAt(mid.metres)[1]), 180)
close(track.pointAt(mid.metres / 2)[1], 179.9995)
assert.throws(() => track.pointAt(NaN))
assert.throws(() => track.pointAt(Infinity))
assert.equal(mid.index, 1)
close(mid.metres, 111.195, 0.01)
close(mid.offsetMetres, 11.1195, 0.001)
close(mid.remainingMetres, 222.39, 0.01)
close(Math.abs(mid.point[1]), 180)
close(mid.point[0], 0)
close(track.locate(0.005, -179.999).metres, track.lengthMetres)
const loop = prepareTrack([
  [0, 0],
  [0, 0.01],
  [0, 0],
])
assert.equal(loop.locate(0, 0.005).index, 0)
assert.equal(loop.locate(0, 0.005, 1500).index, 1)
assert.equal(loop.locate(0, 0, 2200).remainingMetres, 0)
assert.throws(() => track.locate(NaN, 3))
assert.throws(() => track.distanceAt(4))
assert.throws(() => prepareTrack([]))
assert.throws(() =>
  prepareTrack([
    [0, 0],
    [91, 0],
  ]),
)
assert.throws(() =>
  prepareTrack([
    [0, 0],
    [0, 0],
  ]),
)
// The block index must give the same closest point as scanning the whole track.
const trace = Array.from({ length: 1031 }, (_, i) => [52 + i * 0.00002, 0.004 * Math.sin(i * 0.025)])
const long = prepareTrack(trace)
for (let i = 0; i < 80; i++) {
  const lat = 51.999 + i * 0.0003,
    lon = 0.003 * Math.sin(i * 0.035)
  const best = long.locate(lat, lon)
  let offset = Infinity
  for (let j = 1; j < trace.length; j++) {
    const pair = prepareTrack([trace[j - 1], trace[j]])
    offset = Math.min(offset, pair.locate(lat, lon).offsetMetres)
  }
  close(offset, best.offsetMetres)
}
console.log('Indexed route progress, loops, date line and full-scan parity passed')

// Opt-in location uncertainty helps keep a fix on a plausible nearby arm.
// Omitting it still returns the original proximity-weighted result.
const divided = prepareTrack([
  [0, 0],
  [0, 0.01],
  [0.000125, 0.01],
  [0.000125, 0],
])
assert.equal(divided.locate(0.000085, 0.002, 215).index, 2)
assert.equal(divided.locate(0.000085, 0.002, 215, 10).index, 0)
assert.equal(divided.locate(0.000125, 0.002, 215, 10).index, 2)
assert.equal(divided.locate(0.000085, 0.002, 215, 2).index, 2)
assert.throws(() => divided.locate(0, 0, 215, NaN))
assert.throws(() => divided.locate(0, 0, 215, -1))

// Feed exactly the same paths and locations to the native Rust consumer.
// Include repeated vertices, the date line, folds and multiple index blocks.
const input = [],
  expected = []
function compare(points, queries) {
  const road = prepareTrack(points)
  input.push('path ' + points.flat().join(' '))
  for (const [lat, lon, previous, accuracy] of queries) {
    input.push([lat, lon, previous ?? '-', accuracy].join(' '))
    const m = road.locate(lat, lon, previous, accuracy)
    const ahead = road.pointAt(m.metres + 17)
    const behind = road.pointAt(m.metres - 6)
    expected.push([
      m.index,
      ...m.point,
      m.offsetMetres,
      m.metres,
      m.remainingMetres,
      road.distanceAt(m.index),
      road.lengthMetres,
      ...ahead,
      ...behind,
    ])
  }
}
compare(
  [
    [0, 0],
    [0, 0.01],
    [0.000125, 0.01],
    [0.000125, 0],
  ],
  [0, 2, 10, 20, 50].map((a) => [0.000085, 0.002, 215, a]),
)
compare(
  [
    [0, 179.999],
    [0, 179.999],
    [0, -179.999],
    [0.001, -179.999],
  ],
  [
    [0.0001, -180, undefined, 5],
    [0.0002, -179.999, 230, 15],
  ],
)
compare(
  [
    [0, 0],
    [0, 0.1],
    [0, 0],
  ],
  [
    [0, 0.05, undefined, 5],
    [0, 0.05, 15500, 10],
    [0, 0, 22000, 5],
  ],
)
let seed = 17012
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
const samples = Array.from({ length: 1024 }, (_, i) => {
  const [lat, lon] = trace[Math.floor(random() * trace.length)]
  return [
    lat + (random() - 0.5) * 0.0006,
    lon + (random() - 0.5) * 0.0006,
    i % 4 ? random() * long.lengthMetres : undefined,
    i % 21,
  ]
})
compare(trace, samples)
const native = execFileSync(
  'cargo',
  ['run', '--quiet', '--locked', '--manifest-path', 'map-kit/rust/Cargo.toml', '--example', 'track'],
  { input: input.join('\n'), encoding: 'utf8' },
)
const rows = native
  .trim()
  .split('\n')
  .map((s) => s.split(' ').map(Number))
assert.equal(rows.length, expected.length)
for (const [i, row] of rows.entries()) {
  assert.equal(row.length, expected[i].length)
  assert.equal(row[0], expected[i][0])
  for (let k = 1; k < row.length; k++) close(row[k], expected[i][k], k <= 2 || k >= 8 ? 1e-10 : 1e-6)
}
console.log('JavaScript and Rust agree on', rows.length, 'road matches and route samples')
