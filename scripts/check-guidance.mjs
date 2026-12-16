// Manual live check against your own service: set SERVICE_URL (such as https://nav.example.org/rendezvous/) and
// SERVICE_KEY. Only public landmarks or town centres are sent.
// The simulated positions and all the matching stay in this process.
import assert from 'node:assert/strict'
import { pairs } from './landmarks.mjs'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { towns } from '../docs/places.js'
import { GuidanceCues, ValhallaEngine } from '../docs/lib/index.js'
import { journeyChoices } from '../docs/choices.js'
import { journeyFor, prepareGuide } from '../docs/guidance.js'

const rows = JSON.parse(gunzipSync(readFileSync('docs/map/cities.json.gz')))
function centre(name) {
  const place = towns(rows, name + ', UK').find((p) => p.name === name + ', GB')
  assert.ok(place, 'Missing town ' + name)
  return place
}
const service = process.env.SERVICE_URL
const key = process.env.SERVICE_KEY
if (!/^https:\/\/[^/?#]+\/([^?#]*\/)?$/.test(service ?? '') || !key) throw Error('Set SERVICE_URL (ending in a slash) and SERVICE_KEY for your own service.')
const engine = new ValhallaEngine({
  baseUrl: service + 'api',
  fetch: (url, init) =>
    fetch(url, { ...init, headers: { ...init?.headers, Authorization: 'Bearer ' + key }, redirect: 'error', credentials: 'omit' }),
})
const routes = []
const extended = process.argv.includes('--extended')
const alternatives = extended || process.argv.includes('--alternatives')
if (alternatives) {
  const point = ([lat, lon]) => ({ lat, lon })
  for (const [city, from, to] of pairs) {
    for (const mode of ['walk', 'drive', 'cycle']) {
      const paths = await engine.computeRoutes(point(from), point(to), mode)
      const options = journeyChoices(paths, city, mode)
      assert.ok(options.length > 0)
      assert.equal(options.length, paths.length, city + ' ' + mode)
      for (const option of options) routes.push(JSON.parse(JSON.stringify(option.journey)))
    }
  }
} else {
  for (const [from, to] of [
    ['Belfast', 'Holywood'],
    ['Conwy', 'Llandudno'],
    ['Harrogate', 'Knaresborough'],
    ['Stirling', 'Bridge of Allan'],
  ]) {
    for (const mode of ['cycle', 'drive', 'walk']) {
      const route = await engine.computeRoute(centre(from), centre(to), mode)
      assert.ok(route.distanceKm > 1 && route.legs.length > 2)
      routes.push(journeyFor(route, to, mode))
    }
  }
}
// Interpolate along the path at one sample per second. Add a reproducible
// offset in a disc, then allow up to five stationary fixes at the destination.
const speed = { walk: 1.4, cycle: 4, drive: 10 }
function replay(noise, seed) {
  const counts = {
    noise,
    routes: routes.length,
    arrivals: 0,
    early: 0,
    steps: 0,
    unseen: 0,
    repeats: 0,
    offRoute: 0,
  }
  for (const route of routes) {
    // A quicker arrival must not change the next route's GPS trace.
    seed = (seed * 48271) % 2147483647
    let state = seed
    const random = () => (state = (state * 16807) % 2147483647) / 2147483647
    const guide = prepareGuide(route)
    const { track } = guide
    const cues = new GuidanceCues(route.mode)
    const shown = new Set(),
      announced = new Set()
    let end = 1,
      last
    const pace = speed[route.mode]
    counts.steps += route.steps.length
    for (let tick = 0; tick <= Math.ceil(track.lengthMetres / pace) + 4; tick++) {
      const metres = Math.min(tick * pace, track.lengthMetres)
      while (track.distanceAt(end) < metres) end++
      const start = track.distanceAt(end - 1)
      const fraction = (metres - start) / (track.distanceAt(end) - start || 1)
      const [lat, lon] = route.path[end - 1].map((v, i) => v + fraction * (route.path[end][i] - v))
      const angle = random() * 2 * Math.PI
      const radius = Math.sqrt(random()) * noise
      const accuracy = Math.max(5, noise)
      const fix = guide.fix(
        lat + (radius * Math.sin(angle)) / 111195,
        lon + (radius * Math.cos(angle)) / (111195 * Math.cos((lat * Math.PI) / 180)),
        accuracy,
      )
      const cue = cues.update({ ...fix, accuracy }, tick * 1000)
      if (fix.state === 'arrived') {
        // Even the largest arrival zone must not end a trip early on a loop.
        if (track.lengthMetres - metres > 16 + accuracy) counts.early++
        counts.arrivals++
        break
      }
      if (fix.state !== 'following') {
        counts.offRoute++
        continue
      }
      shown.add(fix.step)
      const next = guide.nextTurn(fix.step)
      if (next) shown.add(fix.step + 1)
      if (next?.after) shown.add(fix.step + 2)
      // Count returning to a previously announced instruction. Normal advance,
      // near and now cues during the same step are not repetitions.
      if (cue.prompt && last !== fix.step && announced.has(fix.step)) counts.repeats++
      if (cue.prompt) announced.add(fix.step)
      last = fix.step
    }
    counts.unseen += route.steps.length - shown.size
  }
  return counts
}
// Repeat noisy trials on exactly the same paths. The second and subsequent
// passes make no requests. Keep the order and seeds stable for comparisons.
const seeds = alternatives ? [871, 531, 273, 7777, 2, 9999, 54321, 1261, 909, 613] : [871]
if (extended) for (let n = 0; n < 60; n++) seeds.push(n * 397 + 23)
const results = [0, 5, 10].map((noise) => {
  const trials = (noise ? seeds : [seeds[0]]).map((seed) => replay(noise, seed))
  const total = trials[0]
  for (const trial of trials.slice(1)) {
    for (const key of Object.keys(total)) if (key !== 'noise') total[key] += trial[key]
  }
  return total
})
console.table(results)
assert.equal(results[0].arrivals, routes.length)
assert.equal(results[0].offRoute, 0)
assert.ok(
  results.every(({ early }) => early === 0),
  'Unexpected early arrival',
)
