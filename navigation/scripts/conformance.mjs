// The Rust core must agree with the planner's JavaScript, which stays the
// oracle: journeyFor, prepareGuide and GuidanceCues, spokenTurn, the Traffic
// Wales checks, town search and trips with stops. Run from the repository root.
import assert from 'node:assert/strict'
import { leakedPaths } from './build.mjs'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { loadCore } from '../web/core.js'
import { ValhallaEngine, GuidanceCues } from '../../docs/lib/index.js'
import { accessNote, journeyFor, prepareGuide, roadEnd } from '../../docs/guidance.js'
import { checkedWalk, prepareWalk, remainingGaps, walkingKm, walkingMinutes, walkingNotes, walkingRequest, walkTime } from '../../docs/approach.js'
import { matchingDrives } from '../../docs/drive.js'
import { combineParts, legTimes } from '../../docs/stops.js'
import { arrivalPlan } from '../../docs/arrival.js'
import { schedule } from '../../docs/lib/itinerary-kit.js'
import { journeyChoices } from '../../docs/choices.js'
import { alertsNear, loadTraffic, parseBulletin } from '../../docs/traffic-data.js'
import { towns, postcode, fromPack, centreRadius } from '../../docs/places.js'
import { openDirectory } from '../../docs/directory.js'
import { namedPlaces, streetQuery, streetResults } from '../../docs/lookup.js'
import { chooseAccess, selectedPoint } from '../../docs/entrances.js'
import { foldName } from '../../docs/map/names.js'
import { distanceFromCoords } from '../../docs/lib/geohash/geodesy.js'
import { spokenTurn } from '../../docs/voice.js'
import { diagram, preferred } from '../../docs/lanes.js'
import { prepareTrack } from '../../map-kit/index.js'
import { bayDrives, bayLanes, bayWalks, bulletin, castle, senedd, trip } from './fixtures.mjs'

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
const laned = bayLanes().response
for (const [label, body, request, avoid, raw = response] of [
  ['two drives', response, { from, to, mode: 'drive', alternates: true }],
  ['a drive with lane diagrams', laned, { from, to, mode: 'drive', alternates: true }, undefined, laned],
  ['a walk ignores lane diagrams', laned, { from, to, mode: 'walk', alternates: true }, undefined, laned],
  ['toll-free drive', matchingDrives(response, ['tolls']), { from, to, mode: 'drive', alternates: true, avoid: ['tolls'] }, ['tolls']],
  ['walk with a start gap', response, { from: { lat: 51.4831, lon: -3.1822 }, to, mode: 'walk', alternates: true }],
]) {
  const routes = await jsRoutes(body, request.from, request.to, request.mode)
  const plan = core.plan(request, JSON.stringify(raw))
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
const withLanes = journeys.find((j) => j.laneGuidance)
assert.deepEqual(withLanes?.laneGuidance.map((j) => j.index), [11, 56, 69, 93], 'Four diagrams kept: one off the shape and one with a doubtful lane dropped')
assert.ok(!journeys.some((j) => j.mode === 'walk' && j.laneGuidance), 'A walk keeps no lane diagrams')
console.log(journeys.length, 'journeys match journeyFor')

// 1b. First and final walks (docs/approach.js): the request between the
// plan's own pin and the road's end, the check of the router's answer, the
// saved journey, and the recheck on restore, which has no pin.
const walks = bayWalks()
const walkRoute = async (body, request) =>
  new ValhallaEngine({ baseUrl: 'https://router.invalid', fetch: async () => Response.json(body) }).computeRoute(request.from, request.to, 'walk')
const pins = { firstWalk: walks.request.from, walk: walks.request.to }
const roads = (await jsRoutes(walks.response, walks.request.from, walks.request.to, 'drive')).map((r) => plain(journeyFor(r, 'Senedd', 'drive')))
const walkPlan = () => core.plan(walks.request, JSON.stringify(walks.response))
{
  const plan = walkPlan()
  roads.forEach((road, i) => {
    for (const key of ['firstWalk', 'walk']) {
      const got = plan.walkRequest(i, key)
      assert.deepEqual({ from: got.from, to: got.to }, walkingRequest(road, pins[key], key), 'walk request ' + key + ' ' + i)
      assert.equal(got.mode, 'walk')
    }
    const summary = plan.summary()[i]
    assert.ok(summary.checkFirstWalk && summary.checkWalk, 'Both walks can be checked')
    assert.deepEqual(summary.gaps, remainingGaps(road, [road.startGap, road.endGap]))
  })
  plan.free()
  // A walk-mode plan, or a drive whose ends meet its pins, offers none.
  for (const [request, response] of [
    [{ ...walks.request, mode: 'walk' }, walks.response],
    [{ from, to, mode: 'drive' }, bayDrives().response],
  ]) {
    const other = core.plan(request, JSON.stringify(response))
    assert.throws(() => other.walkRequest(0, 'walk'), /No walk to check/)
    assert.throws(() => other.walkRequest(0, 'road'), /No walk to check/)
    other.free()
  }
}
// The router's answer is accepted only as checkedWalk accepts it.
const shifted = (path, end, metres) => {
  const copy = path.map((p) => [...p])
  const i = end === 'first' ? 0 : copy.length - 1
  copy[i] = [copy[i][0] - metres / 111_320, copy[i][1]]
  return copy
}
const walkTurns = [
  { type: 1, text: 'Walk south on the footway.' },
  { type: 10, text: 'Turn right onto the footway.' },
  { type: 4, text: 'You have arrived at your destination.' },
]
const variants = (key) => {
  const base = walks[key].response
  const corners = key === 'firstWalk'
    ? [[pins.firstWalk.lat, pins.firstWalk.lon], [51.4824, -3.1822], walks.paths[0][0]]
    : [walks.paths[0].at(-1), [51.4636, -3.1634], [pins.walk.lat, pins.walk.lon]]
  const remade = (c) => ({ trip: trip(c, walkTurns, { speed: 1.4 }).trip })
  const patch = (f) => {
    const copy = structuredClone(base)
    f(copy.trip)
    return copy
  }
  return [
    ['as sent', base],
    ['road end 12 m off', remade(shifted(corners, key === 'firstWalk' ? 'last' : 'first', 12))],
    ['road end 30 m off', remade(shifted(corners, key === 'firstWalk' ? 'last' : 'first', 30))],
    ['pin end 14 m off', remade(shifted(corners, key === 'firstWalk' ? 'first' : 'last', 14))],
    ['pin end 30 m off', remade(shifted(corners, key === 'firstWalk' ? 'first' : 'last', 30))],
    ['reversed', remade(corners.toReversed())],
    ['zero length', patch((t) => (t.summary.length = 0))],
    ['zero time', patch((t) => (t.summary.time = 0))],
    ['a ferry', patch((t) => (t.legs[0].maneuvers[1].ferry = true))],
    ['no start', patch((t) => t.legs[0].maneuvers.shift())],
    ['no shape', patch((t) => (t.legs[0].shape = ''))],
  ]
}
let walkChecks = 0
for (const key of ['firstWalk', 'walk']) {
  for (const [label, body] of variants(key)) {
    const road = roads[0]
    const request = walkingRequest(road, pins[key], key)
    let expected
    try {
      expected = checkedWalk(road, pins[key], await walkRoute(body, request), key)
    } catch {
      expected = undefined
    }
    const plan = walkPlan()
    let summary
    try {
      summary = plan.walk(0, key, JSON.stringify(body))
    } catch {
      summary = undefined
    }
    assert.equal(!!summary, !!expected, key + ' ' + label + ': accepted by one only')
    if (expected) {
      assert.deepEqual(plan.journey(0, 'Senedd'), plain({ ...road, [key]: expected }), key + ' ' + label)
      assert.equal(summary[0].walks, walkingNotes({ [key]: expected }))
      assert.ok(!summary[0][key === 'firstWalk' ? 'checkFirstWalk' : 'checkWalk'], 'A checked walk is not offered again')
      assert.throws(() => plan.walk(0, key, JSON.stringify(body)), /No walk requested/)
    }
    plan.free()
    walkChecks++
  }
}
const expectedWalks = {}
for (const key of ['firstWalk', 'walk'])
  expectedWalks[key] = plain(checkedWalk(roads[0], pins[key], await walkRoute(walks[key].response, walkingRequest(roads[0], pins[key], key)), key))
const saved = plain({ ...roads[0], ...expectedWalks })
{
  const plan = walkPlan()
  plan.walk(0, 'walk', JSON.stringify(walks.walk.response))
  const summary = plan.walk(0, 'firstWalk', JSON.stringify(walks.firstWalk.response))[0]
  assert.deepEqual(plan.journey(0, 'Senedd'), saved, 'Both walks saved')
  assert.equal(summary.walks, walkingNotes(saved))
  assert.equal(summary.walkMinutes, walkingMinutes(saved))
  close(summary.walkKm, walkingKm(saved), 'walking km')
  assert.deepEqual(summary.gaps, remainingGaps(saved, [saved.startGap, saved.endGap]))
  plan.free()
}
journeys.push(expectedWalks.firstWalk, expectedWalks.walk)
// Restore: the planner opens a journey with prepareGuide, then each walk.
const plannerOpen = (journey) => {
  try {
    prepareGuide(journey)
    prepareWalk(journey, 'firstWalk')
    prepareWalk(journey)
    return 'ok'
  } catch (e) {
    return e.message
  }
}
const coreOpen = (journey) => {
  try {
    core.guide(journey).free()
    return 'ok'
  } catch (e) {
    return e.message
  }
}
const moved = (path, i, metres) => path.map((p, k) => (k === (i < 0 ? path.length + i : i) ? [p[0] - metres / 111_320, p[1]] : p))
const damaged = []
for (const key of ['firstWalk', 'walk']) {
  const w = saved[key]
  const other = saved[key === 'firstWalk' ? 'walk' : 'firstWalk']
  for (const patch of [
    { mode: 'cycle' }, { mode: undefined }, { name: 'Other' }, { distanceKm: -2 }, { distanceKm: '0.2' }, { durationMinutes: 0 },
    { durationMinutes: null }, { path: roads[0].path }, { steps: [] }, { walk: other }, { walk: null }, { firstWalk: other },
    { firstWalk: null }, { endGap: 15 }, { startGap: 19 }, { startGap: null }, { laneGuidance: null }, { version: 2 },
    { path: moved(w.path, 0, 20) }, { path: moved(w.path, -1, 20) }, { path: moved(w.path, 0, 14) }, { path: moved(w.path, -1, 14) },
    { steps: w.steps.map((s, i) => (i === 1 ? { ...s, ferry: true } : s)) },
  ])
    damaged.push([key + ' ' + JSON.stringify(Object.keys(patch)), plain({ ...saved, [key]: { ...w, ...patch } })])
  for (const value of [null, 0, false, '', 'walk', [], [w], {}]) damaged.push([key + ' = ' + JSON.stringify(value), { ...saved, [key]: value }])
}
for (const patch of [{ mode: 'walk' }, { mode: 'cycle' }, { endGap: 215 }, { startGap: 225 }, { endGap: undefined }, { startGap: undefined }, { steps: [] }])
  damaged.push(['road ' + JSON.stringify(patch), plain({ ...saved, ...patch })])
const refusals = new Map()
for (const [label, journey] of damaged) {
  const expected = plannerOpen(journey)
  assert.equal(coreOpen(journey), expected, 'restore ' + label)
  refusals.set(expected, (refusals.get(expected) ?? 0) + 1)
}
assert.ok(refusals.get('Invalid walking stage') && refusals.get('Disconnected walking stage') && refusals.get('ok'), 'Restore cases reach each outcome: ' + [...refusals.keys()])
// Each stage opens on its own, with its place in the journey.
const plannerTotal = prepareGuide(saved).times[0] + walkingMinutes(saved)
for (const [stage, path] of [['firstWalk', saved.firstWalk.path], ['road', saved.path], ['walk', saved.walk.path]]) {
  const g = core.guide(saved, stage)
  const info = g.info()
  assert.deepEqual(info.path, path, stage + ' path')
  assert.equal(info.mode, stage === 'road' ? 'drive' : 'walk')
  assert.deepEqual(info.stages, ['firstWalk', 'road', 'walk'])
  assert.equal(info.stage, stage)
  assert.equal(info.walks, walkingNotes(saved))
  assert.equal(info.walkMinutes, walkingMinutes(saved))
  assert.deepEqual(info.gaps, remainingGaps(saved, [saved.startGap, saved.endGap]))
  close(info.tripMinutes, plannerTotal, stage + ' trip minutes')
  // endNote and the next button, as openJourney words them (docs/journey.js endNote, offerNext).
  const words = {
    firstWalk: ['Next · Drive', 'First walk ends here. Check access, then select Drive when ready.'],
    road: ['Next · Final walk', 'Road route ends here. Once stopped, select Final walk for the last ' + Math.ceil(saved.walk.durationMinutes) + ' min. Check access.'],
    walk: [undefined, undefined],
  }[stage]
  assert.deepEqual([info.next, info.endNote], words, stage + ' words')
  g.free()
}
{
  const finalOnly = plain({ ...roads[0], walk: expectedWalks.walk })
  const info = core.guide(finalOnly, 'road').info()
  assert.deepEqual(info.stages, ['road', 'walk'])
  assert.deepEqual(info.gaps, remainingGaps(finalOnly, [finalOnly.startGap, finalOnly.endGap]))
  assert.throws(() => core.guide(finalOnly, 'firstWalk'), /No such stage/)
  const plain_ = core.guide(roads[0]).info()
  assert.deepEqual([plain_.stages, plain_.next, plain_.endNote, plain_.walks], [['road'], undefined, undefined, undefined])
}
// A new route for a stage (docs/recovery.js newRoad): asked to the stage's
// own end by its own mode, and followed only when it starts within 35 m of
// the position sent, ends within 50 m of that end and, with another stage
// after it, within 15 m of that stage's start. The planner's acceptance,
// mirrored from newRoad (it is not exported):
const plannerAccepts = (next, sample, [lat, lon], join) =>
  !((join && distanceFromCoords(...next.path.at(-1), ...join) > 15) || distanceFromCoords(...next.path.at(-1), lat, lon) > 50 || distanceFromCoords(...next.path[0], sample.lat, sample.lon) > 35)
let reroutes = 0
for (const [stage, journey, join] of [
  ['firstWalk', saved.firstWalk, saved.path[0]],
  ['road', saved, saved.walk.path[0]],
  ['walk', saved.walk, undefined],
]) {
  const end = journey.path.at(-1)
  const mid = journey.path[Math.floor(journey.path.length / 2)]
  const here = { lat: mid[0] + 60 / 111_320, lon: mid[1] }
  const g = core.guide(saved, stage)
  const request = g.reroute(here.lat, here.lon)
  assert.deepEqual(request, { from: here, to: { lat: end[0], lon: end[1] }, mode: journey.mode }, stage + ' reroute request')
  for (const [startOff, endOff] of [[0, 0], [30, 0], [40, 0], [0, 12], [0, 20], [0, 45], [0, 60]]) {
    const corners = [[here.lat - startOff / 111_320, here.lon], [mid[0], mid[1]], [end[0] - endOff / 111_320, end[1]]]
    const body = { trip: trip(corners, walkTurns, { speed: journey.mode === 'walk' ? 1.4 : 8 }).trip }
    const route = (await jsRoutes(body, request.from, request.to, request.mode))[0]
    const next = journeyFor(route, journey.name, journey.mode)
    const expected = plannerAccepts(next, here, end, join)
    let info
    try {
      info = g.replace(request, body)
    } catch (e) {
      assert.equal(e.message, 'No suitable replacement')
    }
    assert.equal(!!info, expected, stage + ' replacement ' + startOff + ' m from the position, ' + endOff + ' m from the end')
    if (info) {
      assert.deepEqual(info.path, next.path, stage + ' replacement path')
      assert.equal(info.rerouted, true)
      assert.equal(info.stage, stage)
      // The stage's end stays the original one for the next request.
      assert.deepEqual(g.reroute(here.lat, here.lon).to, { lat: end[0], lon: end[1] })
    }
    reroutes++
  }
  assert.throws(() => g.replace({ ...request, mode: stage === 'road' ? 'walk' : 'drive' }, { trip: {} }), /Unknown travel mode/)
  g.free()
}
console.log(walkChecks, 'walk checks,', damaged.length, 'restores and', reroutes, 'stage reroutes agree with docs/approach.js and recovery; stage words and totals match')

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
// The planner's screen-reader label for a diagram, read through a minimal DOM.
const node = () => ({ attrs: {}, setAttribute(k, v) { this.attrs[k] = v }, append() {} })
globalThis.document = { createElement: node, createElementNS: node }
const plannerLabel = (lanes) => diagram(lanes).attrs['aria-label']
const choices = new Set()
let fixCount = 0,
  arrivals = 0,
  deviations = 0,
  laneFixes = 0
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
        assert.equal(!!got.lane, !!update.lane, where + ' lane shown')
        if (update.lane) {
          for (const key of ['index', 'order', 'step', 'atTurn']) assert.equal(got.lane[key], update.lane[key], where + ' lane ' + key)
          assert.deepEqual(got.lane.lanes, plain(update.lane.lanes), where + ' lanes')
          for (const key of ['metres', 'minutes', 'until']) close(got.lane[key], update.lane[key], where + ' lane ' + key)
          assert.equal(got.lane.choice, preferred(update.lane.lanes), where + ' lane choice')
          assert.equal(got.lane.described, plannerLabel(update.lane.lanes), where + ' lane label')
          choices.add(got.lane.choice)
          assert.equal(got.lane.count, journey.laneGuidance.length, where + ' lane count')
          laneFixes++
        }
        arrivals += update.state === 'arrived'
      }
      fixCount++
    }
    rust.free()
  }
}
assert.ok(arrivals > 0 && deviations > 0, 'Replays must cover arrival and deviation: ' + arrivals + ', ' + deviations)
assert.ok(laneFixes > 0, 'Replays must show a lane diagram')
assert.ok(choices.has('Lanes 1–2, 4 of 7') && choices.has('Lane 1 of 3'), 'Replays must cover split and single choices: ' + [...choices].join('; '))
console.log(fixCount, 'fixes agree with prepareGuide, GuidanceCues and spokenTurn;', arrivals, 'arrivals,', deviations, 'deviations,', laneFixes, 'with a lane diagram')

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

