// The Rust core must agree with the planner's JavaScript, which stays the
// oracle: journeyFor, prepareGuide and GuidanceCues, spokenTurn, the Traffic
// Wales checks and town search. Run from the repository root.
import assert from 'node:assert/strict'
import { leakedPaths } from './build.mjs'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { loadCore } from '../web/core.js'
import { ValhallaEngine, GuidanceCues } from '../../docs/lib/index.js'
import { journeyFor, prepareGuide } from '../../docs/guidance.js'
import { matchingDrives } from '../../docs/drive.js'
import { alertsNear, loadTraffic, parseBulletin } from '../../docs/traffic-data.js'
import { towns, postcode, fromPack } from '../../docs/places.js'
import { spokenTurn } from '../../docs/voice.js'
import { prepareTrack } from '../../map-kit/index.js'
import { bayDrives, bulletin, castle, senedd } from './fixtures.mjs'

// NAV_WASM checks a fresh build instead of the committed web/core.wasm.
const wasm = process.env.NAV_WASM ? readFileSync(process.env.NAV_WASM) : readFileSync(new URL('../web/core.wasm', import.meta.url))
assert.deepEqual(leakedPaths(wasm), [], 'The Wasm names local build paths; rebuild with build.mjs --wasm')
const core = await loadCore(new Uint8Array(wasm))
const plain = (v) => JSON.parse(JSON.stringify(v))
const close = (a, b, what) => {
  if (a === b) return
  assert.ok(Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b)), what + ': ' + a + ' vs ' + b)
}
let seed = 20261214
const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32)

// 1. Route decoding and the saved journey format.
const { response } = bayDrives()
const from = { lat: castle.lat, lon: castle.lon }
const to = { lat: senedd.lat, lon: senedd.lon }
async function jsRoutes(body, origin, destination, mode) {
  const engine = new ValhallaEngine({ baseUrl: 'https://router.invalid', fetch: async () => Response.json(body) })
  return engine.computeRoutes(origin, destination, mode)
}
const journeys = []
for (const [label, body, request, avoid] of [
  ['two drives', response, { from, to, mode: 'drive', alternates: true }],
  ['toll-free drive', matchingDrives(response, ['tolls']), { from, to, mode: 'drive', alternates: true, avoid: ['tolls'] }, ['tolls']],
  ['walk with a start gap', response, { from: { lat: 51.4831, lon: -3.1822 }, to, mode: 'walk', alternates: true }],
]) {
  const routes = await jsRoutes(body, request.from, request.to, request.mode)
  const plan = core.plan(request, JSON.stringify(response))
  const summary = plan.summary()
  assert.equal(summary.length, routes.length, label)
  routes.forEach((route, i) => {
    if (avoid) route.avoid = avoid
    const expected = plain(journeyFor(route, 'Senedd', request.mode))
    const actual = plan.journey(i, 'Senedd')
    assert.deepEqual(actual, expected, label + ' journey ' + i)
    close(summary[i].seconds / 60, route.durationMinutes, label + ' minutes')
    close(summary[i].metres / 1000, route.distanceKm, label + ' km')
    journeys.push(expected)
  })
  plan.free()
}
assert.ok(journeys.some((j) => j.startGap > 0), 'Expected a start gap case')
console.log(journeys.length, 'journeys match journeyFor')

// 2. Following: replay noisy fixes through both implementations.
function fixes(path) {
  const track = prepareTrack(path)
  const out = []
  let m = 0,
    t = 1_800_000_000_000
  while (m < track.lengthMetres + 30) {
    const roll = random()
    let accuracy = 3 + random() * 25
    if (roll < 0.04) accuracy = 55 + random() * 40 // too vague to use
    let [lat, lon] = track.pointAt(Math.min(m, track.lengthMetres))
    const jitter = (accuracy * 0.6) / 111_320
    lat += (random() - 0.5) * jitter
    lon += ((random() - 0.5) * jitter) / Math.cos((lat * Math.PI) / 180)
    if (roll > 0.96) lon += 300 / 70_000 // a wrong turn
    if (roll > 0.985) {
      // A sustained detour long enough to report.
      for (let k = 0; k < 6; k++) out.push([lat, lon + (k * 20) / 70_000, 8, (t += 1000)])
    }
    out.push([lat, lon, accuracy, t])
    t += 1000
    m += roll > 0.93 && roll <= 0.96 ? -40 : 4 + random() * 18 // occasional reversal
  }
  // Finish with steady fixes on the destination.
  const end = path.at(-1)
  for (let i = 0; i < 3; i++) out.push([end[0], end[1], 4, (t += 1000)])
  return out
}
let fixCount = 0,
  arrivals = 0,
  deviations = 0
