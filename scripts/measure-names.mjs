// Offline retrieval check for every alternate name in the current directory.
// A rounded centre gives regional context without handing the ranker the pin.
// Shared names can produce an exact spelling at the wrong place.
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { createNameIndex } from '../map-kit/names.js'
import { distanceFromCoords } from '../docs/lib/geohash/geodesy.js'

const rows = JSON.parse(gunzipSync(readFileSync('docs/map/venues.json.gz')))
const start = performance.now()
const find = createNameIndex(
  rows,
  (row) => row[0],
  (row) => row[6],
)
const buildMs = Math.round(performance.now() - start)
let first = 0,
  topSix = 0,
  exactLabel = 0
const times = []
for (let i = 0; i < rows.length; i++) {
  const [, , y, x, , , labels] = rows[i]
  if (!labels) continue
  const centreLat = Math.round(y / 10000) / 10
  const centreLon = Math.round(x / 10000) / 10
  const rank = ([, , lat, lon]) => {
    const metres = distanceFromCoords(centreLat, centreLon, lat / 1e5, lon / 1e5)
    return metres <= 25000 ? metres : Infinity
  }
  for (const label of labels) {
    const before = performance.now()
    const hits = find.matches(label, { rank })
    times.push(performance.now() - before)
    if (hits[0]?.exact) exactLabel++
    if (hits[0]?.index === i) first++
    if (hits.some((hit) => hit.index === i)) topSix++
  }
}
if (!times.length) throw Error('No alternate names in directory')
times.sort((a, b) => a - b)
const percentile = (q) => Number(times[Math.floor(times.length * q)].toFixed(2))
console.log({
  total: times.length,
  first,
  topSix,
  exactLabel,
  buildMs,
  medianMs: percentile(0.5),
  p95Ms: percentile(0.95),
})
