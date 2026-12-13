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
    hits,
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