for (const journey of journeys) {
  for (let run = 0; run < 6; run++) {
    const js = prepareGuide(journey)
    const cues = new GuidanceCues(journey.mode)
    const rust = core.guide(journey)
    const info = rust.info()
    close(info.metres, js.track.lengthMetres, 'length')
    const last = journey.steps.length - 1
    for (const [lat, lon, accuracy, time] of fixes(journey.path)) {
      const update = js.fix(lat, lon, accuracy)
      const cue = update.state === 'uncertain' ? cues.update({ state: 'uncertain' }) : cues.update({ ...update, accuracy }, time)
      const got = rust.fix(lat, lon, accuracy, time)
      const where = journey.mode + ' run ' + run + ' fix ' + fixCount
      assert.equal(got.state, update.state, where)
      assert.equal(got.prompt ?? null, cue.prompt, where + ' prompt')
      assert.equal(got.deviation ?? false, cue.deviation, where + ' deviation')
      if (update.state === 'away') {
        close(got.offset, update.offset, where + ' offset')
        assert.equal(got.direction, update.direction, where)
        deviations += cue.deviation
      }
      if (update.state === 'following' || update.state === 'arrived') {
        assert.equal(got.step, update.step, where + ' step')
        close(got.until, update.until, where + ' until')
        close(got.minutes, update.minutes, where + ' minutes')
        close(got.remaining, update.remaining, where + ' remaining')
        close(got.offset, update.pos.offsetMetres, where + ' snap')
        if (update.confirmed) close(got.progress, update.confirmed.metres, where + ' progress')
        const step = journey.steps[update.step]
        const ahead = update.step > 0 || update.until > 0 ? update.until : undefined
        const next = ahead === undefined ? null : js.nextTurn(update.step)
        assert.equal(got.speech, spokenTurn(step.speech || step.text, ahead, update.step === last, next), where + ' speech')
        arrivals += update.state === 'arrived'
      }
      fixCount++
    }
    rust.free()
  }
}
assert.ok(arrivals > 0 && deviations > 0, 'Replays must cover arrival and deviation: ' + arrivals + ', ' + deviations)
console.log(fixCount, 'fixes agree with prepareGuide, GuidanceCues and spokenTurn;', arrivals, 'arrivals,', deviations, 'deviations')

// 3. Traffic Wales snapshots: acceptance and matching.
const now = 1_800_000_000_000
const plan = core.plan({ from, to, mode: 'drive', alternates: true }, JSON.stringify(response))
const tracks = journeys.slice(0, 2).map((j) => prepareTrack(j.path))
const report = { lat: 52, lon: -3.5, kind: 'works', title: 'Test', times: '' }
const cases = [
  ['current', bulletin(now - 60000), true],
  ['empty feed', bulletin(now - 60000, []), true],
  ['expired', bulletin(now - 20 * 60000), false],
  ['from the future', bulletin(now + 120001), false],
  ['other credit', { ...bulletin(now), credit: 'Someone else' }, false],
  ['outside Wales', bulletin(now, [{ ...report, lat: 55 }]), false],
  ['unknown kind', bulletin(now, [{ ...report, kind: 'rumour' }]), false],
  ['blank title', bulletin(now, [{ ...report, title: '  ' }]), false],
  ['long times', bulletin(now, [{ ...report, times: 'x'.repeat(41) }]), false],
  ['too many', bulletin(now, Array(1001).fill(report)), false],
  ['fractional time', bulletin(now - 0.5), false],
  ['version 2', { ...bulletin(now), version: 2 }, false],
]
// The planner reads snapshots through Traffic Kit, whose own contract is
// held by the hand-written vectors in traffic-kit/vectors.json. What stays
// independent here is the matching: Map Kit's JavaScript track against the
// core's Rust one.
await loadTraffic(readFileSync(new URL('../../docs/traffic-kit/traffic.wasm', import.meta.url)))
for (const [label, data, ok] of cases) {
  let expected
  try {
    expected = parseBulletin(plain(data), now)
  } catch {
    expected = null
  }
  assert.equal(!!expected, ok, 'oracle ' + label)
  let actual
  try {
    actual = plan.traffic(JSON.stringify(data), now)
  } catch {
    actual = null
  }
  assert.equal(!!actual, ok, label)
  if (!ok) continue
  tracks.forEach((track, i) => {
    const hits = alertsNear(track, expected)
    assert.equal(actual.routes[i].length, hits.length, label + ' route ' + i)
    hits.forEach((hit, k) => {
      close(actual.routes[i][k].metres, hit.metres, label + ' metres')
      close(actual.routes[i][k].offset, hit.offsetMetres, label + ' offset')
      assert.equal(actual.routes[i][k].title, hit.report.title)
    })
  })
}
const matched = plan.traffic(JSON.stringify(bulletin(now - 60000)), now)
assert.deepEqual(
  matched.routes.map((r) => r.length),
  [1, 0],
  'The fixture report lies beside the first drive only',
)
plan.free()
console.log(cases.length, 'traffic snapshots agree with the planner, matched by Map Kit in JavaScript')

// 4. Local place search.
const rows = JSON.parse(gunzipSync(readFileSync(new URL('../../docs/map/cities.json.gz', import.meta.url))))
const directory = core.towns(JSON.stringify(rows))
const queries = [
  'Cardiff', 'cardiff, uk', 'Cardiff,GB', 'Newport', 'newport, wales', 'St Davids', 'Saint Ives', 'St. Albans',
  'Llandudno', 'Ystrad', 'Abergavenny', 'Bogota', 'Zurich', 'Zürich', 'Cork, IE', 'Derry', 'York', 'Lond',
  'London, England', 'Ab', 'a', 'Glasgow scotland', 'Belfast, Northern Ireland', 'Richmond', 'Paris, fr', 'Ēre',
]
for (const q of queries) {
  const expected = plain(towns(rows, q))
  const actual = directory.search(q)
  assert.deepEqual(actual, expected, q)
}
directory.free()
const pack = [['CF10 3NP', 'Cardiff', 51.4816, -3.1791], ['CF10 1AA', 'Cardiff', 51.48, -3.17]]
for (const q of ['CF10 3NP', 'cf103np', 'SW1A 0AA', 'M1 1AE', 'B33 8TH', 'CF10', 'Cardiff', ' ec1a 1bb ', 'W1 1AA', 'AB1C 1AA']) {
  assert.equal(core.postcodeArea(q), postcode(q), q)
  if (postcode(q)) assert.deepEqual(core.postcodeMatch(JSON.stringify(pack), q), fromPack(pack, q), q)
}
console.log(queries.length, 'town searches and postcode checks agree with the planner')
