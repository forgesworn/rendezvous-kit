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
// Include galleries, markets, stadiums and music venues with their mapped entrances.
assert.ok(centres.length < 1800000 && landmarks.length < 750000)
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
// Never substitute a garden, station or other nearby namesake for the intended destination.
for (const [name, type] of [
  ['Tate Modern', 'gallery'],
  ['Borough Market', 'marketplace'],
]) {
  for (const query of [name, name + ', London']) {
    const [first] = await namedPlaces(towns, local, query)
    assert.equal(first?.name, name, query)
    assert.equal(first.venueType, type)
    assert.ok(first.access?.length > 1)
    assert.deepEqual(first, (await namedPlaces(towns, venues, query))[0])
  }
}
// A station often carries just its town or neighbourhood name in the map.
for (const [query, name] of [
  ['Leeds Station, Leeds', 'Leeds'],
  ['Leeds railway station', 'Leeds'],
  ['Leeds TRAIN Station', 'Leeds'],
  ['Manchester Piccadilly Station, Manchester', 'Manchester Piccadilly'],
  ['Bristol Temple Meads Station, Bristol', 'Bristol Temple Meads'],
]) {
  const [first] = await namedPlaces(towns, local, query)
  assert.equal(first?.name, name, query)
  assert.equal(first.venueType, 'station')
  assert.deepEqual(first, (await namedPlaces(towns, venues, query))[0])
}
assert.ok(!(await namedPlaces(towns, local, 'Leeds Station, Edinburgh')).some((r) => r.name === 'Leeds'))
const stations = await openDirectory(
  new TextEncoder().encode(
    JSON.stringify([
      ...Array.from({ length: 8 }, () => ['Harbour', 'cafe', 5100100, -10000]),
      ['Harbour', 'bus_station', 5100101, -10000],
      ['Harbour', 'railway_station', 5100102, -10000],
      ['Bay City Bus Station', 'bus_station', 5100102, -10000],
      ['Bay', 'station', 5100102, -10000, null, null, ['Bay Railway Station']],
      ['Civic Station', 'museum', 5100103, -10000],
      ['Civic', 'station', 5100104, -10000],
      ['West', 'station', 5100105, -10000],
      ['Harbour Street', 'station', 5100106, -10000],
    ]),
  ),
)
assert.deepEqual(
  stations({ query: 'Harbour Station' }).map((p) => p.venueType),
  ['railway_station'],
)
assert.deepEqual(
  stations({ query: 'Harbour Bus Station' }).map((p) => p.venueType),
  ['bus_station'],
)
assert.deepEqual(
  stations({ query: 'Bay Station' }).map((p) => p.name),
  ['Bay', 'Bay City Bus Station'],
)
assert.equal(stations({ query: 'Civic Station' })[0].venueType, 'museum')
assert.deepEqual(stations({ query: 'Harb Station' }), [])
assert.deepEqual(stations({ query: 'West Bus Station' }), [])
assert.deepEqual(stations({ query: 'West Station Road' }), [])
console.log(
  fastCases.length + ' example streets, museum entrances and public squares agree with the full directories',
)

for (const [query, name, kind] of [
  ['Brighton Palace Pier, Brighton', 'Brighton Pier', 'attraction'],
  ['Brighton Marine Palace and Pier, Brighton', 'Brighton Pier', 'attraction'],
  ['Angel of the North, Gateshead', 'Angel of the North', 'statue'],
]) {
  const [hit] = await namedPlaces(towns, local, query)
  assert.equal(hit?.name, name, query)
  assert.equal(hit.venueType, kind)
  assert.deepEqual(hit, (await namedPlaces(towns, venues, query))[0])
  if (kind === 'attraction') {
    assert.match(hit.hint, /Pier/)
    assert.equal(hit.lat, 50.8168)
    assert.equal(hit.lon, -0.13682)
  } else assert.ok(hit.lat > 54.91 && hit.lat < 54.92 && hit.lon < -1.58 && hit.lon > -1.6)
}
assert.deepEqual(await namedPlaces(towns, local, 'Brighton Palace Pier, Leeds'), [])