// 5. Street and landmark search over the bundled lists. The planner's pieces
// are exported; how maps.js joins them (combine, exactPlaces and
// firstMatches, with neither full list loaded) is private, so it is copied
// here. The app then draws towns first, and falls back to landmark names
// that start with or contain the words when nothing matches exactly.
const mapFile = (name) => readFileSync(new URL('../../docs/map/' + name, import.meta.url))
const landmarkBytes = gunzipSync(mapFile('landmarks.json.gz'))
const streetBytes = gunzipSync(mapFile('centres.bin.gz'))
const findLandmarks = await openDirectory(mapFile('landmarks.json.gz'), 'landmarks')
const findStreets = await openDirectory(mapFile('centres.bin.gz'), 'centres')
const sameName = (name, query) => name.localeCompare(query, 'en', { sensitivity: 'base' }) === 0
function combine(venues, streets, options, text) {
  if (!options) return venues
  const distance = (pin) => distanceFromCoords(options.centre.lat, options.centre.lon, pin.lat, pin.lon)
  const preferred = (venue) => {
    if (options.number || venue.stationMatch || (venue.alias && sameName(venue.alias, options.query))) return true
    if (!options.metres) return sameName(venue.name, text)
    if (!['square', 'pedestrian_area'].includes(venue.venueType)) return false
    return sameName(venue.name, options.query) && (!streets.length || distance(venue) <= distance(streets[0]))
  }
  return [...venues.filter(preferred), ...streets, ...venues.filter((p) => !preferred(p))]
}
const exactPlaces = (text, near) =>
  namedPlaces(
    rows,
    async (args) => {
      const key = foldName(args.query)
      return findLandmarks(args).filter((p) => p.stationMatch || foldName(p.alias ?? p.name) === key)
    },
    text,
    near,
  )
