import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { unpackPath } from '../docs/overview.js'
import { tileAt } from '../map-kit/index.js'

const data = readFileSync('docs/map/overview.json.gz')
const tiles = JSON.parse(gunzipSync(data))
const key = (z, lat, lon) => [z, ...tileAt(lat, lon, z)].join('/')
for (const [z, lat, lon] of [
  [8, 52.49, -1.89],
  [12, 51.52, -0.13],
  [12, 53.48, -2.24],
]) {
  const paths = tiles[key(z, lat, lon)]
  assert.ok(paths.major.length && unpackPath(paths.major).includes('L'))
  if (z === 12) assert.ok(paths.street.length)
}
assert.equal(unpackPath('A?GF'), 'M0 0L8 -16')
for (const tile of Object.values(tiles))
  for (const d of Object.values(tile)) assert.ok(unpackPath(d).startsWith('M'))
assert.throws(() => unpackPath('A'))
assert.ok(data.length < 2000000)
console.log(Object.keys(tiles).length, 'local overview tiles', data.length, 'bytes')
