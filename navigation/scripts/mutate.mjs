// Feed damaged and hostile inputs to every core entry point. Each must
// return an ordinary error or a result; a Wasm trap fails the check.
//   node navigation/scripts/mutate.mjs [rounds per input, default 1500]
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { loadCore } from '../web/core.js'
import { bayLanes, bulletin, castle, scottishWorks, senedd } from './fixtures.mjs'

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
  await attempt('postcode', () => {
    core.postcodeArea(trickyText())
    core.postcodeArea(pick(['CF99 1SN', '', 'ZZ', '\ud800', '9'.repeat(300)]))
    core.postcodeMatch(variant(pack), pick(['CF99 1SN', 'CF10', '', 'é']))
  })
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
