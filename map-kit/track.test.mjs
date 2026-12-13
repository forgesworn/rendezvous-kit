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
