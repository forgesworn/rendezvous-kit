// Maintenance check on the routing host. Only the local graph receives points.
// Use fixed origins, then select the nearest qualifying venues before routing.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { gunzipSync } from 'node:zlib'
import { ValhallaEngine } from '../docs/lib/index.js'
import { distanceFromCoords } from '../docs/lib/geohash/geodesy.js'
import { accessPoints, chooseAccess } from '../docs/entrances.js'
import { journeyChoices } from '../docs/choices.js'
import { walkingRequest, checkedWalk, prepareWalk } from '../docs/approach.js'
import { pairs } from '../scripts/landmarks.mjs'
import { routeRequest } from './limits.mjs'

const rows = JSON.parse(gunzipSync(readFileSync(process.argv[2] || 'docs/map/venues.json.gz')))
const categories = new Set([
  'museum',
  'attraction',
  'library',
  'park',
  'garden',
  'station',
  'theatre',
  'cinema',
  'community_centre',
  'sports_centre',
])
const samples = []
for (const [city, [lat, lon]] of pairs) {
  const nearby = []
  for (const [, type, y, x, entries] of rows) {
    if (!entries || !categories.has(type) || Math.abs(y / 1e5 - lat) > 0.23) continue
    const pin = { lat: y / 1e5, lon: x / 1e5 }
    const distance = distanceFromCoords(lat, lon, pin.lat, pin.lon)
    if (distance < 250 || distance > 25000) continue
    const door = chooseAccess({ ...pin, access: accessPoints(pin, entries) })
    if (door.entry) nearby.push({ pin, door, distance })
  }
  const distinct = new Set()
  const selected = nearby
    .sort((a, b) => a.distance - b.distance)
    .filter(({ door }) => {
      const key = door.lat + ',' + door.lon
      if (distinct.has(key)) return false
      distinct.add(key)
      return true
    })
    .slice(0, 20)
  console.log(city, selected.length)
  for (const item of selected) samples.push({ ...item, start: { lat, lon } })
}
assert.ok(samples.length, 'Expected mapped main entrances')
const local = 'http://127.0.0.1:18572'
const engine = new ValhallaEngine({
  baseUrl: local,
  async fetch(url, init) {
    assert.equal(url, local + '/route')
    const body = routeRequest('route', JSON.parse(init.body))
    return fetch(url, { ...init, body: JSON.stringify(body), redirect: 'error', credentials: 'omit' })
  },
})
async function findRoute(from, to, mode) {
  await delay(250)
  try {
    const route = await engine.computeRoute(from, to, mode)
    if (!journeyChoices([route], 'Destination', mode).length) return null
    return route
  } catch (error) {
    if (error.status === 400 || error.status === 422) return null
    throw error
  }
}
async function gap(from, to, mode) {
  const route = await findRoute(from, to, mode)
  if (!route) return null
  const [x, y] = route.geometry.coordinates.at(-1)
  return distanceFromCoords(to.lat, to.lon, y, x)
}

async function checkWalks(mode, first) {
  const key = first ? 'firstWalk' : 'walk'
  const row = {
    mode,
    attempts: samples.length,
    failed: 0,
    short: 0,
    connected: 0,
    unresolved: 0,
    longestWalkMetres: 0,
  }
  for (const { start, door } of samples) {
    const route = first ? await findRoute(door, start, mode) : await findRoute(start, door, mode)
    if (!route) {
      row.failed++
      continue
    }
    const [{ journey }] = journeyChoices([route], 'Destination', mode)
    const request = walkingRequest(journey, door, key)
    if (!request) {
      assert.equal(first ? journey.startGap : journey.endGap, undefined)
      continue
    }
    row.short++
    const path = await findRoute(request.from, request.to, 'walk')
    if (!path) continue
    const [choice] = journeyChoices([path], journey.name, 'walk')
    if (choice.gaps.some(Boolean) || choice.ferry) continue
    const walk = checkedWalk(journey, door, path, key)
    const restored = prepareWalk(JSON.parse(JSON.stringify({ ...journey, [key]: walk })), key)
    const finish = walk.path.at(-1)
    restored.fix(...finish, 5)
    assert.equal(restored.fix(...finish, 5).state, 'arrived')
    row.connected++
    row.longestWalkMetres = Math.max(row.longestWalkMetres, Math.round(walk.distanceKm * 1000))
  }
  row.unresolved = row.short - row.connected
  return row
}
const stats = []
for (const mode of ['walk', 'cycle', 'drive']) {
  const first = process.argv.includes('--first-walks')
  if (first || process.argv.includes('--walks')) {
    if (mode !== 'walk') stats.push(await checkWalks(mode, first))
    continue
  }
  const row = {
    mode,
    attempts: samples.length,
    pinFailed: 0,
    doorFailed: 0,
    paired: 0,
    pinOver15: 0,
    doorOver15: 0,
    improved: 0,
    worse: 0,
    pinMean: 0,
    doorMean: 0,
  }
  for (const { start, pin, door } of samples) {
    const before = await gap(start, pin, mode)
    const after = await gap(start, door, mode)
    if (before === null) row.pinFailed++
    if (after === null) row.doorFailed++
    if (before === null || after === null) continue
    row.paired++
    row.pinMean += before
    row.doorMean += after
    if (before > 15) row.pinOver15++
    if (after > 15) row.doorOver15++
    if (before > 15 && after <= 15) row.improved++
    if (before <= 15 && after > 15) row.worse++
  }
  assert.ok(row.paired)
  for (const key of ['pinMean', 'doorMean']) row[key] = Number((row[key] / row.paired).toFixed(1))
  stats.push(row)
}
console.table(stats)