async function firstMatches(text, near, options, hasLocality) {
  const places = exactPlaces(text, near)
  const radius = options?.metres && centreRadius(rows, options.centre)
  const roads = async () => streetResults(rows, options, findStreets({ ...options, metres: radius, exactOnly: true }))
  if (options?.likely) {
    if (!radius) return places
    const [venues, streets] = await Promise.all([places, roads()])
    if (
      !streets.length &&
      !venues.some(
        (v) =>
          ['square', 'pedestrian_area'].includes(v.venueType) &&
          distanceFromCoords(options.centre.lat, options.centre.lon, v.lat, v.lon) <= radius,
      )
    )
      return []
    return combine(venues, streets, options, text)
  }
  const venues = await places
  if (!radius || hasLocality) return venues
  if (/^the\s+/i.test(options.query) && venues.length && sameName(venues[0].name, options.query.replace(/^the\s+/i, '')))
    return combine(venues, await roads(), options, text)
  if (venues.length) return venues
  return roads()
}
async function expectedSearch(text, near) {
  const q = text.trim()
  if (q.length < 2) return []
  const found = towns(rows, q).map((p) => ({ kind: 'town', ...p }))
  const options = streetQuery(rows, q, near)
  let items = await firstMatches(q, near, options, found.length > 0)
  if (!items.length) items = await namedPlaces(rows, findLandmarks, q, near)
  return plain([...found, ...shape(items)])
}
// A street keeps its pin; a place moves to its one tagged main entrance.
function shape(items) {
  return items.map((p) => {
    if (p.kind === 'street') return { kind: 'street', name: p.name, hint: p.hint, lat: p.lat, lon: p.lon }
    const chosen = chooseAccess(p)
    const door = chosen.entry > 0
    return {
      kind: 'place',
      name: p.name,
      hint: p.hint,
      lat: chosen.lat,
      lon: chosen.lon,
      label: door ? selectedPoint(chosen).name : undefined,
    }
  })
}

