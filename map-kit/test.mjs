import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec'
import { strict as assert } from 'node:assert'
import {
  tileAt,
  areaBounds,
  clipBox,
  near,
  matchCities,
  mapStyle,
  routeAt,
  prepareRoute,
  createMapper,
} from './index.js'
assert.deepEqual(tileAt(0, 0, 2), [2, 2])
assert.deepEqual(tileAt(90, 180, 14), [16383, 0])
assert.throws(() => tileAt(91, 0, 2))
assert.throws(() => tileAt(0, 0, 22.1))
assert.throws(() => areaBounds([]))
const box = areaBounds(
  [
    { lat: -18, lon: 179.9 },
    { lat: -17, lon: -179.98 },
  ],
  2000,
)
assert.ok(box.west > 179 && box.east < -179 && box.south < -18 && box.north > -17)
assert.equal(clipBox(box).length, 2)
assert.ok(near({ lat: 50, lon: 0 }, { lat: 50, lon: 0 }, 1))
assert.equal(
  matchCities(
    [
      ['São Paulo', 'BR', -23, -46],
      ['São Pedro', 'BR', 0, 0],
    ],
    'sao pa',
  )[0].name,
  'São Paulo, BR',
)
assert.equal(mapStyle('archive', 'night').sources.base.url, 'pmtiles://local.pmtiles')
assert.notDeepEqual(mapStyle('web', 'night'), mapStyle('web', 'day'))
assert.deepEqual(
  routeAt(
    [
      [0, 0],
      [0, 1],
      [0, 4],
    ],
    0.5,
  ),
  [0, 2],
)
for (const source of ['archive', 'web'])
  for (const theme of ['day', 'night']) assert.deepEqual(validateStyleMin(mapStyle(source, theme)), [])
const fast = await createMapper(
  await (await import('node:fs/promises')).readFile(new URL('./tiles.wasm', import.meta.url)),
)
assert.deepEqual(fast.tileAt(0, 0, 2), [2, 2])
const places = [
  ['Londonderry', 'GB', 55, -7],
  ['London', 'GB', 51.5, 0],
  ['London', 'CA', 43, -81],
]
assert.deepEqual(
  matchCities(places, 'London').map((p) => p.name),
  ['London, GB', 'London, CA', 'Londonderry, GB'],
)
assert.throws(() => prepareRoute([]))
const track = [
  [54, 179.9],
  [54, 179.9],
  [54, 180.01],
  [55, 180.13],
  [55, 180.13],
]
const at = prepareRoute(track)
for (const t of [-1, 0, 0.0001, 0.3, 0.9, 1, 2]) {
  const expected = routeAt(track, t)
  assert.ok(at(t).every((n, i) => Math.abs(n - expected[i]) < 1e-10))
}
assert.throws(() => at(NaN))
assert.deepEqual(prepareRoute([[1, 2]])(0.6), [1, 2])
assert.deepEqual(
  prepareRoute([
    [1, 2],
    [1, 2],
  ])(0.6),
  [1, 2],
)
assert.throws(() => prepareRoute([[0, NaN]]))
track[0][1] = 0
assert.equal(at(0)[1], 179.9)
console.log('Map Kit tests passed')
