// Manual, sequential checks on the same public landmarks as check-guidance.
// Count gaps to each requested endpoint. This cannot prove access on foot.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { pairs } from './landmarks.mjs'
import { accessPoints, chooseAccess, selectedPoint } from '../docs/entrances.js'
import { journeyChoices } from '../docs/choices.js'
import { distanceFromCoords } from '../docs/lib/geohash/geodesy.js'
import { ValhallaEngine } from '../docs/lib/index.js'
import { home } from '../docs/places.js'

const rows = JSON.parse(gunzipSync(readFileSync('docs/map/venues.json.gz')))
const engine = new ValhallaEngine({
  baseUrl: home + 'api',
  fetch: (url, init) => fetch(url, { ...init, redirect: 'error', credentials: 'omit' }),
})
function landmark([lat, lon]) {
  const matches = rows.filter(([, , y, x]) => y / 1e5 === lat && x / 1e5 === lon)
  assert.equal(matches.length, 1, 'Expected an exact landmark pin')
  const [[name, , , , entries]] = matches
  const pin = { lat, lon, name }
  const access = accessPoints(pin, entries)
  const chosen = chooseAccess({ ...pin, access })
  // Model an explicit tap on the first listed entrance. Keep the original
  // point where the directory has no choice. Never pick using route scores.
  const first = access ? chooseAccess(chosen, 1) : pin
  return { pin, normal: selectedPoint(chosen), first: selectedPoint(first) }
}
const cases = pairs.map(([city, a, b]) => ({ city, a: landmark(a), b: landmark(b) }))
const variants = ['pin', 'normal', 'first']
const modes = ['walk', 'cycle', 'drive']
const results = []
const endpoints = cases.flatMap(({ a, b }) => [a, b])
console.table(
  endpoints.map(({ pin, normal, first }) => ({
    place: pin.name,
    normal: normal.name === pin.name ? 'Pin' : normal.name.slice(pin.name.length + 3),
    first: first.name === pin.name ? 'Pin' : first.name.slice(pin.name.length + 3),
  })),
)
assert.ok(
  endpoints.some((e) => e.first.name !== e.pin.name),
  'No entrances in this build',
)
let requests = 0
for (const { city, a, b } of cases)
  for (const mode of modes) {
    const seen = new Map()
    for (const variant of variants) {
      const from = a[variant],
        to = b[variant]
      const key = JSON.stringify([from, to])
      if (!seen.has(key)) {
        const route = await engine.computeRoute(from, to, mode)
        requests++
        const [trip] = journeyChoices([route], city, mode)
        assert.ok(trip, city + ' ' + mode + ' ' + variant)
        const line = route.geometry.coordinates
        const gap = (place, [lon, lat]) => distanceFromCoords(place.lat, place.lon, lat, lon)
        seen.set(key, [gap(from, line[0]), gap(to, line.at(-1))])
      }
      results.push({ city, mode, variant, gaps: seen.get(key) })
    }
  }
function count(mode, variant) {
  const rows = results.filter((r) => r.variant === variant && (mode === 'all' || mode === r.mode))
  const gaps = rows.flatMap((row) => row.gaps)
  return {
    mode,
    variant,
    routes: rows.length,
    affected: rows.filter((row) => row.gaps.some((d) => d > 15)).length,
    endsOver15m: gaps.filter((d) => d > 15).length,
    meanMetres: Math.round((gaps.reduce((a, b) => a + b) / gaps.length) * 10) / 10,
    maxMetres: Math.round(Math.max(...gaps)),
  }
}
console.log(requests, 'routing requests')
console.table([...modes, 'all'].flatMap((m) => variants.map((v) => count(m, v))))