const local = core.directory(JSON.stringify(rows), landmarkBytes, streetBytes)
const landmarkRows = JSON.parse(new TextDecoder().decode(landmarkBytes))
const ranked = rows.filter((r) => r[1] === 'GB' || r[1] === 'IE')
// Street labels with their first pin, read from the index itself.
const view = new DataView(streetBytes.buffer, streetBytes.byteOffset, streetBytes.byteLength)
const labelCount = view.getUint32(4, true)
const label = (i) => {
  const at = view.getUint32(8 + i * 4, true)
  return new TextDecoder().decode(streetBytes.subarray(at + 1, at + 1 + streetBytes[at]))
}
const searches = new Set([
  'Cardiff Castle', 'cardiff castle', 'Cardiff Ca', 'The Senedd', 'Senedd', 'Pierhead', 'Queen Street, Cardiff',
  'Queen St Cardiff', 'queen st, cardiff, uk', 'St Mary Street, Cardiff', 'Saint Mary Street, Cardiff',
  '10 Queen Street, Cardiff', '12a Queen St Cardiff', 'Cardiff Central station', 'Cardiff bus station',
  'Bute Park, Cardiff', 'Bute Park', 'British Museum', 'Tate', 'Big Ben', 'Trafalgar Square', 'Trafalgar Square, London',
  'The Strand, London', 'Strand London', 'Edinburgh Castle', 'Royal Mile, Edinburgh', 'Princes Street Edinburgh',
  'Buchanan Street, Glasgow', 'Glasgow Central', 'York Minster', 'The Shambles, York', 'Stonehenge', 'Ironbridge',
  'Ty Hyll', 'Tŷ Hyll', 'Caernarfon Castle', 'Castell Caernarfon', 'Eden Project', 'Minack Theatre', 'Minack',
  'Town Hall', 'town hall, cardiff', 'Market Street', 'High Street, Llandudno', 'Mostyn Street Llandudno',
  'Westgate Street, Cardiff', 'Cathays station', 'Paddington station', 'King\'s Cross', 'Kings Cross station',
  'St Pancras', 'Saint Pancras', 'The British Museum', 'The National Gallery', 'National Gallery, London',
  'Abbey Road, London', 'the abbey road london', 'Ab', 'Mu', 'Castle', 'cast', 'Castle Street', 'Bridge Street, Chester',
  'Wales Millennium Centre', 'Millennium Stadium', 'Principality Stadium', 'Roath Park', 'Ty Mawr Road, Cardiff',
  'Station Road, Llanishen', 'Lady Mary Road Cardiff', 'Cowbridge Road East, Cardiff', 'Newport Road Cardiff',
  'Penarth Pier', 'Barry Island', 'St Fagans', 'St Fagans National Museum of History', 'Big Pit', 'Tintern Abbey',
  'Brecon Beacons', 'Pen y Fan', 'Snowdon', 'Yr Wyddfa', 'Conwy Castle', 'Beaumaris Castle', 'Portmeirion',
])
// NAV_DENSE=1 samples about three times as many names (29,018 searches on
// 15 Dec 2026, all agreeing). Every name with a non-ASCII letter is always in.
const dense = process.env.NAV_DENSE === '1'
for (let i = 0; i < landmarkRows.length; i += dense ? 23 : 67) {
  const [name, type, y, x, , , aliases] = landmarkRows[i]
  searches.add(name)
  searches.add(name.slice(0, 5))
  searches.add('the ' + name)
  if (aliases?.length) searches.add(aliases[0])
  if (type === 'station') searches.add(name + ' station')
  const town = ranked.find((r) => Math.abs(r[2] - y / 1e5) < 0.05 && Math.abs(r[3] - x / 1e5) < 0.08)
  if (town) {
    searches.add(name + ', ' + town[0])
    searches.add(name + ' ' + town[0])
  }
}
for (const [name, , , , , , aliases] of landmarkRows) {
  if (/[^\x00-\x7f]/.test(name)) searches.add(name)
  for (const alias of aliases ?? []) if (/[^\x00-\x7f]/.test(alias)) searches.add(alias)
}
for (let i = 0; i < labelCount; i++) {
  const name = label(i)
  if (i % (dense ? 41 : 127) && !/[^\x00-\x7f]/.test(name)) continue
  const [pin] = findStreets({ query: name, exactOnly: true })
  const town = pin && ranked.find((r) => distanceFromCoords(r[2], r[3], pin.lat, pin.lon) <= centreRadius(rows, { lat: r[2], lon: r[3] }))
  searches.add(name)
  if (!town) continue
  searches.add(name + ', ' + town[0])
  searches.add(name + ' ' + town[0])
  searches.add('7 ' + name + ', ' + town[0])
}
const nearCastle = { lat: castle.lat, lon: castle.lon }
let localHits = 0,
  doors = 0,
  streetHits = 0
for (const text of searches) {
  for (const near of [undefined, nearCastle]) {
    const expected = await expectedSearch(text, near)
    const actual = local.search(text, near)
    assert.deepEqual(actual, expected, JSON.stringify(text) + (near ? ' near the castle' : ''))
    localHits += expected.filter((h) => h.kind !== 'town').length
    doors += expected.filter((h) => h.label).length
    streetHits += expected.filter((h) => h.kind === 'street').length
  }
}
assert.ok(doors > 0 && streetHits > 100, 'The sample must reach entrances and streets')
assert.deepEqual(local.search('51.4816, -3.1791'), [{ kind: 'coordinates', name: '51.48160, -3.17910', hint: 'Typed coordinates', lat: 51.4816, lon: -3.1791 }])
assert.throws(() => local.search('Cardiff', { lat: 91, lon: 0 }), /Invalid location/)
local.free()
console.log(
  searches.size * 2,
  'street and landmark searches agree with the planner:',
  localHits,
  'local hits,',
  streetHits,
  'streets,',
  doors,
  'main entrances',
)

// 6. The planner's full venue and street lists, as after the traveller
// downloads them. With both loaded, maps.js localMatches skips firstMatches:
// places come from every venue name, and streets join, by prefix as well as
// exact name, when the text reads as a street and no place answers it.
const findVenues = await openDirectory(mapFile('venues.json.gz'), 'venues')
const findAllStreets = await openDirectory(mapFile('streets.bin.gz'), 'streets')
async function expectedComplete(text, near) {
  const q = text.trim()
  if (q.length < 2) return []
  const found = towns(rows, q).map((p) => ({ kind: 'town', ...p }))
  const options = streetQuery(rows, q, near)
  const places = await namedPlaces(rows, findVenues, q, near)
  const useStreet =
    options &&
    (options.likely ||
      (!found.length &&
        (options.metres
          ? !places.some((v) => v.stationMatch || sameName(v.alias ?? v.name, options.query))
          : !places.length)))
  const items = useStreet ? combine(places, streetResults(rows, options, findAllStreets(options)), options, q) : places
  return plain([...found, ...shape(items)])
}
const venueBytes = gunzipSync(mapFile('venues.json.gz'))
const allStreetBytes = gunzipSync(mapFile('streets.bin.gz'))
const complete = core.directory(JSON.stringify(rows), venueBytes, allStreetBytes, true)
const venueRows = JSON.parse(new TextDecoder().decode(venueBytes))
const allView = new DataView(allStreetBytes.buffer, allStreetBytes.byteOffset, allStreetBytes.byteLength)
const allLabel = (i) => {
  const at = allView.getUint32(8 + i * 4, true)
  return new TextDecoder().decode(allStreetBytes.subarray(at + 1, at + 1 + allStreetBytes[at]))
}
const full = new Set([...searches].filter((s, i) => i < 120))
for (const text of ['Senedd', 'The Senedd', 'Wales Millennium Centre', 'Bute', 'Bute Street', 'Queen St', 'Westgate', 'Hayes', 'The Hayes, Cardiff', 'Baker Street, London', 'Oxford Street', 'Oxford St, London', '221b Baker Street, London', 'Abbey Road', 'High St'])
  full.add(text)
