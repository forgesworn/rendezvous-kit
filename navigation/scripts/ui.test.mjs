// Unit tests for the web's pure helpers: glyph choice and leg distances.
import assert from 'node:assert/strict'
import { glyphFor, laneArrows, laneKind, laneMarks, legs, paths } from '../web/glyphs.js'
import { across, fitIsles, nearWords, projection, usableAcross } from '../web/picker.js'
import { canReverse, describeTrip, finishIn, moveStop, reverseTrip, sentCount, startLabel, stayLabel, stayOptions, stopProblem, stoppedStatus, timeLinePrefix, tripStatus } from '../web/stops.js'
import { loadCore } from '../web/core.js'
import { canPair, clearPairing, consentKey, failureText, incoming, dropIncoming, isKey, readPairing, statusKind, takeFragment, writePairing } from '../web/service.js'
import { pairingLink } from '../../server/own/lib.mjs'
import { fixtureKey, rotatedKey } from './service-fixtures.mjs'
import { bayStops } from './fixtures.mjs'
import { readFileSync } from 'node:fs'

const none = [0, 25, 30, 31, 32, 33, 34, 35, 36]
for (let type = 0; type <= 38; type++) {
  const g = glyphFor(type)
  if (none.includes(type)) assert.equal(g, null, 'type ' + type + ' draws nothing')
  else assert.ok(g && paths[g.glyph], 'type ' + type + ' has a glyph')
}
assert.equal(glyphFor(undefined), null)
assert.equal(glyphFor(10).mirror, false)
assert.equal(glyphFor(15).glyph, 'right')
assert.equal(glyphFor(15).mirror, true)
assert.equal(glyphFor(7).glyph, 'straight')
assert.deepEqual(glyphFor(26, 2), { glyph: 'circle', mirror: false, count: 2 })
assert.equal(glyphFor(27, 2).count, null, 'an exit shows no count')
assert.equal(glyphFor(25), null, 'merge with no side has no glyph')

// The core's cumulative distances for bayDrives route 0.
const cumulative = [0, 269.6, 1036.2, 1717.6, 2325.8, 2434.4]
const rounded = (m) => Math.max(10, Math.round(m / 10) * 10)
assert.deepEqual(
  legs(cumulative.map((metres) => ({ metres }))).map((m) => (m === null ? null : rounded(m))),
  [270, 770, 680, 610, 110, null],
)
console.log('Glyph map (types 0 to 38) and leg distances passed')

// The picker's projection and its inverse agree, so a pin lands where it is shown:
// Cardiff Castle seen from the Senedd, at three zooms and two screen sizes.
for (const k of [20, 2000, 200000])
  for (const [width, height] of [[390, 700], [1280, 800]]) {
    const p = projection({ lat: 51.4643, lon: -3.1631, k }, width, height)
    assert.ok(Math.abs(p.lon(p.x(-3.1812)) + 3.1812) < 1e-9, 'longitude round trip at ' + k)
    assert.ok(Math.abs(p.lat(p.y(51.4822)) - 51.4822) < 1e-9, 'latitude round trip at ' + k)
    assert.equal(p.x(-3.1631), width / 2, 'the centre is the middle of the view')
    assert.equal(p.y(51.4643), height / 2)
  }
assert.equal(Math.round(across(111320, 390)), 390, 'a metre a pixel at 111,320 pixels a degree')
assert.ok(usableAcross <= 5000, 'the pin is placed only when a pixel is a few metres')
for (const [width, height] of [[390, 600], [390, 2000], [1280, 600], [800, 200]]) {
  const p = projection({ lat: 55.35, lon: -4.4, k: fitIsles(width, height) }, width, height)
  const inside = (v, most) => v >= -1e-9 && v <= most + 1e-9
  assert.ok(inside(p.x(-10.6), width) && inside(p.x(1.8), width) && inside(p.y(60.9), height) && inside(p.y(49.8), height), 'the widest view fits the isles in ' + width + 'x' + height)
}
console.log('Map picker projection passed')

