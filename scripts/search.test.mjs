import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { distanceFromCoords } from '../docs/lib/geohash/core.js'
import { OfflineEngine, assessVenues } from '../docs/lib/index.js'
import { assessPlaces, priorityWinners, withinRadius, roadCandidates } from '../docs/shortlist.js'

const small = [
  ['Edge south', 'cafe', 5099000, 0],
  ['Inside', 'cafe', 5099200, 0],
  ['Corner', 'cafe', 5099200, 1200],
  ['Wrong type', 'pub', 5100000, 0],
  ['East', 'cafe', 5100000, 1300],
  ['North', 'cafe', 5101000, 0],
]
const centre = { lat: 51, lon: 0 }
assert.deepEqual(
  withinRadius(small, centre, ['cafe'], 1000).map((p) => p.name),
  ['Inside', 'East'],
)
assert.deepEqual(withinRadius([], centre, ['cafe'], 1000), [])
const data = JSON.parse(gunzipSync(readFileSync('docs/map/venues.json.gz')))
assert.ok(
  data.length > 250000 &&
    data.every(
      ([name, type, y, x], i) =>
        name &&
        type &&
        y >= 4950000 &&
        y <= 6110000 &&
        x >= -1080000 &&
        x <= 210000 &&
        (!i || data[i - 1][2] <= y),
    ),
)
for (const [lat, lon, metres] of [
  [51.515, -0.132, 2000],
  [53.342, -6.266, 10000],
  [57.15, -2.1, 25000],
]) {
  const hits = withinRadius(data, { lat, lon }, ['cafe'], metres)
  assert.ok(hits.length > 20)
  assert.deepEqual(
    hits.map(({ name, venueType, lat, lon }) => ({ name, venueType, lat, lon })),
    data
      .filter(([, kind, y, x]) => kind === 'cafe' && distanceFromCoords(lat, lon, y / 1e5, x / 1e5) <= metres)
      .map(([name, venueType, y, x]) => ({ name, venueType, lat: y / 1e5, lon: x / 1e5 })),
  )
}
// Five neighbouring cafés must not crowd a different street out of the comparison.
const venues = Array.from({ length: 50 }, (_, i) => ({ name: String(i), lat: 51, lon: i / 1e5 }))
const other = { name: 'Across the bridge', lat: 51.003, lon: 0 }
const list = [...venues, other]
const selected = roadCandidates(list, 25)
assert.equal(new Set(selected).size, 25)
assert.deepEqual(selected.slice(0, 5), list.slice(0, 5))
assert.ok(selected.includes(other))
assert.deepEqual(roadCandidates(list, 5), list.slice(0, 5))
assert.deepEqual(roadCandidates(list.slice(0, 3), 25), list.slice(0, 3))
console.log('Venue pack, exact radius, category and broader road selection passed')

const priorities = ['min_total', 'min_max', 'min_variance']
const engine = new OfflineEngine()
for (const maxTimeMinutes of [1, 12, 120]) {
  for (const uncertainty of ['centre', 'upper']) {
    const participants = [
      { label: 'A', geohash: 'gcpvj0', mode: 'walk', weight: 2, maxTimeMinutes },
      { label: 'B', lat: 51.514, lon: -0.129, mode: 'cycle', maxTimeMinutes },
    ]
    const choices = withinRadius(data, { lat: 51.514, lon: -0.129 }, ['cafe'], 800)
    const options = { participants, uncertainty }
    const results = await assessPlaces(engine, choices, options)
    const preview = priorityWinners(results, participants, priorities)
    for (const fairness of priorities) {
      const [best] = await assessVenues(engine, choices, { ...options, fairness })
      assert.equal(preview[fairness].venue, best.venue)
      assert.equal(preview[fairness].score, best.score)
    }
  }
}
console.log('Exact priority previews match the SDK for weights, limits and approximate starts')

import { openDirectory } from '../docs/directory.js'
import { namedPlaces } from '../docs/lookup.js'
const cities = JSON.parse(gunzipSync(readFileSync('docs/map/cities.json.gz')))
const search = await openDirectory(readFileSync('docs/map/venues.json.gz'))
for (const query of ['British Museum, London', 'British Museum London', 'The British Museum']) {
  const result = (await namedPlaces(cities, search, query))[0]
  assert.equal(result?.name, 'British Museum', query)
  assert.equal(result.lat, 51.51931)
}
assert.equal((await namedPlaces(cities, search, 'Tower of London'))[0]?.venueType, 'attraction')
assert.equal((await namedPlaces(cities, search, 'Edinburgh Castle, Edinburgh'))[0]?.name, 'Edinburgh Castle')
assert.deepEqual(await namedPlaces(cities, search, 'British Museum, Lond'), [])
assert.deepEqual(await namedPlaces(cities, search, 'British Museum, Glasgow'), [])
assert.deepEqual(await namedPlaces(cities, search, 'SW1A 0AA'), [])
console.log('Local search by landmark, town suffix, area restriction and postcode exclusion passed')

