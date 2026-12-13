import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { tileAt } from '../map-kit/index.js'
import { tileNames } from '../docs/cartography.js'

const atlas = JSON.parse(gunzipSync(readFileSync('docs/map/overview.json.gz')))
const at = (z, lat, lon) => atlas.labels[[z, ...tileAt(lat, lon, z)].join('/')]
assert.ok(at(12, 51.51882, -0.12624).some(([kind, name]) => kind === 'road' && name.includes('Street')))
assert.ok(at(8, 51.51882, -0.12624).some(([kind, name]) => kind === 'shield' && name === 'M25'))
const feature = (type, kind, name, part) => ({
  type,
  extent: 1024,
  properties: { kind, name },
  loadGeometry: () => [part.map(([x, y]) => ({ x, y }))],
})
const layer = (...features) => ({ length: features.length, feature: (i) => features[i] })
const sample = tileNames(
  {
    roads: layer(
      feature(2, 'minor_road', 'North Street', [
        [0, 10],
        [220, 10],
        [510, 10],
        [510, 800],
      ]),
      feature(2, 'rail', 'Track', [
        [0, 0],
        [1000, 0],
      ]),
    ),
    pois: layer(
      feature(1, 'station', 'Central', [[500, 100]]),
      feature(1, 'museum', 'Near', [[120, 130]]),
      feature(1, 'museum', 'Outside', [[-10, 10]]),
      feature(1, 'museum', 'A'.repeat(100), [[110, 110]]),
    ),
  },
  15,
)
assert.ok(sample.some((row) => row.join(',') === 'road,North Street,0,40,2040,40'))
assert.ok(sample.some((row) => row.join(',') === 'road,North Street,2040,40,2040,3200'))
assert.ok(sample.some((row) => row.join(',') === 'station,Central,2000,400'))
assert.ok(sample.some((row) => row.join(',') === 'museum,Near,480,520'))
assert.equal(sample.length, 4)
assert.deepEqual(tileNames({}, 15), [])
console.log('Local overview names, road bends, points and tile bounds passed')