// Lane tiles: the way to follow last and at full weight, left arrows mirrored.
assert.deepEqual(laneMarks({ directions: ['straight', 'left'], active: true, selected: 'left' }), [
  { shape: 'straight', mirror: false, thin: true },
  { shape: 'right', mirror: true, thin: false },
])
assert.deepEqual(laneMarks({ directions: [], active: false }), [{ shape: 'none', mirror: false, thin: false }])
assert.deepEqual(laneMarks({ directions: ['slight left', 'uturn'], active: false }).map((m) => m.shape), ['slight right', 'uturn'])
assert.deepEqual([{ active: true, selected: 'left' }, { active: false, selected: 'left' }, { active: false }].map(laneKind), ['preferred', 'possible', 'other'])
for (const d of ['sharp left', 'left', 'slight left', 'straight', 'slight right', 'right', 'sharp right', 'uturn'])
  assert.ok(laneArrows[d.replace('left', 'right')], d)
for (const d of Object.values(laneArrows)) assert.match(d, /^(?:[MLQC][-\d. ]+)+$/, 'Absolute M, L, Q and C only, for the native parsers: ' + d)
console.log('Lane tiles passed')

// The picker's readout names at most the two drawn places nearest the pin.
assert.equal(nearWords([]), '')
assert.equal(nearWords(['Butetown']), 'Near Butetown')
assert.equal(nearWords(['Butetown', 'Atlantic Wharf', 'Grangetown']), 'Near Butetown and Atlantic Wharf')
console.log('Picker nearest names passed')

// Stays are worded as the planner words them.
assert.deepEqual(stayOptions.map(stayLabel), ['No stay', '5 min', '10 min', '15 min', '20 min', '25 min', '30 min', '45 min', '1 h', '1 h 30 min', '2 h'])
assert.equal(stayLabel(75), '1 h 15 min')

// reverseTrip: [A, s1(20), s2(0), B] becomes [B, s2(0), s1(20), A]; a position is never reversed into a destination.
const [A, B] = [{ name: 'A' }, { name: 'B' }]
const s1 = { place: { name: 's1' }, stay: 20 }
const s2 = { place: { name: 's2' }, stay: 0 }
assert.deepEqual(reverseTrip({ from: A, to: B, stops: [s1, s2] }), { from: B, to: A, stops: [s2, s1] })
assert.equal(canReverse({ from: A, to: B }), true)
assert.equal(canReverse({ from: { ...A, at: 1 }, to: B }), false, 'a position start cannot be reversed')
assert.equal(canReverse({ from: A, to: null }), false)
assert.equal(canReverse({ from: null, to: B }), false)
// moveStop: the stay travels with the stop; the ends do not move.
assert.deepEqual(moveStop([s1, s2], 1, -1), [s2, s1])
assert.equal(moveStop([s1, s2], 0, -1).length, 2)
const edge = [s1, s2]
assert.equal(moveStop(edge, 0, -1), edge)
assert.equal(moveStop(edge, 1, 1), edge)
// Problems with stops are reported against the stop, from 1.
const here = { lat: 51.48, lon: -3.18 }
assert.deepEqual(stopProblem(here, [{ place: here }, { place: null }]), { index: 0, text: 'This is the same place as the one before it. Choose another, or remove it.' })
assert.deepEqual(stopProblem(here, [{ place: { lat: 51.47, lon: -3.17 } }, { place: null }]), { index: 1, text: 'Choose stop 2 from the list, or remove it.' })
assert.equal(stopProblem(here, [{ place: { lat: 51.47, lon: -3.17 } }]), null)
// The count that ends every failure and cancel status.
assert.equal(sentCount(2, 3), '2 of 3 requests were sent')
assert.equal(sentCount(1, 3), '1 of 3 requests was sent')
assert.equal(tripStatus('cancelled', { legs: 3, sent: 2 }), 'Cancelled. 2 of 3 requests were sent; the rest were not.')
assert.equal(tripStatus('noRoute', { leg: 2, legs: 3, sent: 2, reason: 'No path' }), 'No route for leg 2 of 3: No path. 2 of 3 requests were sent.')
assert.equal(tripStatus('unusable', { leg: 2, legs: 3, sent: 2 }), 'No usable route for leg 2 of 3. One of its points is too far from a road. 2 of 3 requests were sent.')
assert.equal(tripStatus('lost', { leg: 1, legs: 2, sent: 1, host: 'h.example' }), 'Leg 1 of 2 could not reach h.example. 1 of 2 requests was sent.')
assert.equal(tripStatus('offline', { leg: 1, legs: 2, sent: 1 }), 'You are offline. Finding a route needs a connection. 1 of 2 requests was sent.')
assert.equal(startLabel(null, 3), 'Start')
assert.equal(startLabel({ part: 1 }, 3), 'Start leg 2 of 3')
console.log('Stops: stays, reverse, move, problems and counts passed')

