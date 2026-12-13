// Manual live check. Only public landmarks or town centres go to ForgeSworn.
// The simulated positions and all the matching stay in this process.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { towns, home } from '../docs/places.js'
import { GuidanceCues, ValhallaEngine } from '../docs/lib/index.js'
import { journeyChoices } from '../docs/choices.js'
import { journeyFor, prepareGuide } from '../docs/guidance.js'

const rows = JSON.parse(gunzipSync(readFileSync('docs/map/cities.json.gz')))
function centre(name) {
  const place = towns(rows, name + ', UK').find((p) => p.name === name + ', GB')
  assert.ok(place, 'Missing town ' + name)
  return place
}
const engine = new ValhallaEngine({
  baseUrl: home + 'api',
  fetch: (url, init) => fetch(url, { ...init, redirect: 'error', credentials: 'omit' }),
})
const routes = []
const alternatives = process.argv.includes('--alternatives')
if (alternatives) {
  const point = ([lat, lon]) => ({ lat, lon })
  const pairs = [
    ['London', [51.51931, -0.1267], [51.50822, -0.07619]],
    ['York', [53.96236, -1.08208], [53.9605, -1.09611]],
    ['Belfast', [54.60814, -5.90984], [54.59644, -5.92951]],
    ['Edinburgh', [55.94869, -3.20043], [55.96529, -3.20886]],
    ['Cardiff', [51.48233, -3.18117], [51.46268, -3.16787]],
    ['Keswick', [54.60308, -3.13299], [54.60394, -3.14193]],
  ]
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
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const counts = { noise, routes: routes.length, arrivals: 0, steps: 0, unseen: 0, repeats: 0, offRoute: 0 }
  for (const route of routes) {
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
        counts.arrivals++
        break
      }
      if (fix.state !== 'following') {
        counts.offRoute++
        continue
      }
      shown.add(fix.step)
      if (guide.nextTurn(fix.step)) shown.add(fix.step + 1)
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