for (let i = 0; i < venueRows.length; i += dense ? 131 : 397) {
  const [name, type, y, x, , , aliases] = venueRows[i]
  full.add(name)
  full.add(name.slice(0, 5))
  full.add('the ' + name)
  if (aliases?.length) full.add(aliases[0])
  if (type === 'station') full.add(name + ' station')
  const town = ranked.find((r) => Math.abs(r[2] - y / 1e5) < 0.05 && Math.abs(r[3] - x / 1e5) < 0.08)
  if (town) full.add(name + ', ' + town[0])
}
const allCount = allView.getUint32(4, true)
for (let i = 0; i < allCount; i += dense ? 307 : 911) {
  const name = allLabel(i)
  full.add(name)
  full.add(name.slice(0, 6))
  const [pin] = findAllStreets({ query: name, exactOnly: true })
  const town = pin && ranked.find((r) => Math.abs(r[2] - pin.lat) < 0.05 && Math.abs(r[3] - pin.lon) < 0.08)
  if (!town) continue
  full.add(name + ', ' + town[0])
  full.add('7 ' + name + ' ' + town[0])
}
let fullHits = 0,
  fullStreets = 0,
  fullDoors = 0
for (const text of full) {
  for (const near of [undefined, nearCastle]) {
    const expected = await expectedComplete(text, near)
    assert.deepEqual(complete.search(text, near), expected, JSON.stringify(text) + (near ? ' near the castle' : '') + ' with the full lists')
    fullHits += expected.filter((h) => h.kind !== 'town').length
    fullStreets += expected.filter((h) => h.kind === 'street').length
    fullDoors += expected.filter((h) => h.label).length
  }
}
assert.ok(fullDoors > 0 && fullStreets > 100, 'The full-list sample must reach entrances and streets')
complete.free()
console.log(full.size * 2, 'searches over the full lists agree with the planner:', fullHits, 'local hits,', fullStreets, 'streets,', fullDoors, 'main entrances')

// 7. Trips with stops (docs/stops.js, docs/journey.js openItinerary). Each
// leg is planned on its own, its chosen option copied into a trip, and the
// trip timed, saved and reopened. The planner's parts are built the way
// docs/direct.js builds them: journeyChoices on the same router answers, with
// each checked walk joined to the selected journey.
// openItinerary opens its first part with openJourney, which returns at once
// while a guidance dialog is open: this stub keeps it to its checks.
globalThis.document.getElementById = () => ({ open: true })
const { openItinerary } = await import('../../docs/journey.js')
let stopSeed = 20261216
const roll = () => ((stopSeed = (Math.imul(stopSeed, 1664525) + 1013904223) >>> 0) / 2 ** 32)
const among = (list) => list[Math.floor(roll() * list.length)]
const toward = ([lat, lon], metres, bearing) => [
  lat + (metres * Math.cos(bearing)) / 111_320,
  lon + (metres * Math.sin(bearing)) / (111_320 * Math.cos((lat * Math.PI) / 180)),
]
const legTurns = [
  { type: 2, text: 'Head off along the road.', street: 'First Road' },
  { type: 10, text: 'Turn right.', street: 'Second Road' },
  { type: 15, text: 'Turn left.', street: 'Third Road' },
  { type: 4, text: 'You have arrived at your destination.' },
]
const speeds = { drive: 12, cycle: 5, walk: 1.4 }
// One leg's router answer: a road set back from each pin by up to 400 m, with
// an alternative, a ferry, a toll, a rough stretch or a ferry the summary
// alone reports, at random.
function legAnswer(from, to, mode, far = false) {
  const gapMetres = () => (far ? 650 : among([0, 5, 0, 30, 80, 200, 400]))
  const start = toward(from, gapMetres(), roll() * 6.283)
  const end = toward(to, gapMetres(), roll() * 6.283)
  const road = (bend) => {
    const a = [start[0] + (end[0] - start[0]) / 3 + bend, start[1] + (end[1] - start[1]) / 3]
    const b = [start[0] + ((end[0] - start[0]) * 2) / 3, start[1] + ((end[1] - start[1]) * 2) / 3 - bend]
    const made = trip([start, a, b, end], legTurns, { speed: speeds[mode], toll: roll() < 0.15 }).trip
    const marks = made.legs[0].maneuvers
    if (roll() < 0.12) marks[2].ferry = true
    if (roll() < 0.1) marks[1].rough = true
    if (roll() < 0.08) made.summary.has_ferry = true
    return made
  }
  const main = road(0.002)
  return roll() < 0.35 ? { trip: main, alternates: [{ trip: road(-0.004) }] } : { trip: main }
}
// A walk between a pin and the road's end, with a dog-leg.
function walkAnswer(journey, pin, key) {
  const end = key === 'firstWalk' ? journey.path[0] : journey.path.at(-1)
  const p = [pin.lat, pin.lon]
  const mid = toward([(p[0] + end[0]) / 2, (p[1] + end[1]) / 2], 12, roll() * 6.283)
  return { trip: trip(key === 'firstWalk' ? [p, mid, end] : [end, mid, p], walkTurns, { speed: 1.4 }).trip }
}
const plannerOpenTrip = (record) => {
  try {
    openItinerary(record, undefined, {})
    return 'ok'
  } catch (e) {
    // Only the planner's own refusals count, never a fault of this harness.
    assert.ok(!(e instanceof TypeError || e instanceof ReferenceError), 'openItinerary faulted: ' + e)
    return e.message
  }
}
const coreOpenTrip = (record) => {
  try {
    core.guidePart(record, 0, 'road').free()
    return 'ok'
  } catch (e) {
    return e.message
  }
}
const stopNames = ['Bay Quay', 'Market Hall', 'Park Gate', 'Old Bridge', 'Station Square', 'Harbour Steps']
const legKm = (p) => p.distanceKm + walkingKm(p.journey)
// combineParts and legTimes with no clock, in the core's reply shape.
function plannerSummary(selected, stays) {
  const trip = combineParts(selected.map((s) => ({ selected: s, choices: [s] })), stays)
  const { legs } = legTimes(trip, stays, NaN)
  return plain({
    durationMinutes: trip.durationMinutes,
    distanceKm: trip.distanceKm,
    waiting: trip.waiting,
    ferry: trip.ferry,
    hasGap: trip.hasGap,
    warnings: trip.warnings,
    legs: selected.map((p, i) => ({
      depart: legs[i][0],
      arrive: legs[i][1],
      minutes: legs[i][1] - legs[i][0],
      km: legKm(p),
      stay: stays[i],
      warnings: p.warnings,
      detour: !!p.journey.detours,
      walks: walkingNotes(p.journey) || undefined,
      access: accessNote(remainingGaps(p.journey, p.gaps)) || undefined,
    })),
  })
}
// A saved trip as the planner's arrival board reckons it: docs/arrival.js
// timing(), copied because it is not exported. Where the board times the
// whole trip (no ferry), its own times must agree. The planner keeps no
// saved distance, so each part is measured as the core measures a saved
// journey: along the road's shape, plus each walk's saved distanceKm.
const timingOf = (part) => {
  let road = 0
  for (let i = 0; i < part.steps.length - 1; i++) road += part.steps[i].minutes
  road = Math.ceil(road - 1e-9)
  const total = walkTime(part.firstWalk) + road + walkTime(part.walk)
  return { road, last: walkTime(part.walk), total, ferry: part.steps.some((s) => s.ferry) }
}
let boardChecks = 0
function plannerSaved({ parts, stays }) {
  const timings = parts.map(timingOf)
  const { duration, legs } = schedule(timings.map((t) => t.total), stays)
  const ferry = timings.some((t) => t.ferry)
  const board = arrivalPlan(parts, stays, 0)(0, 'firstWalk', walkTime(parts[0].firstWalk))
  assert.equal(!board, ferry, 'The arrival board times every trip without a ferry')
  if (board) {
    assert.equal(board.finish / 60000, duration, 'arrival board finish')
    assert.deepEqual(board.times.map(([a, b]) => [a / 60000, b / 60000]), legs, 'arrival board legs')
    boardChecks++
  }
  const gaps = (p) => remainingGaps(p, [p.startGap ?? 0, p.endGap ?? 0])
  const km = parts.map((p) => prepareGuide(p).track.lengthMetres / 1000 + walkingKm(p))
  return plain({
    durationMinutes: duration,
    distanceKm: km.reduce((sum, k) => sum + k, 0),
    waiting: stays.reduce((sum, n) => sum + n, 0),
    ferry,
    hasGap: parts.some((p) => gaps(p).some(Boolean)),
    warnings: ferry ? ['Ferry'] : [],
    legs: parts.map((p, i) => ({
      depart: legs[i][0],
      arrive: legs[i][1],
      minutes: legs[i][1] - legs[i][0],
      km: km[i],
      stay: stays[i],
      warnings: timings[i].ferry ? ['Ferry'] : [],
      detour: false,
      walks: walkingNotes(p) || undefined,
      access: accessNote(gaps(p)) || undefined,
    })),
  })
}
// Compare two summaries with their lengths apart, then the lengths within `km`.
const kmFree = (summary) => ({ ...summary, distanceKm: 0, legs: summary.legs.map((leg) => ({ ...leg, km: 0 })) })
let savedChecks = 0,
  worstMinutes = 0,
  worstMetres = 0