// Against the core on bayStops: the trip's words, and the time line prefix for each part and stage.
const core = await loadCore(readFileSync(new URL('../web/core.wasm', import.meta.url)))
const stops = bayStops()
const bytes = (x) => new TextEncoder().encode(JSON.stringify(x))
const plans = stops.legs.map((leg) => {
  const plan = core.plan(leg.request, bytes(leg.response))
  if (leg.firstWalk) plan.walk(0, 'firstWalk', bytes(leg.firstWalk))
  if (leg.walk) plan.walk(0, 'walk', bytes(leg.walk))
  return plan
})
const tripCore = core.trip()
plans.forEach((plan, k) => tripCore.set(k, plan, 0))
const summary = tripCore.summary([20, 0])
const words = describeTrip(summary, { names: stops.names.slice(0, 3), choices: plans.map((p) => p.summary().length), selected: [0, 0, 0] })
assert.equal(words.time, '40 min')
assert.equal(words.distance, '7.0 km')
assert.equal(words.stays, 'Includes 20 min of stays')
assert.equal(words.ferry, 'Includes a ferry. Check its times before you go.')
assert.equal(words.spoken, 'Trip, 40 min, 7.0 km, includes 20 min of stays')
assert.deepEqual(
  words.legs.map((l) => [l.time, l.detail, l.choice]),
  [['10 min', '2.8 km · Stay 20 min', 'Route 1 of 2 · Change'], ['3 min', '1.1 km', 'Route 1 of 2 · Change'], ['7 min', '3.2 km', 'Directions']],
)
assert.deepEqual(words.legs[2].chips, ['Ferry', 'Tolls', 'Rough surface'])
assert.equal(words.legs[1].lines[0], 'Unrouted · 66 m at start · 42 m at finish. Allow extra time.')
assert.match(words.legs[0].label, /^Leg 1 of 3, to stop 1, Senedd\. 10 min, 2\.8 km\. Stay 20 min\. First walk/)
// A traffic chip goes last, after the core's warnings, and changes no time, distance or total.
const checked = describeTrip(summary, { names: stops.names.slice(0, 3), choices: [2, 2, 1], selected: [0, 0, 0], traffic: ['1 report nearby', null, 'No reports nearby'] })
assert.deepEqual(checked.legs[2].chips, ['Ferry', 'Tolls', 'Rough surface', 'No reports nearby'])
assert.deepEqual(checked.legs.map((l) => l.traffic), [true, false, true])
assert.match(checked.legs[0].label, /1 report nearby\. Route 1 of 2\. Change\.$/)
const bare = (w) => JSON.stringify([w.time, w.distance, w.stays, w.ferry, w.spoken, w.legs.map((l) => [l.name, l.time, l.detail, l.lines, l.choice])])
assert.equal(bare(checked), bare(words), 'Traffic changes no figure')
// Another option on leg 2 changes the leg and the totals, not the minutes.
tripCore.set(1, plans[1], 1)
const other = describeTrip(tripCore.summary([20, 0]), { names: stops.names, choices: [2, 2, 1], selected: [0, 1, 0] })
assert.deepEqual([other.time, other.distance, other.legs[1].detail, other.legs[1].choice], ['40 min', '7.1 km', '1.2 km', 'Route 2 of 2 · Change'])
tripCore.set(1, plans[1], 0)

