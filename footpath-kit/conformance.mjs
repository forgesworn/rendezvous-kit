// Exhaustive all-pairs comparison on a small directed street grid. Compute
// distances independently of the library's heap, spatial index and decoder.
import { nativeDistances } from '../scripts/footpath-native.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { gunzipSync } from 'node:zlib'
import { openFootpaths } from './index.js'

const pins = [],
  edges = []
const width = 6
for (let i = 0; i < width * width; i++) {
  const lat = 5347700 + Math.floor(i / width) * 32,
    lon = -223000 + (i % width) * 43
  pins.push({ lat: lat / 1e5, lon: lon / 1e5 })
  if (i % width && i % 7) edges.push([i - 1, i, i % 3])
  if (i >= width && i % 8) edges.push([i - width, i, i % 4 === 1 ? 0 : 2])
}
const packed = execFileSync(
  'python3',
  [
    '-B',
    '-c',
    `
import json,sys
sys.path.insert(0,'server')
from footpaths import Network
pins,edges=json.load(sys.stdin)
net=Network()
for u,v,direction in edges:
    nodes=[(i,round(pins[i]['lat']*1e5),round(pins[i]['lon']*1e5)) for i in (u,v)]
    net.way(nodes,('Test path', False, direction!=2, direction!=1))
sys.stdout.buffer.write(net.pack('Synthetic grid'))
`,
  ],
  { input: JSON.stringify([pins, edges]) },
)
const net = openFootpaths(gunzipSync(packed))
const rows = pins.map((_, i) => pins.map((_, j) => (i === j ? 0 : Infinity)))
for (const [a, b, one] of edges) {
  const metres = b - a === width ? 32 * 1.112 : 43 * 1.112 * Math.cos((pins[a].lat * Math.PI) / 180)
  if (one !== 2) rows[a][b] = metres
  if (one !== 1) rows[b][a] = metres
}
for (let k = 0; k < rows.length; k++)
  for (const a of rows) for (let j = 0; j < rows.length; j++) a[j] = Math.min(a[j], a[k] + rows[k][j])
let count = 0
const examples = [],
  expectedDistances = []
for (const [i, pin] of pins.entries())
  for (const reverse of [false, true]) {
    examples.push({ pin, others: pins, reverse, limit: 260 })
    const paths = net.routes(pin, pins, { reverse, limit: 260 })
    const lengths = net.routes(pin, pins, { reverse, limit: 260, geometry: false })
    for (const [j, route] of paths.entries()) {
      const distance = reverse ? rows[j][i] : rows[i][j]
      const expected = distance <= 260 ? Math.ceil(distance) : null
      assert.equal(route?.metres ?? null, expected, 'route ' + i + ' to ' + j + ', reverse ' + reverse)
      assert.equal(lengths[j]?.metres ?? null, expected)
      expectedDistances.push(expected ?? -1)
      count++
    }
  }
assert.deepEqual(nativeDistances(gunzipSync(packed), examples), expectedDistances)
console.log(count, 'directed walking routes matched exhaustive shortest paths in JavaScript and Rust')