const stayChoices = [0, 5, 10, 15, 20, 25, 30, 45, 60, 90, 120]
const built = []
const covered = new Set()
const byMode = { drive: [], cycle: [], walk: [] }
let stopLegs = 0,
  stopWalks = 0,
  replaced = 0
for (let n = 0; n < 90; n++) {
  const mode = among(['drive', 'drive', 'cycle', 'walk'])
  const count = 2 + Math.floor(roll() * 4)
  const points = [[51.45 + roll() * 0.07, -3.25 + roll() * 0.13]]
  for (let i = 0; i < count; i++) points.push(toward(points.at(-1), (mode === 'walk' ? 600 : 1500) + roll() * 2500, roll() * 6.283))
  const names = points.slice(1).map((_, i) => stopNames[(n + i) % stopNames.length])
  const t = core.trip()
  const selected = []
  const plans = []
  const indices = []
  const offered = []
  for (let i = 0; i < count; i++) {
    const from = { lat: points[i][0], lon: points[i][1] }
    const to = { lat: points[i + 1][0], lon: points[i + 1][1] }
    const request = { from, to, mode, alternates: true }
    const body = legAnswer(points[i], points[i + 1], mode)
    const choices = journeyChoices(await jsRoutes(body, from, to, mode), names[i], mode)
    const plan = core.plan(request, JSON.stringify(body))
    plans.push(plan)
    assert.equal(plan.summary().length, choices.length, 'leg options')
    const index = Math.floor(roll() * choices.length)
    indices.push(index)
    offered.push(choices)
    let choice = choices[index]
    for (const key of ['firstWalk', 'walk']) {
      const pin = key === 'firstWalk' ? from : to
      if (!walkingRequest(choice.journey, pin, key) || roll() < 0.4) continue
      const answer = walkAnswer(choice.journey, pin, key)
      let walk
      try {
        walk = checkedWalk(choice.journey, pin, await walkRoute(answer, walkingRequest(choice.journey, pin, key)), key)
      } catch {
        walk = undefined
      }
      let accepted = true
      try {
        plan.walk(index, key, JSON.stringify(answer))
      } catch {
        accepted = false
      }
      assert.equal(accepted, !!walk, 'walk ' + key + ' accepted by one only')
      if (walk) {
        choice = { ...choice, journey: { ...choice.journey, [key]: walk } }
        stopWalks++
      }
    }
    selected.push(choice)
    // Every leg is set as it is planned; the reply times the legs so far with no stays.
    const sofar = t.set(i, plan, index)
    assert.deepEqual(sofar, plannerSummary(selected, selected.slice(1).map(() => 0)), 'summary after leg ' + i)
    stopLegs++
  }
  // Replacing a leg: its next option, or its own again when it has one.
  if (n % 4 === 0) {
    const k = Math.floor(roll() * count)
    const j = (indices[k] + 1) % offered[k].length
    if (j !== indices[k]) selected[k] = offered[k][j]
    t.set(k, plans[k], j)
    replaced++
  }
  const stays = selected.slice(1).map(() => (roll() < 0.7 ? among(stayChoices) : Math.floor(roll() * 121)))
  const expected = plannerSummary(selected, stays)
  assert.deepEqual(t.summary(stays), expected, 'trip ' + n + ' summary')
  for (const [label, seen] of [['ferry', expected.ferry], ['gap', expected.hasGap], ['toll', expected.warnings.includes('Tolls')], ['rough', expected.warnings.includes('Rough surface')], ['clear', !expected.warnings.length]])
    if (seen) covered.add(label)
  const index = Math.floor(roll() * count)
  const record = t.record(names, stays, index)
  assert.deepEqual(record, plain({ version: 2, index, stays, parts: selected.map((s) => s.journey) }), 'trip ' + n + ' record')
  assert.equal(plannerOpenTrip(structuredClone(record)), 'ok', 'trip ' + n + ' opens in the planner')
  // The saved trip's summary follows the planner's rule for a saved trip.
  const savedSummary = core.savedTripSummary(record)
  const savedExpected = plannerSaved(structuredClone(record))
  assert.deepEqual(kmFree(savedSummary), kmFree(savedExpected), 'trip ' + n + ' saved summary')
  close(savedSummary.distanceKm, savedExpected.distanceKm, 'trip ' + n + ' saved km')
  savedSummary.legs.forEach((leg, i) => close(leg.km, savedExpected.legs[i].km, 'trip ' + n + ' saved leg km'))
  // Against the live trip: each leg's minutes are the router's time rounded
  // up, against its manoeuvres' times summed and rounded up past 1e-9; the
  // fixtures' router times are those sums, so a leg can differ by a minute
  // only where the sum falls within float noise of a whole minute. A length
  // is the router's against the decoded shape's: the shape is encoded to a
  // millionth of a degree, which moves each point by under 7 cm. Along a
  // road that only shortens or lengthens it by the ends' moves, plus
  // second-order amounts at the corners, so a leg differs by well under 0.5 m.
  // Only a ferry is kept among the warnings.
  savedSummary.legs.forEach((leg, i) => {
    const live = expected.legs[i]
    worstMinutes = Math.max(worstMinutes, Math.abs(leg.minutes - live.minutes))
    worstMetres = Math.max(worstMetres, Math.abs(leg.km - live.km) * 1000)
    assert.deepEqual(leg.warnings, live.warnings.filter((w) => w === 'Ferry'))
    assert.deepEqual([leg.walks, leg.access, leg.stay], [live.walks, live.access, live.stay])
  })
  assert.deepEqual([savedSummary.ferry, savedSummary.hasGap, savedSummary.waiting], [expected.ferry, expected.hasGap, expected.waiting])
  savedChecks++
  built.push({ record, names, stays, mode })
  for (const part of record.parts) byMode[mode].push(part)
  t.free()
  for (const plan of plans) plan.free()
}
assert.ok(built.some((b) => b.record.parts.length === 5) && built.some((b) => b.record.parts.length === 2), 'Trips of two and five legs')
assert.ok(stopWalks > 10 && replaced > 5, 'Trips with checked walks and replaced legs')
for (const label of ['ferry', 'gap', 'toll', 'rough', 'clear']) assert.ok(covered.has(label), 'Trips reach ' + label + ': ' + [...covered])

