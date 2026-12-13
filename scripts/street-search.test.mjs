import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { gunzipSync, gzipSync } from 'node:zlib'
import { buildStreets } from './build-streets.mjs'
import { openDirectory } from '../docs/directory.js'
import { streetQuery, streetResults } from '../docs/lookup.js'

const cities = JSON.parse(gunzipSync(readFileSync('docs/map/cities.json.gz')))
const { streets, numbers } = await buildStreets([
  'Harbour Street\t\t5151400\t-14000',
  'Harbour Street\t\t5151600\t-17000',
  'Harbour Street\t\t5396000\t-108000',
  'Harbour Street\t42B\t5151405\t-14004',
  'Harbour Street\t42B\t5396005\t-108004',
])
const roads = await openDirectory(gzipSync(streets), 'streets')
const houses = await openDirectory(gzipSync(numbers), 'numbers')
for (const q of ['Harbour Street, London', 'Harbour St London', 'Harbour Street, London, UK']) {
  const options = streetQuery(cities, q)
  const hits = streetResults(cities, options, roads(options))
  assert.equal(hits.length, 1)
  assert.equal(hits[0].kind, 'street')
  assert.match(hits[0].name, /Harbour Street, London/)
  assert.ok(hits[0].lat < 52)
}
assert.equal(streetQuery(cities, 'Harbour St, Lond'), null)
assert.equal(streetQuery(cities, 'SW1A 0AA'), null)
const address = streetQuery(cities, '42B Harbour St, York')
assert.equal(address.number, '42B')
const results = streetResults(cities, address, houses(address))
assert.equal(results.length, 1)
assert.equal(results[0].kind, 'number')
assert.equal(results[0].lat, 53.96005)
assert.equal(roads(address).length, 1)
assert.equal(houses({ ...address, number: '42' }).length, 0)
assert.deepEqual(houses(streetQuery(cities, '42B Harbour St, Dublin')), [])
assert.deepEqual(houses(streetQuery(cities, '42B Harbour Rd, York')), [])
console.log('Street and exact house results stay inside the requested town search area')

const file = readFileSync('docs/map/streets.bin.gz')
assert.ok(file.length < 11e6)
const live = await openDirectory(file, 'streets')
for (const [q, name] of [
  ['Baker St, London', 'Baker Street'],
  ['Princes St Edinburgh', 'Princes Street'],
  ['Royal Avenue, Belfast', 'Royal Avenue'],
  ['O’Connell Street Upper, Dublin', "O'Connell Street Upper"],
]) {
  const o = streetQuery(cities, q)
  const hits = streetResults(cities, o, live(o))
  assert.equal(hits[0].street, name)
  assert.equal(hits[0].kind, 'street')
  if (name === 'Baker Street') {
    assert.ok(hits.length > 1)
    assert.notEqual(hits[0].name, hits[1].name)
  }
}
console.log('Bundled streets match public landmarks and distinguish distant namesakes')

for (const [q, name] of [
  ['The Shambles, York', 'Shambles'],
  ['St Patrick’s Street, Cork', "Saint Patrick's Street"],
  ['St. Patrick’s Street, Cork', "Saint Patrick's Street"],
  ['Saint Patrick’s Hill, Cork', "St. Patrick's Hill"],
]) {
  const o = streetQuery(cities, q)
  const hits = streetResults(cities, o, live(o))
  assert.equal(hits[0]?.street, name, q)
  assert.ok(Math.abs(o.centre.lat - hits[0].lat) < 0.03 && Math.abs(o.centre.lon - hits[0].lon) < 0.03)
}
const other = await buildStreets(['Saint Anne Road\t5B\t5151400\t-14000'])
const more = await openDirectory(gzipSync(other.numbers), 'numbers')
assert.equal(more(streetQuery(cities, '5B St Anne Rd, London'))[0].number, '5B')
assert.deepEqual(more(streetQuery(cities, '5 St Anne Rd, London')), [])
assert.deepEqual(more(streetQuery(cities, '5B St Anne Rd, York')), [])
console.log('Nearby article and saint variants preserve the town radius and exact number')

import { towns } from '../docs/places.js'
for (const town of ['St Andrews', 'St. Andrews', 'Saint Andrews']) {
  const top = towns(cities, town + ', UK')[0]
  assert.equal(top?.name, 'Saint Andrews, GB', town)
  const q = streetQuery(cities, 'South Street, ' + town)
  assert.equal(q.centre.name, top.name)
  const first = streetResults(cities, q, live(q))[0]
  assert.equal(first.street, 'South Street')
  assert.ok(Math.abs(first.lon - top.lon) < 0.02)
}
assert.equal(towns(cities, 'Saint Albans')[0].name, 'St Albans, GB')
assert.equal(towns(cities, 'Saint Albans, AU')[0].name, 'Saint Albans, AU')
assert.equal(streetQuery(cities, 'South Street, St Andrewzz'), null)
console.log('Town aliases respect the country and work as a street qualifier')