// A main entrance is a distinct point. The search result stays at the venue
// so filtering by town and range continues to work for large sites.
import { accessPoints, chooseAccess, selectedPoint, venueOutline } from '../docs/entrances.js'
const doors = [
  [5100100, -10000, 'main'],
  [5100000, -10050, 'entrance'],
  [5100000, -10050, 'entrance'],
  [5100400, -10050, 'private'],
  [5300000, -10050, 'main'],
  ['5100100', -10050, 'main'],
  null,
]
const lookup = await openDirectory(
  new TextEncoder().encode(
    JSON.stringify([
      ['City Hall', 'museum', 5100000, -10000, doors, 'A?GF'],
      [
        'City Gallery',
        'museum',
        5100000,
        -10000,
        [
          [5100000, -10060, 'main'],
          [5100050, -10000, 'main'],
        ],
      ],
      ['City Park', 'park', 5100000, -10000, [[5100000, -10060, 'gate']]],
      ['City Cafe', 'cafe', 5100000, -10000],
    ]),
  ),
)
const place = async (query) => (await lookup({ query }))[0]
const nearby = await lookup({ centre: { lat: 51, lon: -0.1 }, types: ['museum'], metres: 500 })
assert.deepEqual(nearby[0].entries, doors)
const hall = await place('City Hall')
assert.equal(hall.lat, 51)
assert.equal(nearby[0].outline, 'A?GF')
assert.deepEqual(venueOutline(chooseAccess(hall)), [
  [
    [51, -0.1],
    [50.99996, -0.09998],
  ],
])
assert.deepEqual(venueOutline({ ...hall, outline: 'A' }), [])
assert.deepEqual(venueOutline({ ...hall, outline: 'A?'.repeat(4097) }), [])
const entered = chooseAccess(hall)
assert.equal(entered.lat, 51.001)
assert.equal(entered.access.length, 3)
assert.match(entered.access[1].label, /Main entrance.*111 m N$/)
assert.match(entered.access[2].label, /Entrance.*35 m W$/)
assert.equal(chooseAccess(entered, 0).lat, 51)
assert.equal(chooseAccess(entered, 2).lon, -0.1005)
assert.equal(selectedPoint(chooseAccess(entered, 2)).name, 'City Hall · Entrance · 35 m W of pin')
const long = selectedPoint({ ...entered, name: 'x'.repeat(100) })
assert.equal(long.name.length, 100)
assert.ok(long.name.endsWith(' · Main entrance'))
assert.deepEqual(selectedPoint(entered), { name: 'City Hall · Main entrance', lat: 51.001, lon: -0.1 })
assert.deepEqual(selectedPoint(chooseAccess(entered, 0)), { name: 'City Hall', lat: 51, lon: -0.1 })
assert.equal(chooseAccess(await place('City Gallery')).entry, 0)
assert.equal(chooseAccess(await place('City Park')).entry, 0)
assert.equal(chooseAccess(await place('City Cafe')).access, undefined)
assert.equal(chooseAccess({ name: 'My location', personal: true }).personal, true)
console.log('Local entrance choices, original pin and explicit point export passed')

// Exercise the full published directory, including the compact paths generated
// on the build host. A transient OSM identifier must never become an option.
let venuesWithDoors = 0,
  entryCount = 0,
  outlineCount = 0,
  alternateNames = 0
for (const row of data) {
  if (row.length === 4) continue
  assert.ok(row.length === 5 || row.length === 6 || row.length === 7)
  const [name, , y, x, entries, outline, aliases] = row
  if (row.length === 7) {
    assert.ok(Array.isArray(aliases) && aliases.length >= 1 && aliases.length <= 8)
    assert.ok(
      aliases.every((alias) => typeof alias === 'string' && alias.length >= 2 && !/[:#@<>]/.test(alias)),
    )
    alternateNames += aliases.length
    if (entries === null) {
      assert.equal(outline, null)
      continue
    }
  }
  const pin = { name, lat: y / 1e5, lon: x / 1e5 }
  const access = accessPoints(pin, entries)
  assert.ok(access && access.length === entries.length + 1)
  assert.ok(entries.every((entry) => entry.length === 3))
  venuesWithDoors++
  entryCount += entries.length
  if (row.length === 6 || (row.length === 7 && outline !== null)) {
    const lines = venueOutline({ ...pin, access, outline })
    assert.ok(lines.length)
    outlineCount++
  }
}
console.log(
  data.length,
  'places,',
  venuesWithDoors,
  'with',
  entryCount,
  'entrances and',
  outlineCount,
  'outlines and',
  alternateNames,
  'alternate names',
)

assert.ok(alternateNames > 10000)
const market = (await namedPlaces(cities, search, 'Market Place, Durham'))[0]
assert.equal(market.name, 'Market Place')
assert.equal(market.venueType, 'pedestrian_area')
assert.ok(distanceFromCoords(market.lat, market.lon, 54.777, -1.576) < 400)
assert.ok(data.filter((row) => row[1] === 'square' || row[1] === 'pedestrian_area').length > 1000)
console.log('Named squares and pedestrian areas can be found locally')