// What a trip refuses, and leaves unchanged when it does.
{
  const legs = []
  let at = [51.48, -3.18]
  for (let i = 0; i < 6; i++) {
    const next = toward(at, 2000, 1 + i)
    legs.push({ request: { from: { lat: at[0], lon: at[1] }, to: { lat: next[0], lon: next[1] }, mode: 'drive' }, body: legAnswer(at, next, 'drive') })
    at = next
  }
  const plans = legs.map(({ request, body }) => core.plan(request, JSON.stringify(body)))
  const t = core.trip()
  assert.throws(() => t.set(1, plans[0], 0), /^Error: No such leg$/)
  assert.throws(() => t.set(0, plans[0], 7), /^Error: No such route$/)
  const one = t.set(0, plans[0], 0)
  assert.equal(one.legs.length, 1, 'One leg so far')
  assert.throws(() => t.summary([]), /^Error: Invalid trip$/)
  assert.throws(() => t.record(['A'], [], 0), /^Error: Invalid trip$/)
  for (let i = 1; i < 5; i++) t.set(i, plans[i], 0)
  assert.throws(() => t.set(5, plans[5], 0), /^Error: Too many legs$/)
  const cycle = core.plan({ ...legs[0].request, mode: 'cycle' }, JSON.stringify(legs[0].body))
  assert.throws(() => t.set(2, cycle, 0), /^Error: Invalid trip mode$/)
  // A road more than 500 m from a pin is an option journeyChoices never offers.
  const far = legAnswer([51.48, -3.18], [51.49, -3.16], 'drive', true)
  const farRequest = { from: { lat: 51.48, lon: -3.18 }, to: { lat: 51.49, lon: -3.16 }, mode: 'drive' }
  assert.deepEqual(journeyChoices(await jsRoutes(far, farRequest.from, farRequest.to, 'drive'), 'Far', 'drive'), [])
  let farPlan
  try {
    farPlan = core.plan(farRequest, JSON.stringify(far))
  } catch (e) {
    assert.match(e.message, /more than 500 m/)
  }
  if (farPlan) {
    assert.throws(() => t.set(1, farPlan, 0), /^Error: No usable route$/)
    farPlan.free()
  }
  for (const stays of [[0, 0, 0], [0, 0, 0, 121], [0, 0, 0, -1], [0, 0, 0, 1.5], [0, 0, 0, '5'], [0, 0, 0, null], {}, '"x"'])
    assert.throws(() => t.summary(stays), /^Error: Invalid stays$/, JSON.stringify(stays))
  assert.throws(() => t.summary('['), /^Error: Unexpected end of JSON$/)
  const names = ['A', 'B', 'C', 'D', 'E']
  assert.throws(() => t.record(names.slice(1), [0, 0, 0, 0], 0), /^Error: Invalid names$/)
  assert.throws(() => t.record([1, 2, 3, 4, 5], [0, 0, 0, 0], 0), /^Error: Invalid names$/)
  assert.throws(() => t.record(names, [0, 0, 0, 0], 5), /^Error: Invalid trip$/)
  assert.throws(() => t.record(names, [0, 0, 0, 121], 0), /^Error: Invalid trip$/)
  assert.throws(() => t.record(['A', 'B', ' ', 'D', 'E'], [0, 0, 0, 0], 0), /^Error: Incomplete journey$/)
  // Nothing refused changed the trip.
  assert.equal(t.summary([0, 0, 0, 0]).legs.length, 5)
  cycle.free()
  t.free()
  for (const plan of plans) plan.free()
}

// Saved trips, damaged in each way openItinerary checks, refused with the
// planner's words. A damaged part comes before a mixed mode in a later part.
const omit = (value, key) => {
  const copy = { ...value }
  delete copy[key]
  return copy
}
const damagedTrips = []
for (const [n, { record, mode }] of built.slice(0, 24).entries()) {
  const { parts, stays } = record
  const k = n % parts.length
  const others = byMode[mode === 'walk' ? 'drive' : 'walk']
  const other = others[n % others.length]
  const at = (i, part) => parts.map((p, j) => (j === i ? part : p))
  const part = parts[k]
  // The far end of a walk moved 60 m, so it no longer spans the saved gap.
  const walked = parts.findIndex((p) => p.firstWalk || p.walk)
  const movedWalk = (p) => (p.firstWalk ? { ...p, firstWalk: { ...p.firstWalk, path: moved(p.firstWalk.path, 0, 60) } } : { ...p, walk: { ...p.walk, path: moved(p.walk.path, -1, 60) } })
  for (const [label, value] of [
    ['as saved', record],
    ['version 1', { ...record, version: 1 }],
    ['version "2"', { ...record, version: '2' }],
    ['no version', omit(record, 'version')],
    ['one part', { ...record, parts: parts.slice(0, 1), stays: [], index: 0 }],
    ['six parts', { ...record, parts: [...parts, ...parts, ...parts].slice(0, 6), stays: [0, 0, 0, 0, 0], index: 0 }],
    ['parts an object', { ...record, parts: { ...parts } }],
    ['no parts', omit(record, 'parts')],
    ['a stay short', { ...record, stays: stays.slice(1) }],
    ['a stay over', { ...record, stays: [...stays, 0] }],
    ['stay -1', { ...record, stays: [-1, ...stays.slice(1)] }],
    ['stay 121', { ...record, stays: [121, ...stays.slice(1)] }],
    ['stay 1.5', { ...record, stays: [1.5, ...stays.slice(1)] }],
    ['stay "5"', { ...record, stays: ['5', ...stays.slice(1)] }],
    ['stay null', { ...record, stays: [null, ...stays.slice(1)] }],
    ['stays null', { ...record, stays: null }],
    ['index -1', { ...record, index: -1 }],
    ['index past the end', { ...record, index: parts.length }],
    ['index 0.5', { ...record, index: 0.5 }],
    ['index "0"', { ...record, index: '0' }],
    ['no index', omit(record, 'index')],
    ['mixed modes', { ...record, parts: at(parts.length - 1, other) }],
    ['a part without steps', { ...record, parts: at(k, { ...part, steps: [] }) }],
    ['a part of version 2', { ...record, parts: at(k, { ...part, version: 2 }) }],
    ['a part with no name', { ...record, parts: at(k, { ...part, name: ' ' }) }],
    ['a part with a bad mode', { ...record, parts: at(k, { ...part, mode: 'boat' }) }],
    ['a part with an empty walk', { ...record, parts: at(k, { ...part, walk: {} }) }],
    ['a part with a walk of another name', { ...record, parts: at(k, part.walk ? { ...part, walk: { ...part.walk, name: 'Elsewhere' } } : { ...part, firstWalk: null }) }],
    ['a part with a moved walk', { ...record, parts: walked < 0 ? at(k, { ...part, startGap: 3 }) : at(walked, movedWalk(parts[walked])) }],
    ['a part with a gap of 600 m', { ...record, parts: at(k, { ...part, endGap: 600 }) }],
    ['a damaged part, then a mixed mode', { ...record, parts: parts.length > 2 ? at(1, { ...parts[1], steps: [] }).map((p, j) => (j === 2 ? other : p)) : at(1, { ...parts[1], steps: [] }) }],
    ['a part that is a number', { ...record, parts: at(k, 5) }],
    ['a part that is text', { ...record, parts: at(k, 'part') }],
    ['a part that is a list', { ...record, parts: at(k, []) }],
    ['a list', [record]],
  ])
    damagedTrips.push(['trip ' + n + ' ' + label, plain(value)])
}
const tripRefusals = new Map()
for (const [label, record] of damagedTrips) {
  const expected = plannerOpenTrip(structuredClone(record))
  assert.equal(coreOpenTrip(record), expected, label)
  tripRefusals.set(expected, (tripRefusals.get(expected) ?? 0) + 1)
}
for (const outcome of ['ok', 'Invalid trip', 'Invalid trip mode', 'Incomplete journey', 'Invalid walking stage', 'Disconnected walking stage'])
  assert.ok(tripRefusals.get(outcome), 'Damaged trips reach ' + outcome + ': ' + [...tripRefusals.keys()])
