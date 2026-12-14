import assert from 'node:assert/strict'
import { footpathFixture } from '../scripts/footpath-fixture.mjs'
import { gunzipSync } from 'node:zlib'
import { openFootpaths } from './index.js'
const bytes = gunzipSync(footpathFixture)
const net = openFootpaths(bytes)
const a = { lat: 53.477, lon: -2.23 },
  b = { lat: 53.477, lon: -2.229 },
  c = { lat: 53.477, lon: -2.2285 }
const paths = net.routes(a, [b, c], { limit: 1000 })
assert.ok(paths[0].metres >= 732 && paths[0].metres <= 739)
assert.equal(paths[0].steps, true)
assert.ok(paths[0].via.includes('Bridge'))
assert.deepEqual(paths[0].coordinates[0], [-2.23, 53.477])
assert.deepEqual(paths[0].coordinates.at(-1), [-2.229, 53.477])
assert.ok(paths[0].coordinates.some(([, y]) => y === 53.48))
assert.equal(paths[1], null)
assert.equal(net.routes(a, [b], { limit: 300 })[0], null)
assert.equal(net.routes(a, [{ lat: 53.47, lon: -2.23 }])[0], null)
const west = { lat: 53.477, lon: -2.262 },
  east = { lat: 53.477, lon: -2.26 }
assert.equal(net.routes(east, [west])[0], null)
assert.ok(net.routes(west, [east])[0].metres > 120)
assert.ok(net.routes(east, [west], { reverse: true })[0].metres > 120)
assert.equal(net.routes(west, [east], { reverse: true })[0], null)
assert.equal(net.routes({ lat: 53.477, lon: -2.29 }, [{ lat: 53.478, lon: -2.289 }])[0], null)
assert.equal(net.routes(a, [a])[0].metres, 0)
const short = net.routes({ lat: 53.4771, lon: -2.23 }, [{ lat: 53.4772, lon: -2.23 }])[0]
assert.equal(short.metres, 12)
for (const bad of [bytes.subarray(0, 4), bytes.subarray(0, -1), Buffer.concat([bytes, Buffer.of(0)])])
  assert.throws(() => openFootpaths(bad))
console.log('Footpath bridge detours, restrictions, steps, direction, disconnection and pack checks passed')

const detail = net.nearby(paths[0].coordinates)
assert.ok(detail.segments instanceof Int32Array)
assert.equal(detail.segments.length % 5, 0)
assert.deepEqual(detail.names.slice().sort(), ['', 'Bridge', 'Quay'])
assert.ok(detail.segments.length > 5 * (paths[0].coordinates.length - 3))
assert.deepEqual(net.nearby([[10, 50]]).segments, new Int32Array())
assert.throws(() => net.nearby([[NaN, Infinity]]))
