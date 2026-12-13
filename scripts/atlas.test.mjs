import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { unpackPath } from '../docs/overview.js'
import { tileAt } from '../map-kit/index.js'

const data = readFileSync('docs/map/overview.json.gz')
const { labels, ...tiles } = JSON.parse(gunzipSync(data))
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
for (const [key, rows] of Object.entries(labels)) {
  assert.ok(tiles[key])
  assert.ok(rows.every((row) => typeof row[1] === 'string' && row.slice(2).every(Number.isFinite)))
}
assert.throws(() => unpackPath('A'))
assert.ok(data.length < 2000000)
console.log(Object.keys(tiles).length, 'local overview tiles', data.length, 'bytes')
