// Ensure a fast answer can use the exact same point as the regional files.
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { streetQuery, streetResults, namedPlaces } from '../docs/lookup.js'
import { openDirectory } from '../docs/directory.js'
import { centreRadius } from '../docs/places.js'

const file = (name) => readFileSync('docs/map/' + name + '.gz')
const towns = JSON.parse(gunzipSync(file('cities.json')))
const centres = file('centres.bin'),
  landmarks = file('landmarks.json')
assert.ok(centres.length < 1800000 && landmarks.length < 700000)
const quick = await openDirectory(centres, 'centres')
const full = await openDirectory(file('streets.bin'), 'streets')
const local = await openDirectory(landmarks)
const venues = await openDirectory(file('venues.json'))
const fastCases = [
  'Baker St, London',
  'Princes Street, Edinburgh',
  'Royal Avenue, Belfast',
  'Queen Street, Cardiff',
  'O’Connell Street Upper, Dublin',
  'Corn Street, Bristol',
  'The Shambles, York',
  'Silver Street, Cambridge',
]
for (const q of fastCases) {
  const o = streetQuery(towns, q)
  const first = quick({ ...o, metres: centreRadius(towns, o.centre) })[0]
  assert.ok(first, q)
  assert.deepEqual(first, full(o)[0], q)
  assert.ok(centreRadius(towns, o.centre) > 0)
  assert.equal(streetResults(towns, o, [first])[0].kind, 'street')
}
assert.equal(centreRadius(towns, { lat: 0, lon: 0 }), 0)
for (const q of ['Oxford Stre, London', 'Portobello Road, London']) {
  const o = streetQuery(towns, q)
  assert.ok(full(o).length, q)
  assert.deepEqual(quick({ ...o, metres: centreRadius(towns, o.centre) }), [], q)
}
for (const q of [
  'British Museum, London',
  'Tower of London',
  'Market Place, Durham',
  'National Museum of Scotland, Edinburgh',
]) {
  const first = (await namedPlaces(towns, local, q))[0]
  assert.ok(first, q)
  assert.deepEqual(first, (await namedPlaces(towns, venues, q))[0], q)
}
console.log(
  fastCases.length + ' example streets, museum entrances and public squares agree with the full directories',
)