// timeLinePrefixForTrips: the prefix follows the core's own fields.
const record = tripCore.record(stops.names, [20, 0], 0)
const prefix = (part, stage) => {
  const session = core.guidePart(record, part, stage)
  try {
    return timeLinePrefix(session.info())
  } finally {
    session.free()
  }
}
// The finish line follows the core's own minutes after a stage, and is absent with a ferry ahead.
assert.equal(finishIn({}, 5), null)
assert.equal(finishIn({ afterMinutes: 27 }, 5), 32)
const open = (part, stage) => {
  const session = core.guidePart(record, part, stage)
  try {
    return session.info()
  } finally {
    session.free()
  }
}
assert.equal(open(0, 'road').afterMinutes, undefined, 'A ferry ahead gives no minutes after')
const dry = (leg) => ({ ...leg, response: JSON.parse(JSON.stringify(leg.response, (k, v) => (k === 'ferry' ? undefined : v))) })
const tripDry = core.trip()
stops.legs.forEach((leg, k) => tripDry.set(k, core.plan(dry(leg).request, bytes(dry(leg).response)), 0))
const recordDry = tripDry.record(stops.names, [20, 0], 0)
const dryInfo = (part) => {
  const session = core.guidePart(recordDry, part, 'road')
  try {
    return session.info()
  } finally {
    session.free()
  }
}
const dryTotals = core.savedTripSummary(recordDry)
// Minutes after the first leg's road: its stay, then legs 2 and 3.
assert.equal(dryInfo(0).afterMinutes, dryTotals.legs[0].stay + dryTotals.legs[1].minutes + dryTotals.legs[2].minutes)
assert.equal(dryInfo(2).afterMinutes, 0, 'Nothing follows the last leg')
assert.ok(Math.abs(dryInfo(0).minutes + dryInfo(0).afterMinutes - dryTotals.durationMinutes) <= 1, 'This stage plus what follows is the whole trip')
// The saved trip is totalled from its record alone, and says what the live trip said.
const liveWords = describeTrip(tripCore.summary([20, 0]), { names: stops.names, choices: [2, 2, 1], selected: [0, 0, 0] })
const savedSummary = core.savedTripSummary(record)
assert.deepEqual(describeTrip(savedSummary, { names: stops.names, choices: [1, 1, 1], selected: [0, 0, 0] }).legs.map((l) => [l.time, l.detail]), liveWords.legs.map((l) => [l.time, l.detail]))
assert.equal(describeTrip(savedSummary, { names: stops.names, choices: [1, 1, 1], selected: [0, 0, 0] }).legs[0].choice, 'Directions', 'A saved trip offers no choice')
assert.equal(prefix(0, 'firstWalk'), 'First walk ends about ')
assert.equal(prefix(0, 'road'), 'Road route ends about ')
assert.equal(prefix(0, 'walk'), 'Arrive at stop 1 about ')
assert.equal(prefix(1, 'road'), 'Arrive at stop 2 about ')
assert.equal(prefix(2, 'road'), 'Arrive about ')
const two = core.guide(core.plan(stops.legs[2].request, bytes(stops.legs[2].response)).journey(0, 'Cardiff Castle'))
assert.equal(timeLinePrefix(two.info()), 'Arrive about ', 'a two-point journey still arrives')
two.free()
// What Next opens is the core's: a stop names its part and stage, inside a part the next stage follows.
const at = (part, stage) => {
  const session = core.guidePart(record, part, stage)
  const info = session.info()
  session.free()
  return [info.nextPart, info.nextStage, info.stop, info.stay]
}
assert.deepEqual(at(0, 'walk'), [1, 'road', 'Stop 1 of 2', 20])
assert.deepEqual(at(1, 'road').slice(0, 3), [2, 'road', 'Stop 2 of 2'])
assert.deepEqual(at(0, 'road').slice(0, 2), [undefined, undefined])
assert.equal(stoppedStatus({ part: 1, parts: 3 }, false), 'Guidance stopped on leg 2 of 3. Location is off.')
assert.equal(stoppedStatus({ part: 0, parts: 3 }, true), 'Guidance stopped at stop 1 of 2. Location is off.')
console.log('Trip words and time line prefixes for trips passed')

