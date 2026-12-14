import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { tileAt } from '../map-kit/index.js'
import { tileNames, pathNames } from '../docs/cartography.js'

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

// A street split by OSM junctions needs enough room for its name, even
// when successive segments have opposite orientations. Never span a gap.
const pt = (x, y) => ({ x, y })
const joined = pathNames([
  ['Arcade', pt(120, 0), pt(80, 0)],
  ['Arcade', pt(0, 0), pt(40, 0)],
  ['Arcade', pt(40, 0), pt(80, 0)],
  ['Arcade', pt(120, 0), pt(120, 90)],
  ['Arcade', pt(124, 90), pt(300, 90)],
  ['Blocked\u202e', pt(1, 10), pt(90, 14)],
])
assert.equal(joined.length, 3)
assert.ok(
  joined.some(([, name, x, y, u, v]) => name === 'Arcade' && Math.abs(x - u) === 120 && y === 0 && v === 0),
)
assert.ok(
  joined.some(
    ([, name, x, y, u, v]) => name === 'Arcade' && Math.abs(y - v) === 90 && x === 120 && u === 120,
  ),
)