// A null part faults the planner (it destructures it); the core refuses it as incomplete.
assert.equal(coreOpenTrip({ ...built[0].record, parts: [null, ...built[0].record.parts.slice(1)] }), 'Incomplete journey')

// Following a part: each stage as it opens on its own, with the part's
// place added, and at the end of a part's last stage the planner's words for
// the stop (docs/journey.js atStop and endNote).
const stageKeys = (journey) => [journey.firstWalk && 'firstWalk', 'road', journey.walk && 'walk'].filter(Boolean)
const stagePath = (journey, stage) => (stage === 'road' ? journey : journey[stage]).path
let partStages = 0,
  afterChecks = 0,
  afterFerry = 0,
  afterHidden = 0,
  stops = 0,
  stopReroutes = 0
for (const { record, names, stays } of built) {
  const count = record.parts.length
  record.parts.forEach((journey, i) => {
    const keys = stageKeys(journey)
    for (const stage of keys) {
      const single = core.guide(journey, stage)
      const g = core.guidePart(record, i, stage)
      const info = g.info()
      const expected = { ...single.info(), part: i, parts: count }
      single.free()
      // The minutes after this stage to the trip's end, as the arrival board
      // gives them with nothing left of the stage, passing the stage's own
      // ferry flag as docs/journey.js does; none while a ferry lies ahead.
      const stageFerry = (stage === 'road' ? journey : journey[stage]).steps.some((s) => s.ferry === true)
      const board = arrivalPlan(record.parts, stays, i)(0, stage, 0, { ferry: stageFerry })
      expected.afterMinutes = board ? board.finish / 60000 : undefined
      afterChecks++
      if (board && record.parts.slice(0, i).some((p) => p.steps.some((s) => s.ferry))) afterFerry++
      if (!board) afterHidden++
      if (stage === keys.at(-1) && i + 1 < count) {
        const stop = 'Stop ' + (i + 1) + ' of ' + (count - 1)
        const words = stop + '.' + (stays[i] ? ' Planned stay ' + stays[i] + ' minutes.' : '')
        const short = stage === 'road' && journey.endGap
        Object.assign(expected, {
          next: 'Next · ' + names[i + 1],
          endNote: short ? roadEnd(journey.endGap) + ' ' + words : words,
          stop,
          stay: stays[i] || undefined,
          nextPart: i + 1,
          nextStage: record.parts[i + 1].firstWalk ? 'firstWalk' : 'road',
        })
        // The stage ends at the stop, not the destination: the router's arrival names it.
        const named = (type) => ({ 4: 'You have arrived at stop ' + (i + 1) + '.', 5: 'Stop ' + (i + 1) + ' is on the right.', 6: 'Stop ' + (i + 1) + ' is on the left.' })[type]
        const last = expected.steps.at(-1)
        if (named(last.type)) expected.steps = [...expected.steps.slice(0, -1), { ...last, text: named(last.type) }]
        stops++
        // A new route for the stage keeps its end; a road that ends short of
        // the stop is then described as recovery describes it.
        if (stopReroutes < 40) {
          const path = stagePath(journey, stage)
          const end = path.at(-1)
          const mid = path[Math.floor(path.length / 2)]
          const here = { lat: mid[0] + 40 / 111_320, lon: mid[1] }
          const ask = g.reroute(here.lat, here.lon)
          assert.deepEqual(ask.to, { lat: end[0], lon: end[1] }, 'part reroute to the stage end')
          const turns = [{ type: 1, text: 'Head south.' }, { type: 10, text: 'Turn right.' }, { type: 4, text: 'You have arrived.' }]
          const answer = { trip: trip([[here.lat, here.lon], mid, end], turns, { speed: speeds[ask.mode] }).trip }
          const after = g.replace(ask, answer)
          assert.equal(after.rerouted, true)
          assert.equal(after.afterMinutes, info.afterMinutes, 'A new route keeps the minutes after the stage')
          assert.equal(after.part, i)
          assert.equal(after.steps.at(-1).text, 'You have arrived at stop ' + (i + 1) + '.', 'a new route still ends at the stop')
          const rerouted = stage === 'road' && (journey.endGap || after.endGap)
          assert.equal(after.endNote, rerouted ? 'Road route ends near the original stop. Check access to the pin. ' + words : words, 'endNote after a new route')
          assert.deepEqual(g.reroute(here.lat, here.lon).to, { lat: end[0], lon: end[1] }, 'the part keeps its stage end')
          stopReroutes++
        }
      }
      assert.deepEqual(info, plain(expected), 'part ' + i + ' ' + stage)
      g.free()
      partStages++
    }
  })
  assert.throws(() => core.guidePart(record, count, 'road'), /^Error: No such part$/)
  assert.throws(() => core.guide(record), /^Error: Open a trip with stops one part at a time$/)
  if (!record.parts[0].firstWalk) assert.throws(() => core.guidePart(record, 0, 'firstWalk'), /^Error: No such stage$/)
}
assert.ok(stopReroutes >= 20, 'New routes at stops')
assert.ok(boardChecks > 30 && afterFerry > 5 && afterHidden > 5, 'Stages timed after a ferry, and hidden before one')
// The measured bounds against the live trip (see above).
assert.ok(worstMinutes <= 1, 'A saved leg is within a minute of the live one: ' + worstMinutes)
assert.ok(worstMetres <= 0.5, 'A saved leg is within 0.5 m of the router\'s length: ' + worstMetres)
console.log(
  savedChecks, 'saved trip summaries agree with the arrival board\'s reckoning (' + boardChecks + ' timed by arrivalPlan itself);',
  'against the live trip, legs differ by at most', worstMinutes, 'min and', worstMetres.toFixed(2), 'm;',
  afterChecks, 'part stages give the minutes after them as arrivalPlan does (' + afterHidden + ' hidden with a ferry ahead, ' + afterFerry + ' shown with a ferry behind)',
)
console.log(
  built.length, 'trips with stops (' + stopLegs + ' legs, ' + stopWalks + ' checked walks, ' + replaced + ' replaced legs) agree with combineParts and legTimes;',
  damagedTrips.length, 'saved trips agree with openItinerary (' + [...tripRefusals].map(([k, v]) => v + ' ' + k).join(', ') + ');',
  partStages, 'part stages open with', stops, 'stops in the planner\'s words and', stopReroutes, 'new routes keep their stop',
)