// The service store, consent key and error classes, with example.org values and no network.
{
  const memory = () => {
    const map = new Map()
    return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) }
  }
  const storage = memory()
  assert.equal(isKey(fixtureKey), true)
  assert.equal(isKey(rotatedKey), true)
  assert.equal(isKey(fixtureKey.slice(0, 42)), false)
  assert.equal(isKey(fixtureKey + '='), false)
  assert.equal(readPairing(storage), null, 'Nothing is paired at first')
  assert.throws(() => writePairing({ key: 'short' }, storage), /This key is not complete/)
  writePairing({ key: fixtureKey }, storage)
  assert.equal(readPairing(storage).key, fixtureKey)
  clearPairing(storage)
  assert.equal(readPairing(storage), null, 'Unpairing removes the entry')
  storage.setItem('navigation-service-v1', '{"key":"nope"}')
  assert.equal(readPairing(storage), null, 'A damaged entry is not a pairing')

  // Check 3 (web): a page served over plain http on another host refuses to pair.
  assert.equal(canPair(new URL('https://nav.example.org/')), true)
  assert.equal(canPair(new URL('http://nav.example.org/')), false)
  assert.equal(canPair(new URL('http://127.0.0.1:5464/')), true)
  assert.equal(canPair(new URL('http://localhost/')), true)

  // Check 7 (web): consent is remembered for a host and a kind.
  assert.notEqual(consentKey('nav.example.org', 'route'), consentKey('other.example.org', 'route'))
  assert.notEqual(consentKey('nav.example.org', 'route'), consentKey('nav.example.org', 'stops'))
  assert.notEqual(consentKey('nav.example.org', 'postcode', 'CF'), consentKey('nav.example.org', 'postcode', 'NP'))

  // Check 8: each class says its own words.
  const host = 'nav.example.org'
  const address = 'https://nav.example.org/rendezvous/'
  const words = {
    key: [statusKind(401), 'nav.example.org did not accept this key. If the key was changed, open the new pairing link.'],
    key403: [statusKind(403), 'nav.example.org did not accept this key. If the key was changed, open the new pairing link.'],
    notFound: [statusKind(404, true), 'No service answers at https://nav.example.org/rendezvous/. Check the address, including the part after the name, such as /rendezvous/.'],
    busy: [statusKind(429), 'nav.example.org is busy. Try again in a minute.'],
    server: [statusKind(500), 'nav.example.org had a problem (500). Try again later.'],
    unreachable: ['unreachable', 'nav.example.org cannot be reached. Check your connection, and that the service is running.'],
    timeout: ['timeout', 'nav.example.org did not answer in time. Try again in a minute.'],
  }
  for (const [name, [kind, text]] of Object.entries(words)) {
    const said = failureText(kind, { host, status: name === 'server' ? 500 : undefined, address })
    assert.equal(said, text, name)
    assert.doesNotMatch(said, /Service unavailable \(/)
  }
  assert.equal(statusKind(404), 'refused', 'Another path answering 404 is not a wrong address')
  assert.equal(statusKind(400), 'refused')
  assert.equal(failureText('refused', { host, status: 400 }), 'nav.example.org refused this request (400).')
  console.log('Service store, https-only pages, consent key and error classes passed')
}

// The link the server bundle prints is read by the core as it is, for the default path, a custom path and a port.
for (const [options, service] of [
  [{ domain: 'nav.example.org', key: fixtureKey.padEnd(43, '0') }, 'https://nav.example.org/rendezvous/'],
  [{ domain: 'nav.example.org', key: rotatedKey.padEnd(43, '1'), path: '/a/b/' }, 'https://nav.example.org/a/b/'],
  [{ domain: 'https://nav.example.org/', key: fixtureKey.padEnd(43, '0'), port: 8443 }, 'https://nav.example.org:8443/rendezvous/'],
]) {
  const link = pairingLink(options)
  const read = core.pairing(link, false)
  assert.equal(read.key, options.key, 'the key survives the round trip')
  assert.equal(read.service, service, 'the service survives the round trip')
}
// The fragment is taken out of the address bar and the history entry at once, and held for the page.
{
  const key = fixtureKey.padEnd(43, '0')
  const calls = []
  const where = { hash: '#pair=' + key + '&service=%2Frendezvous%2F', pathname: '/', search: '' }
  takeFragment(where, { replaceState: (...args) => calls.push(args) })
  assert.deepEqual(calls, [[null, '', '/']], 'the history entry is replaced without the fragment')
  assert.equal(incoming(), 'pair=' + key + '&service=%2Frendezvous%2F')
  dropIncoming()
  assert.equal(incoming(), null)
  takeFragment({ hash: '#other', pathname: '/', search: '' }, { replaceState: () => assert.fail('an unrelated fragment is left alone') })
}
console.log('The bundle\'s pairing link reads in the core, and a fragment is taken out of the address bar and history')
