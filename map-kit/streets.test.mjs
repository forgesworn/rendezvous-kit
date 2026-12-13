import assert from 'node:assert/strict'
import { streetKey, streetSearch } from './streets.js'
import { buildStreets } from '../scripts/build-streets.mjs'

const points = [
  'Albert Street\t\t5170000\t-19000',
  'Alpha Road\t\t5100000\t-10000',
  'Alpha Road\t\t5100001\t-10000',
  'Alpha Road\t\t5120000\t-10000',
  'Alpha Road\t10\t5100001\t-10001',
  'Alpha Road\t10B\t5100005\t-10001',
  'Alpha Road\t11\t5100004\t-9999',
  'Alpha Road\t10\t5120001\t-10000',
  'O’Connell Place\t\t5310000\t-624000',
  'St John’s Lane\t\t5410000\t-324000',
  'Árden Crescent\t\t5220000\t-321000',
]
const { streets, numbers } = await buildStreets(points)
const find = streetSearch(streets)
const house = streetSearch(numbers)
assert.equal(streetKey(' ÁLPHA RD.'), 'alpha road')
assert.equal(streetKey("St John's Ln"), 'st johns lane')
assert.equal(find('Alpha Rd').length, 2)
assert.equal(find('Alpha Rd', { rank: (lat) => -lat })[0].lat, 51.2)
assert.equal(find('Alpha Rd', { rank: () => Infinity }).length, 0)
assert.equal(find('Alpha Rd', { limit: 1 }).length, 1)
assert.equal(find('Alph')[0].name, 'Alpha Road')
assert.equal(find('Alp').length, 0)
assert.equal(find('Arden Cres')[0].name, 'Árden Crescent')
assert.equal(find('Oconnell Pl')[0].lon, -6.24)
assert.equal(find("St John's Lane")[0].lat, 54.1)
assert.equal(find('Alpha Road', { number: '10' }).length, 0)
assert.deepEqual(house('Alpha Rd', { number: '10b' }), [
  { name: 'Alpha Road', number: '10B', lat: 51.00005, lon: -0.10001 },
])
assert.equal(house('Alpha Rd', { number: '10' }).length, 2)
assert.equal(house('Alpha Rd', { number: '1' }).length, 0)
assert.equal(house('Alpha R', { number: '10' }).length, 0)
assert.equal(house('Alpha Road', { number: '12' }).length, 0)
assert.equal(house('Alpha Road').length, 0)
assert.throws(() => house('Alpha Rd', { limit: 0 }))
for (const n of ['-1', '010', 'A', '1 0', '10AB', '']) assert.deepEqual(house('Alpha Rd', { number: n }), [])
for (const length of [0, 6, 10, streets.length - 1])
  assert.throws(() => streetSearch(streets.subarray(0, length)))
const bad = Buffer.from(streets)
bad.writeUInt32LE(0xffffffff, 8)
assert.throws(() => streetSearch(bad))
console.log('Packed street names, nearby pins, exact house numbers and invalid data passed')

const { readFileSync } = await import('node:fs')
const [roads, doors] = readFileSync(new URL('rust/src/streets-vectors.txt', import.meta.url), 'utf8')
  .trim()
  .split('\n')
  .map((hex) => Buffer.from(hex, 'hex'))
const sample = await buildStreets([
  'Árden\t\t4980000\t-111000',
  'Árden\t\t-5100000\t13000000',
  'Árden\t8B\t-222222\t11111',
  'Árden\t999999Z\t345678\t-654321',
  'Beacon\t\t0\t0',
  'Beacon\t0\t0\t0',
])
assert.deepEqual(roads, sample.streets)
assert.deepEqual(doors, sample.numbers)
assert.deepEqual(
  streetSearch(roads)('Arden').map((p) => [p.lat, p.lon]),
  [
    [49.8, -1.11],
    [-51, 130],
  ],
)
assert.deepEqual(streetSearch(doors)('Arden', { number: '8B' })[0], {
  name: 'Árden',
  number: '8B',
  lat: -2.22222,
  lon: 0.11111,
})
assert.equal(streetSearch(doors)('Árden', { number: '999999Z' })[0].lon, -6.54321)
assert.equal(streetSearch(doors)('Beacon', { number: '0' })[0].lat, 0)
for (const pack of [roads, doors]) {
  const corrupt = Buffer.from(pack)
  corrupt[corrupt.length - 1] = 0x80
  assert.throws(() => streetSearch(corrupt)('Beacon', { number: '0' }))
}
