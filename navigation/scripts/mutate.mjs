// Feed damaged and hostile inputs to every core entry point. Each must
// return an ordinary error or a result; a Wasm trap fails the check.
//   node navigation/scripts/mutate.mjs [rounds per input, default 1500]
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { loadCore } from '../web/core.js'
import { bayLanes, bayStops, bayWalks, bulletin, castle, scottishWorks, senedd } from './fixtures.mjs'

const rounds = Number(process.argv[2] ?? 1500)
const wasm = new Uint8Array(readFileSync(new URL('../web/core.wasm', import.meta.url)))
let core = await loadCore(wasm)

// Small deterministic generator so failures replay.
let seed = 0x5eed
const rand = () => ((seed = (Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0) / 2 ** 32)
const pick = (list) => list[Math.floor(rand() * list.length)]
const odd = [
  NaN, Infinity, -Infinity, -0, 1e308, -1e308, 2 ** 53, -1, 0, 0.5, 1e-320, 4294967296, 91, -181,
  '', 'x', '\u0000', '\ud800', '\udfff\ud800', 'é'.repeat(300), '9'.repeat(400), null, true, false,
  [], {}, [[]], [[1]], [[NaN, NaN]], { version: 1 }, Array.from({ length: 70 }, () => 0),
]
// Characters whose byte length changes when lowercased, spaces of other
// widths and combining marks: the shapes that split strings badly.
const tricky = ['Ⱥ', 'Ⱦ', '\u212A', '\u2126', 'ẞ', 'ǅ', 'İ', 'ı', 'ſ', '\u00A0', '\u2009', '\u3000', 'é', 'e\u0301', ',', ' ', 'u', 'k', 'g', 'b', 'U', 'K', 'wales', 'Scotland', 'St', '.', '9', 'CF', '\ud83d\ude97']
const trickyText = () => Array.from({ length: 1 + Math.floor(rand() * 9) }, () => pick(tricky)).join('')
const hostileText = ['{', '[', '"', '[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[', '1e999', '-', '{"a":1,"a":2}', '"\\ud800"', '"\\u12"', '﻿{}', '{"a":1}x']

function walk(value, visit) {
  visit(value)
  if (value && typeof value === 'object') for (const k of Object.keys(value)) walk(value[k], visit)
}
// Replace, delete or duplicate one node of a JSON value.
function mutateValue(base) {
  const copy = structuredClone(base)
  const holders = []
  walk(copy, (v) => v && typeof v === 'object' && Object.keys(v).length && holders.push(v))
  const holder = pick(holders)
  const key = pick(Object.keys(holder))
  const r = rand()
  if (r < 0.6) holder[key] = pick(odd)
  else if (r < 0.75) Array.isArray(holder) ? holder.splice(Number(key), 1) : delete holder[key]
  else if (r < 0.9) holder[key] = structuredClone(Array.isArray(holder[key]) ? [...holder[key], ...holder[key]] : holder[key])
  else holder[key] = Array.isArray(holder) ? structuredClone(holder) : { ...holder }
  return copy
}
// Flip, cut or splice bytes.
function mutateBytes(text) {
  const bytes = new TextEncoder().encode(text)
  const r = rand()
  if (r < 0.3) return bytes.slice(0, Math.floor(rand() * bytes.length))
  const out = new Uint8Array(bytes)
  const n = 1 + Math.floor(rand() * 8)
  for (let i = 0; i < n && out.length; i++) out[Math.floor(rand() * out.length)] = Math.floor(rand() * 256)
  return out
}
function variant(base) {
  const r = rand()
  if (r < 0.55) return JSON.stringify(mutateValue(base))
  if (r < 0.95) return mutateBytes(JSON.stringify(base))
  return pick(hostileText)
}

const traps = []
let ordinary = 0
let accepted = 0
function attempt(label, fn) {
  try {
    fn()
    accepted++
  } catch (e) {
    if (e instanceof WebAssembly.RuntimeError || !(e instanceof Error) || /^(?:Released)$/.test(e.message)) {
      traps.push(label + ': ' + e)
      directory = null
      places = null
      complete = null
      return loadCore(wasm).then((fresh) => (core = fresh))
    }
    assert.ok(typeof e.message === 'string' && e.message.length > 0 && e.message.length < 300, label + ' error text: ' + e.message)
    ordinary++
  }
}

// The drive with lane diagrams, so mutated lane rows and saved lane sets are tried too.
const { response } = bayLanes()
const request = { from: castle, to: senedd, mode: 'drive', alternates: true }
const reports = bulletin(Date.now() - 60000)
const scottish = scottishWorks(Date.now() - 3600000)
const plan = core.plan(request, response)
const journey = plan.journey(0, 'Senedd')
assert.ok(journey.laneGuidance?.length, 'The fuzzed journey carries lane diagrams')
plan.free()
// A drive between pins set back from the road, with both walks checked, so
// mutated walk answers and saved walking stages are tried too.
const bay = bayWalks()
const walked = (() => {
  const p = core.plan(bay.request, bay.response)
  p.walk(0, 'firstWalk', bay.firstWalk.response)
  p.walk(0, 'walk', bay.walk.response)
  const out = p.journey(0, 'Senedd')
  p.free()
  return out
})()
assert.ok(walked.firstWalk && walked.walk, 'The fuzzed journey carries both walks')
const stages = ['firstWalk', 'road', 'walk']
// A saved trip with two stops, and plans for its legs, so trips, records and
// parts are tried too.
const stops = bayStops()
const legPlans = () =>
  stops.legs.map((leg) => {
    const p = core.plan(leg.request, leg.response)
    if (leg.firstWalk) {
      p.walk(0, 'firstWalk', leg.firstWalk)
      p.walk(0, 'walk', leg.walk)
    }
    return p
  })
const savedTrip = (() => {
  const plans = legPlans()
  const t = core.trip()
  plans.forEach((p, i) => t.set(i, p, 0))
  const out = t.record(stops.names, [15, 0], 0)
  t.free()
  for (const p of plans) p.free()
  return out
})()
assert.equal(savedTrip.parts.length, 3, 'The fuzzed trip has three parts')
const rows = JSON.parse(gunzipSync(readFileSync(new URL('../../docs/map/cities.json.gz', import.meta.url))))
const towns = Array.isArray(rows) ? rows.slice(0, 400) : rows
let directory = null
let places = null
const landmarks = JSON.parse(gunzipSync(readFileSync(new URL('../../docs/map/landmarks.json.gz', import.meta.url))))
const someLandmarks = landmarks.filter((row, i) => i % 97 === 0 || row[4] || row[6]).slice(0, 300)
const streetIndex = gunzipSync(readFileSync(new URL('../../docs/map/centres.bin.gz', import.meta.url)))
// The planner's full lists, opened once, as after the traveller downloads them.
const venueBytes = gunzipSync(readFileSync(new URL('../../docs/map/venues.json.gz', import.meta.url)))
const fullStreets = gunzipSync(readFileSync(new URL('../../docs/map/streets.bin.gz', import.meta.url)))
let complete = null
const searchy = [...tricky, '\u0301', '한', '&', "'", '\u2019', 'Street', ' St', ' Road', ' station', ' bus', ', Cardiff', ' Cardiff', '12 ', '12a ', 'the ', 'The ', 'Castle', 'Queen', 'Saint ', '-', '\n', '\u2028', '\ufeff']
const searchText = () => Array.from({ length: 1 + Math.floor(rand() * 7) }, () => pick(searchy)).join('')
const pack = [['CF99 1SN', 'Cardiff', senedd.lat, senedd.lon], ['CF10 3NP', 'Cardiff', 51.4816, -3.1791]]

for (let i = 0; i < rounds; i++) {
  await attempt('routeRequest', () => core.routeRequest(variant(request)))
  await attempt('plan', () => {
    const p = core.plan(rand() < 0.2 ? variant(request) : JSON.stringify(request), variant(response))
    try {
      p.summary()
      p.traffic(variant(reports), pick([Date.now(), NaN, -1, 1e300, reports.asOf]))
      p.traffic(variant(scottish), pick([Date.now(), NaN, -1, 1e300, scottish.asOf]), 'scotland')
      p.journey(pick([0, 1, 2, -1, 99, NaN, 2 ** 31]), pick(['Senedd', '', 'é'.repeat(500), '\ud800']))
    } finally {
      p.free()
    }
  })
  await attempt('walks', () => {
    const p = core.plan(rand() < 0.2 ? variant(bay.request) : JSON.stringify(bay.request), rand() < 0.2 ? variant(bay.response) : JSON.stringify(bay.response))
    try {
      for (let k = 0; k < 3; k++) {
        const index = pick([0, 1, 9, -1, 2 ** 31])
        const stage = pick(stages)
        attempt('walk request', () => p.walkRequest(index, stage))
        attempt('walk', () => p.walk(index, stage, variant(pick([bay.firstWalk.response, bay.walk.response]))))
      }
      p.summary()
      p.journey(0, pick(['Senedd', '', '\ud800']))
    } finally {
      p.free()
    }
  })
  await attempt('stage', () => {
    const g = core.guide(variant(walked), pick(stages))
    try {
      g.info()
      for (let k = 0; k < 4; k++) g.fix(pick([castle.lat, NaN, 91]), pick([castle.lon, Infinity]), pick([5, NaN]), pick([1000 * k, NaN]))
      const lat = pick([castle.lat, NaN, 91, -1e308])
      const lon = pick([castle.lon, Infinity, -181])
      attempt('reroute', () => g.reroute(lat, lon))
      const ask = { from: castle, to: senedd, mode: pick(['walk', 'drive', 'cycle', 'boat']) }
      attempt('replace', () => g.replace(rand() < 0.3 ? variant(ask) : JSON.stringify(ask), variant(pick([bay.walk.response, bay.response]))))
      g.info()
    } finally {
      g.free()
    }
  })
  await attempt('guide', () => {
    const g = core.guide(variant(journey))
    try {
      g.info()
      for (let k = 0; k < 6; k++) g.fix(pick([castle.lat, NaN, 91, -1e308]), pick([castle.lon, Infinity, -181]), pick([5, 0, -1, NaN, 1e308]), pick([1000 * k, -1e15, NaN, 1e300]))
    } finally {
      g.free()
    }
  })
  if (i % 5 === 0) await attempt('towns', () => {
    const t = core.towns(variant(towns))
    try {
      t.search(pick(['Cardiff', '', 'St ', 'é'.repeat(200), '\ud800', '51.4, -3.1', 'NaN, NaN', '9'.repeat(400), 'ȺȺ,\u00A0u\u212A']))
    } finally {
      t.free()
    }
  })
  await attempt('town text', () => {
    directory ??= core.towns(towns)
    directory.search(trickyText())
    directory.search(trickyText() + pick([', uk', ' wales', ',\u00A0u\u212A', ', IE', ',gb']))
  })
  await attempt('place text', () => {
    places ??= core.directory(JSON.stringify(towns), JSON.stringify(landmarks), streetIndex)
    const near = pick([undefined, castle, { lat: NaN, lon: 0 }, { lat: 1e308, lon: 0 }, { lat: -90, lon: 180 }])
    places.search(searchText(), near)
    places.search(pick(['é'.repeat(300), '9'.repeat(400) + ' Street', '\u0301'.repeat(50), '한'.repeat(80), 'a'.repeat(5000), ', , ,', '12 \n', 'Queen St\u2028, Cardiff']), near)
  })
  await attempt('complete text', () => {
    complete ??= core.directory(JSON.stringify(towns), venueBytes, fullStreets, true)
    const near = pick([undefined, castle, { lat: -90, lon: 180 }])
    complete.search(searchText(), near)
    complete.search(pick(['Bute', 'Queen Street', 'The ', 'St ', 'Saint ', '12 Queen Street, Cardiff', 'a'.repeat(5000), '\u0301'.repeat(50)]), near)
  })
  if (i % 10 === 0) await attempt('places', () => {
    const cut = new Uint8Array(streetIndex.subarray(0, rand() < 0.5 ? streetIndex.length : Math.floor(rand() * 4096)))
    for (let k = 0, n = Math.floor(rand() * 12); k < n; k++) cut[Math.floor(rand() * cut.length)] = Math.floor(rand() * 256)
    const d = core.directory(JSON.stringify(towns.slice(0, 50)), variant(someLandmarks), pick([cut, new Uint8Array(), streetIndex.subarray(0, 12)]), rand() < 0.5)
    try {
      for (let k = 0; k < 4; k++) d.search(searchText(), pick([undefined, castle]))
    } finally {
      d.free()
    }
  })
  await attempt('pairing', () => {
    core.pairing(trickyText(), true)
    core.pairing(pick(['https://a.b/#pair=' + 'x'.repeat(43), 'evenway://pair#key=&service=%', 'https://a.b/#pair=\ud800', 'http://127.0.0.1/#' + '&'.repeat(500)]), false)
  })
  await attempt('postcode', () => {
    core.postcodeArea(trickyText())
    core.postcodeArea(pick(['CF99 1SN', '', 'ZZ', '\ud800', '9'.repeat(300)]))
    core.postcodeMatch(variant(pack), pick(['CF99 1SN', 'CF10', '', 'é']))
  })
}

// Trips: legs set in any place from any option, damaged stays, names and
// records, and parts followed by stage.
for (let i = 0; i < Math.ceil(rounds / 3); i++) {
  const plans = legPlans()
  await attempt('trip', () => {
    const t = core.trip()
    try {
      for (let k = 0; k < 7; k++) attempt('trip set', () => t.set(pick([0, 1, 2, 3, 4, 5, 6, -1, 2 ** 31]), pick(plans), pick([0, 1, 2, -1, NaN, 2 ** 31])))
      attempt('trip summary', () => t.summary(rand() < 0.6 ? variant([15, 0]) : pick(['', '[]', '[0,0,0,0]', JSON.stringify(Array(5000).fill(120)), '[1e999]', '[-0]'])))
      attempt('trip record', () =>
        t.record(rand() < 0.5 ? variant(stops.names) : JSON.stringify(rand() < 0.5 ? stops.names : Array(4000).fill('é'.repeat(50))), rand() < 0.7 ? variant([15, 0]) : '[15,0]', pick([0, 1, 2, 3, -1, 2 ** 31])))
    } finally {
      t.free()
    }
  })
  for (const p of plans) p.free()
  await attempt('saved trip summary', () => core.savedTripSummary(rand() < 0.9 ? variant(savedTrip) : JSON.stringify(savedTrip)))
  await attempt('part', () => {
    const g = core.guidePart(rand() < 0.9 ? variant(savedTrip) : JSON.stringify(savedTrip), pick([0, 1, 2, 3, -1, 2 ** 31]), pick(stages))
    try {
      g.info()
      for (let k = 0; k < 4; k++) g.fix(pick([castle.lat, senedd.lat, NaN, 91]), pick([castle.lon, senedd.lon, Infinity]), pick([5, NaN]), pick([1000 * k, NaN]))
      const ask = { from: castle, to: senedd, mode: pick(['walk', 'drive', 'boat']) }
      attempt('part replace', () => g.replace(rand() < 0.3 ? variant(ask) : JSON.stringify(ask), variant(pick([bay.walk.response, bay.response]))))
      g.info()
    } finally {
      g.free()
    }
  })
}
// Null handles and outsized inputs straight through the exports, which no
// binding passes on.
{
  const { instance } = await WebAssembly.instantiate(wasm)
  const raw = instance.exports
  const read = (buf) => {
    const view = new DataView(raw.memory.buffer)
    const text = new TextDecoder().decode(new Uint8Array(raw.memory.buffer, view.getUint32(buf, true), view.getUint32(buf + 4, true)))
    raw.nav_buffer_free(buf)
    return JSON.parse(text)
  }
  // A trap here throws out of the script; an answer must be an error.
  const refused = (label, buf) => {
    assert.equal(typeof read(buf).error, 'string', label + ' is refused')
    ordinary++
  }
  const put = (text) => {
    const data = new TextEncoder().encode(text)
    const ptr = raw.nav_alloc(data.length)
    new Uint8Array(raw.memory.buffer, ptr, data.length).set(data)
    return [ptr, data.length]
  }
  const trip = raw.nav_trip_new()
  const [sp, sl] = put(JSON.stringify(Array(200000).fill(0)))
  const [np, nl] = put(JSON.stringify(Array(200000).fill('Stop')))
  const [rp, rl] = put(JSON.stringify({ ...savedTrip, parts: Array(5000).fill(savedTrip.parts[0]) }))
  refused('null trip set', raw.nav_trip_set(0, 0, 0, 0))
  refused('null plan set', raw.nav_trip_set(trip, 0, 0, 0))
  refused('null trip summary', raw.nav_trip_summary(0, sp, sl))
  refused('null trip record', raw.nav_trip_record(0, np, nl, sp, sl, 0))
  refused('empty trip summary', raw.nav_trip_summary(trip, sp, sl))
  refused('empty trip record', raw.nav_trip_record(trip, np, nl, sp, sl, 0))
  refused('null input record', raw.nav_trip_record(trip, 0, 0, 0, 0, 0))
  assert.equal(raw.nav_guide_open_part(rp, rl, 0, 1), 0, 'An outsized trip is refused')
  assert.equal(raw.nav_guide_open_part(0, 0, 0, 1), 0, 'An empty trip is refused')
  ordinary += 2
  refused('part error', raw.nav_error())
  refused('empty saved summary', raw.nav_trip_saved_summary(0, 0))
  refused('outsized saved summary', raw.nav_trip_saved_summary(rp, rl))
  raw.nav_trip_free(0)
  raw.nav_trip_free(trip)
  for (const [ptr, len] of [[sp, sl], [np, nl], [rp, rl]]) raw.nav_dealloc(ptr, len)
}

// Valid fixes in extreme sequences on a real journey.
const g = core.guide(journey)
const info = g.info()
for (let i = 0; i < rounds * 4; i++) {
  const [lat, lon] = pick(info.path)
  await attempt('fix', () => g.fix(lat + (rand() - 0.5) * pick([0, 1e-4, 1e-2, 10]), lon + (rand() - 0.5) * pick([0, 1e-4, 1e-2, 10]), pick([1, 5, 30, 51, 1e6]), pick([i * 1000, i * 1000 - 1e7, 0, Number.MAX_SAFE_INTEGER])))
}
g.free()
// A released handle is refused in JavaScript, never passed to the core.
assert.throws(() => g.info(), /Released/)

assert.deepEqual(traps, [], 'The core trapped')
console.log(ordinary + accepted + ' hostile calls: ' + ordinary + ' refused with an error, ' + accepted + ' accepted, no traps')
