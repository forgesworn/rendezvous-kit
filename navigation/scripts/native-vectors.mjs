// Records calls through the WebAssembly core and their exact output text, so
// every native host (C, JNI, Swift) can replay them through the same C ABI.
//
//   node navigation/scripts/native-vectors.mjs           rewrite navigation/native/vectors.tsv
//   node navigation/scripts/native-vectors.mjs --check   fail if the file is stale
//
// One call per line, fields separated by tabs: the operation, then its
// arguments, then the expected output. JSON never contains a raw tab or
// newline, and plain-text arguments are checked for them, so no host needs a
// JSON parser to read the file. Constructors expect `ok` or the error text.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { prepareTrack } from '../../map-kit/index.js'
import { bayDrives, bayLanes, bayStops, bayWalks, bulletin, castle, edinburghDrive, scottishWorks, senedd, streetSubset, trip } from './fixtures.mjs'

const target = new URL('../native/vectors.tsv', import.meta.url)
const { instance } = await WebAssembly.instantiate(readFileSync(new URL('../web/core.wasm', import.meta.url)))
const x = instance.exports
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })

const put = (text) => {
  const data = text instanceof Uint8Array ? text : encoder.encode(text)
  const ptr = x.nav_alloc(data.length)
  new Uint8Array(x.memory.buffer, ptr, data.length).set(data)
  return [ptr, data.length]
}
const take = (buf) => {
  const view = new DataView(x.memory.buffer)
  const text = decoder.decode(new Uint8Array(x.memory.buffer, view.getUint32(buf, true), view.getUint32(buf + 4, true)))
  x.nav_buffer_free(buf)
  return text
}
const call = (fn, inputs, ...rest) => {
  const held = inputs.map(put)
  try {
    return fn(...held.flat(), ...rest)
  } finally {
    for (const [ptr, len] of held) x.nav_dealloc(ptr, len)
  }
}

const lines = []
const field = (v) => {
  const text = typeof v === 'string' ? v : typeof v === 'number' ? String(v) : JSON.stringify(v)
  assert.ok(!/[\t\n\r]/.test(text), 'A field holds a tab or newline: ' + text.slice(0, 60))
  return text
}
const record = (...fields) => lines.push(fields.map(field).join('\t'))
const handles = new Map()
const made = (name, ptr) => {
  if (!ptr) return take(x.nav_error())
  handles.set(name, ptr)
  return 'ok'
}

const routeRequest = (input) => {
  const out = take(call(x.nav_route_request, [field(input)]))
  record('route_request', input, out)
  return out
}
const planNew = (name, request, response) => record('plan_new', name, request, response, made(name, call(x.nav_plan_new, [field(request), field(response)])))
const planSummary = (name) => record('plan_summary', name, take(x.nav_plan_summary(handles.get(name))))
const planTraffic = (name, snapshot, now, source) =>
  record('plan_traffic', name, snapshot, now, source, take(call((p, l) => x.nav_plan_traffic(handles.get(name), p, l, now, source), [field(snapshot)])))
const planJourney = (name, index, title) => {
  const out = take(call((p, l) => x.nav_plan_journey(handles.get(name), index, p, l), [title]))
  record('plan_journey', name, index, title, out)
  return out
}
const stageCode = { firstWalk: 0, road: 1, walk: 2, bad: 7 }
const planWalkRequest = (name, index, stage) =>
  record('plan_walk_request', name, index, stageCode[stage], take(x.nav_plan_walk_request(handles.get(name), index, stageCode[stage])))
const planWalk = (name, index, stage, response) =>
  record('plan_walk', name, index, stageCode[stage], response, take(call((p, l) => x.nav_plan_walk(handles.get(name), index, stageCode[stage], p, l), [field(response)])))
const free = (op, name, fn) => {
  fn(handles.get(name))
  handles.delete(name)
  record(op, name)
}
const guideNew = (name, journey) => record('guide_new', name, journey, made(name, call(x.nav_guide_new, [field(journey)])))
const guideOpen = (name, journey, stage) =>
  record('guide_open', name, journey, stageCode[stage], made(name, call((p, l) => x.nav_guide_open(p, l, stageCode[stage]), [field(journey)])))
const guideReroute = (name, lat, lon) => record('guide_reroute', name, lat, lon, take(x.nav_guide_reroute(handles.get(name), lat, lon)))
const guideReplace = (name, request, response) =>
  record('guide_replace', name, request, response, take(call((a, b, c, d) => x.nav_guide_replace(handles.get(name), a, b, c, d), [field(request), field(response)])))
const guideInfo = (name) => record('guide_info', name, take(x.nav_guide_info(handles.get(name))))
const guideFix = (name, lat, lon, accuracy, time) =>
  record('guide_fix', name, lat, lon, accuracy, time, take(x.nav_guide_fix(handles.get(name), lat, lon, accuracy, time)))
const townsNew = (name, rows) => record('towns_new', name, rows, made(name, call(x.nav_towns_new, [field(rows)])))
const townsSearch = (name, query) => record('towns_search', name, query, take(call((p, l) => x.nav_towns_search(handles.get(name), p, l), [query])))
const pairing = (text, loopback) => record('pairing', loopback ? 1 : 0, text, take(call((p, l) => x.nav_pairing(p, l, loopback ? 1 : 0), [text])))
const postcodeArea = (query) => record('postcode_area', query, take(call(x.nav_postcode_area, [query])))
const mapCorridor = (route) => {
  const out = take(call(x.nav_map_corridor, [field(route)]))
  record('map_corridor', route, out)
  return JSON.parse(out)
}
const mapFollow = (step) => {
  const out = take(call(x.nav_map_follow, [field(step)]))
  record('map_follow', step, out)
  return JSON.parse(out)
}
const postcodeMatch = (pack, query) => record('postcode_match', pack, query, take(call(x.nav_postcode_match, [field(pack), query])))

// Seeded noisy fixes along a path, with reversals, a wrong turn and a
// sustained detour, ending with steady fixes on the destination.
let seed = 7
const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32)
function fixes(path, every = 14) {
  const track = prepareTrack(path)
  const out = []
  let m = 0,
    t = 1_800_000_000_000
  while (m < track.lengthMetres + 30) {
    const roll = random()
    let accuracy = Math.round((3 + random() * 25) * 10) / 10
    if (roll < 0.04) accuracy = 70
    let [lat, lon] = track.pointAt(Math.min(m, track.lengthMetres))
    lat = Math.round((lat + (random() - 0.5) * 0.00008) * 1e6) / 1e6
    lon = Math.round((lon + (random() - 0.5) * 0.00012) * 1e6) / 1e6
    if (roll > 0.96) lon = Math.round((lon + 300 / 70_000) * 1e6) / 1e6
    if (roll > 0.985) for (let k = 0; k < 6; k++) out.push([lat, Math.round((lon + (k * 20) / 70_000) * 1e6) / 1e6, 8, (t += 1000)])
    out.push([lat, lon, accuracy, t])
    t += 1000
    m += roll > 0.93 && roll <= 0.96 ? -40 : every
  }
  const end = path.at(-1)
  for (let i = 0; i < 3; i++) out.push([end[0], end[1], 4, (t += 1000)])
  return out
}

// Routes: requests and decoded plans, including a refused request.
const from = { lat: castle.lat, lon: castle.lon }
const to = { lat: senedd.lat, lon: senedd.lon }
const { response } = bayDrives()
const drive = { from, to, mode: 'drive', alternates: true }
const walk = { from: { lat: 51.4831, lon: -3.1822 }, to, mode: 'walk', alternates: true }
routeRequest(drive)
routeRequest({ ...drive, avoid: ['tolls'] })
routeRequest(walk)
routeRequest({ from: { lat: 999, lon: 0 }, to, mode: 'drive' })
planNew('drives', drive, response)
planNew('walks', walk, response)
planNew('broken', drive, { trip: { legs: 'nonsense' } })
planSummary('drives')
planSummary('walks')
// A name outside the Basic Multilingual Plane, in and out.
// A drive with lane diagrams: kept rows only, saved with the journey.
planNew('laned', drive, bayLanes().response)
const journeys = [planJourney('drives', 0, 'Senedd'), planJourney('drives', 1, 'Senedd \u{1D504}'), planJourney('walks', 0, 'Senedd'), planJourney('laned', 0, 'Senedd')]
planJourney('drives', 9, 'Nowhere')
// Empty input, which the JNI bridge passes as a null pointer.
planJourney('drives', 0, '')
routeRequest('')
planNew('empty', '', '')

// Traffic: a current Welsh bulletin, a stale one, and Scottish works matched by geometry.
const now = 1_800_000_000_000
planTraffic('drives', bulletin(now - 60000), now, 0)
planTraffic('drives', bulletin(now - 20 * 60000), now, 0)
planTraffic('drives', '', now, 0)
const edinburgh = { from: { lat: 55.9496, lon: -3.2105 }, to: { lat: 55.9533, lon: -3.1883 }, mode: 'drive' }
planNew('princes', edinburgh, { trip: edinburghDrive().trip })
planTraffic('princes', scottishWorks(now - 4 * 3600000, [
  { id: 'EX010-SYNTHETIC/1', lat: 55.9564, lon: -3.1995, kind: 'closure', title: 'Hanover Street, Edinburgh: road closed', status: 'active', start: now - 3600000, end: now + 3600000, geometry: [[[55.9520, -3.1995], [55.9609, -3.1995]]] },
  { id: 'EX011-SYNTHETIC/1', lat: 55.9524, lon: -3.1994, kind: 'works', title: '\u{1D504} Street, Edinburgh: lane closure', status: 'planned', start: now + 3600000, end: now + 7200000 },
]), now, 1)
planTraffic('princes', scottishWorks(now - 4 * 3600000), now, 7)
// First and final walks: the requests, a refused and an accepted answer for
// each, the plan's summary and the saved journey with both walks.
const bay = bayWalks()
planNew('gapped', bay.request, bay.response)
for (const stage of ['firstWalk', 'walk', 'road', 'bad']) planWalkRequest('gapped', 0, stage)
planWalkRequest('gapped', 5, 'walk')
planWalkRequest('drives', 0, 'walk')
planWalk('gapped', 0, 'walk', { trip: { ...bay.walk.response.trip, summary: { ...bay.walk.response.trip.summary, time: 0 } } })
planWalk('gapped', 0, 'walk', bay.firstWalk.response)
planWalk('gapped', 0, 'walk', bay.walk.response)
planWalk('gapped', 0, 'walk', bay.walk.response)
planWalk('gapped', 0, 'firstWalk', bay.firstWalk.response)
planWalk('gapped', 1, 'firstWalk', '')
planWalkRequest('gapped', 0, 'firstWalk')
planSummary('gapped')
const staged = planJourney('gapped', 0, 'Senedd')
free('plan_free', 'gapped', x.nav_plan_free)
free('plan_free', 'princes', x.nav_plan_free)
free('plan_free', 'drives', x.nav_plan_free)
free('plan_free', 'walks', x.nav_plan_free)
free('plan_free', 'laned', x.nav_plan_free)

// Following: noisy fixes through each saved journey, then a reset.
journeys.forEach((journey, i) => {
  const name = 'guide' + i
  guideNew(name, journey)
  guideInfo(name)
  const path = JSON.parse(journey).path
  const all = fixes(path, i === 2 ? 6 : 14)
  for (const [lat, lon, accuracy, time] of all) guideFix(name, lat, lon, accuracy, time)
  record('guide_reset', name)
  x.nav_guide_reset(handles.get(name))
  for (const [lat, lon, accuracy, time] of all.slice(0, 5)) guideFix(name, lat, lon, accuracy, time + 600000)
  free('guide_free', name, x.nav_guide_free)
})
// Each stage of the walked journey, its fixes, and new routes for a stage:
// one that fits and one that ends too far from the final walk.
const stagedJourney = JSON.parse(staged)
for (const stage of ['firstWalk', 'road', 'walk']) {
  const name = 'stage-' + stage
  guideOpen(name, staged, stage)
  guideInfo(name)
  const path = stage === 'road' ? stagedJourney.path : stagedJourney[stage].path
  for (const [lat, lon, accuracy, time] of fixes(path, stage === 'road' ? 40 : 6)) guideFix(name, lat, lon, accuracy, time)
  const mid = path[Math.floor(path.length / 2)]
  const here = [Math.round((mid[0] + 0.0005) * 1e6) / 1e6, mid[1]]
  guideReroute(name, here[0], here[1])
  const ask = JSON.parse(take(x.nav_guide_reroute(handles.get(name), here[0], here[1])))
  const end = path.at(-1)
  const turns = [{ type: 1, text: 'Head south.' }, { type: 10, text: 'Turn right.' }, { type: 4, text: 'You have arrived.' }]
  guideReplace(name, ask, { trip: trip([here, mid, [end[0] - 0.0004, end[1]]], turns).trip })
  guideReplace(name, ask, { trip: trip([here, mid, end], turns).trip })
  guideInfo(name)
  free('guide_free', name, x.nav_guide_free)
}
guideOpen('stage-missing', JSON.stringify({ ...stagedJourney, firstWalk: undefined }), 'firstWalk')
guideOpen('stage-bad', staged, 'bad')
guideOpen('stage-disconnected', { ...stagedJourney, walk: { ...stagedJourney.walk, path: stagedJourney.firstWalk.path } }, 'road')
guideNew('empty-guide', '')
guideNew('bad-guide', { mode: 'drive', path: [] })
guideNew('bad-guide-text', 'nonsense')
// Lane diagrams are kept only on a drive.
guideNew('walk-lanes', { ...JSON.parse(journeys[3]), mode: 'walk' })

// Places: a slice of the town directory, searches and postcodes.
const rows = JSON.parse(gunzipSync(readFileSync(new URL('../../docs/map/cities.json.gz', import.meta.url))))
// Every town the searches below could reach by name, and a thin sample of the rest.
const names = /^(cardiff|newport|st|saint|llan|ystrad|z|cork|derry|lond|a|glasgow|ē|𝔄)/i
townsNew('towns', rows.filter((r, i) => (names.test(r[0]) && (r[1] === 'GB' || r[1] === 'IE' || i % 20 === 0)) || i % 2000 === 0))
for (const q of ['Cardiff', 'cardiff, uk', 'Newport', 'St Davids', 'Saint Ives', 'Llandudno', 'Ystrad', 'Zürich', 'Cork, IE', 'Derry', 'Lond', 'a', 'Glasgow scotland', 'Ēre', '\u{1D504}'])
  townsSearch('towns', q)
townsSearch('towns', '')
free('towns_free', 'towns', x.nav_towns_free)
townsNew('bad-towns', { rows: 'nonsense' })
townsNew('empty-towns', '')

// Street and landmark search: public landmarks and town-centre streets in
// Cardiff and central London, cut from the bundled files. Street index rows
// are self-contained, so a subset keeps the original bytes and order.
const directoryNew = (name, towns, landmarks, streets, complete = false) =>
  record('directory_new', name, towns, landmarks, Buffer.from(streets).toString('hex'), complete ? '1' : '0',
    made(name, call(x.nav_directory_new, [field(towns), field(landmarks), streets], complete ? 1 : 0)))
const directorySearch = (name, query) =>
  record('directory_search', name, query, take(call((p, l) => x.nav_directory_search(handles.get(name), p, l), [field(query)])))
const near = (lat, lon) => lat > 51.45 && lat < 51.52 && lon > -3.22 && lon < -3.14 || lat > 51.49 && lat < 51.53 && lon > -0.16 && lon < -0.1
const landmarkRows = JSON.parse(gunzipSync(readFileSync(new URL('../../docs/map/landmarks.json.gz', import.meta.url))))
const someLandmarks = landmarkRows.filter((r) => near(r[2] / 1e5, r[3] / 1e5))
const mapFile = (name) => gunzipSync(readFileSync(new URL('../../docs/map/' + name, import.meta.url)))
const streets = streetSubset(mapFile('centres.bin.gz'), /^(Queen Street|St Mary Street|Saint Mary Street|Westgate Street|Castle Street|Bute Street|Strand|Trafalgar Square|Whitehall|Charing Cross Road|High Street)$/)
const placeTowns = JSON.stringify(rows.filter((r, i) => /^(Cardiff|London|Westminster|Penarth|Newport)$/.test(r[0]) || i % 4000 === 0))
directoryNew('places', placeTowns, JSON.stringify(someLandmarks), streets)
for (const text of [
  'Cardiff Castle', 'cardiff ca', 'The Senedd', 'Queen Street, Cardiff', 'Queen St Cardiff', '10 Queen Street, Cardiff',
  'St Mary Street, Cardiff', 'Saint Mary Street Cardiff', 'Cardiff Central station', 'British Museum', 'Trafalgar Square, London',
  'Strand London', 'Tŷ', 'Ca', 'c', '51.4816, -3.1791', 'CF10 3NP', '\u{1D504}\u0301 Street, Cardiff', '',
])
  directorySearch('places', { text })
directorySearch('places', { text: 'Museum', near: { lat: 51.4822, lon: -3.1812 } })
directorySearch('places', { text: 'Castle', near: { lat: 91, lon: 0 } })
directorySearch('places', { near: { lat: 51.4822, lon: -3.1812 } })
directorySearch('places', 'nonsense')
free('directory_free', 'places', x.nav_directory_free)
directoryNew('towns-only', placeTowns, '', new Uint8Array())
directorySearch('towns-only', { text: 'Cardiff Castle' })
free('directory_free', 'towns-only', x.nav_directory_free)
// The planner's full lists, joined as the planner joins them once both are
// loaded: venues near Cardiff's centre and Westminster, and streets whose
// names start with the searched ones, so longer names can match.
const inner = (lat, lon) => lat > 51.47 && lat < 51.49 && lon > -3.19 && lon < -3.16 || lat > 51.495 && lat < 51.51 && lon > -0.135 && lon < -0.12
const venueRows = JSON.parse(gunzipSync(readFileSync(new URL('../../docs/map/venues.json.gz', import.meta.url))))
const someVenues = venueRows.filter((r) => inner(r[2] / 1e5, r[3] / 1e5) || /^(Senedd|Wales Millennium Centre)$/.test(r[0]))
const fullStreets = streetSubset(mapFile('streets.bin.gz'), /^(Queen Street|Queen Square|St Mary Street|Saint Mary Street|Westgate Street|Bute (Street|Terrace|Place)|Strand|Whitehall|The Hayes|Hayes)/)
directoryNew('complete', placeTowns, JSON.stringify(someVenues), fullStreets, true)
for (const text of [
  'Senedd', 'Wales Millennium Centre', 'Queen Street, Cardiff', 'Queen St Cardiff', 'Bute', 'Bute Street, Cardiff', 'The Hayes, Cardiff',
  'Hayes', '10 Queen Street, Cardiff', 'Whitehall', 'Cardiff Central station', 'Strand London', 'Cardiff', 'Ca', '',
])
  directorySearch('complete', { text })
directorySearch('complete', { text: 'Queen Street', near: { lat: 51.4822, lon: -3.1812 } })
directorySearch('complete', { text: 'Westgate', near: { lat: 51.4822, lon: -3.1812 } })
free('directory_free', 'complete', x.nav_directory_free)
directoryNew('bad-landmarks', placeTowns, '{"rows":1}', new Uint8Array())
directoryNew('bad-landmark-json', placeTowns, '[["Castle","castle",5148000,-318000],', new Uint8Array(), true)
directoryNew('bad-streets', placeTowns, '[]', streets.subarray(0, 40))
directoryNew('bad-towns', 'nonsense', '[]', streets)

const pack = [['CF10 3NP', 'Cardiff', 51.4816, -3.1791], ['CF10 1AA', 'Cardiff', 51.48, -3.17]]
for (const q of ['CF10 3NP', 'cf103np', 'SW1A 0AA', 'CF10', 'Cardiff', ' ec1a 1bb ', 'AB1C 1AA', '']) {
  postcodeArea(q)
  postcodeMatch(pack, q)
}
// The street map's corridor: the squares along the fixture drive, coarse levels first.
{
  const squares = mapCorridor(bayDrives().paths[0])
  assert.deepEqual([...new Set(squares.map((q) => q[0]))], [10, 12, 14, 15], 'the corridor holds the four levels, coarse first')
  assert.ok(squares.every((q) => q.length === 3 && Number.isInteger(q[1]) && Number.isInteger(q[2])))
  assert.deepEqual(squares, mapCorridor(bayDrives().paths[0]), 'a route always gives the same squares')
  mapCorridor([[51.48, -3.18]])
  mapCorridor([])
  mapCorridor([[91, 0]])
  mapCorridor('nonsense')
}
// The follow camera: bearing from course or route, small turns ignored, zoom by speed with a 4 s hold, the
// manoeuvre's zoom, and the fixed zooms for a bike and on foot.
{
  const run = (steps) => {
    let state
    return steps.map((s) => {
      const out = mapFollow(state ? { ...s, state } : s)
      state = out.state
      return out
    })
  }
  const kmh = (n) => n / 3.6
  const bearings = run([
    { now: 1000, speed: 10, course: 90, route: 10 },
    { now: 2000, speed: 10, course: 92, route: 10 },
    { now: 3000, speed: 1, course: 200, route: 90 },
    { now: 4000, speed: 1, course: 200, route: 135 },
    { now: 5000, speed: 1, course: 200, route: 135 },
    { now: 6000, speed: 1, course: 200 },
  ])
  assert.deepEqual(bearings.map((b) => b.bearing), [90, 90, 90, 135, 135, 135])
  for (const [speed, zoom] of [[20, 17], [45, 16.5], [70, 16], [100, 15.25], [120, 14.75]])
    assert.equal(run([{ now: 1000, speed: kmh(speed), course: 0 }])[0].zoom, zoom, speed + ' km/h')
  const held = run([
    { now: 1000, speed: kmh(20), course: 0 },
    { now: 2000, speed: kmh(120), course: 0 },
    { now: 5000, speed: kmh(120), course: 0 },
    { now: 6100, speed: kmh(120), course: 0 },
  ])
  assert.deepEqual(held.map((h) => h.zoom), [17, 17, 17, 14.75], 'a new band applies after four seconds')
  const near = run([
    { now: 1000, speed: 25, course: 0, ahead: 240 },
    { now: 2000, speed: 25, course: 0, ahead: 300 },
    { now: 7000, speed: 25, course: 0, ahead: 300 },
  ])
  assert.deepEqual(near.map((n) => n.zoom), [16.5, 16.5, 15.25], 'near the manoeuvre, then back to the speed zoom')
  assert.equal(run([{ now: 1000, speed: 8, course: 0, mode: 'bike' }])[0].zoom, 17)
  assert.equal(run([{ now: 1000, speed: 1.4, course: 0, mode: 'foot' }])[0].zoom, 17.5)
  mapFollow({ speed: 3 })
  mapFollow('nonsense')
}
// Pairing links: the spec's vectors, with example.org hosts and a fixture key.
{
  const key = 'fixture-key-do-not-use-00000000000000000000'
  const hand = (service) => 'evenway://pair#service=' + encodeURIComponent(service) + '&key=' + key
  for (const text of [
    `https://nav.example.org/#pair=${key}&service=%2Frendezvous%2F`,
    `https://nav.example.org/#pair=${key}`,
    `https://nav.example.org:8443/#pair=${key}&service=%2Fnav%2Fapi%2F`,
    `https://nav.example.org/#pair=${key}&service=%2Fa%20b%2F`,
    `  https://NAV.example.org/#pair=${key}  `,
    `https://nav.example.org/#pair=${key}&service=https%3A%2F%2Fother.example.org%2F`,
    `https://nav.example.org/#pair=${key}&service=%2F%2Fother.example.org%2F`,
    `https://nav.example.org/#pair=${key}&service=%2F..%2F`,
    `https://nav.example.org/#service=%2Frendezvous%2F`,
    `https://nav.example.org/#pair=${key.slice(0, 42)}`,
    `https://nav.example.org/#pair=${key.slice(0, 42)}=`,
    `https://nav.example.org/?a=1#pair=${key}`,
    `https://user:pw@nav.example.org/#pair=${key}`,
    `https://nav.example.org/#pair=${key}&pair=${key}`,
    `http://nav.example.org/#pair=${key}`,
    `http://127.0.0.1:5500/#pair=${key}`,
    `http://localhost:5500/#pair=${key}&service=%2Fr%2F`,
    hand('https://nav.example.org/rendezvous/'),
    hand('https://nav.example.org'),
    hand('http://nav.example.org/rendezvous/'),
    hand('http://127.0.0.1:5500/rendezvous/'),
    hand('https://nav.example.org/rendezvous/?x=1'),
    hand('https://user@nav.example.org/rendezvous/'),
    `evenway://pair#key=${key}`,
    key,
    key.slice(0, 42),
    'hello',
    '',
  ])
    for (const loopback of [false, true]) pairing(text, loopback)
}
// Trips with stops: legs planned one at a time and copied into a trip, its
// totals with stays, the saved itinerary, and each part followed by stage.
// Recorded last, so the calls above keep their seeded fixes.
const tripNew = (name) => record('trip_new', name, made(name, x.nav_trip_new()))
const tripSet = (name, leg, plan, index) => record('trip_set', name, leg, plan, index, take(x.nav_trip_set(handles.get(name), leg, handles.get(plan), index)))
const tripSummary = (name, stays) => {
  const out = take(call((p, l) => x.nav_trip_summary(handles.get(name), p, l), [field(stays)]))
  record('trip_summary', name, stays, out)
  return out
}
const tripRecord = (name, names, stays, index) => {
  const out = take(call((a, b, c, d) => x.nav_trip_record(handles.get(name), a, b, c, d, index), [field(names), field(stays)]))
  record('trip_record', name, names, stays, index, out)
  return out
}
const guideOpenPart = (name, saved, part, stage) =>
  record('guide_open_part', name, saved, part, stageCode[stage], made(name, call((p, l) => x.nav_guide_open_part(p, l, part, stageCode[stage]), [field(saved)])))
const stops = bayStops()
stops.legs.forEach((leg, i) => planNew('leg' + i, leg.request, leg.response))
planWalk('leg0', 0, 'firstWalk', stops.legs[0].firstWalk)
planWalk('leg0', 0, 'walk', stops.legs[0].walk)
planNew('leg-cycle', { ...stops.legs[1].request, mode: 'cycle' }, stops.legs[1].response)
tripNew('stops')
tripSet('stops', 1, 'leg0', 0)
tripSet('stops', 0, 'leg0', 0)
tripSummary('stops', [])
tripSet('stops', 1, 'leg1', 1)
tripSet('stops', 1, 'leg1', 0)
tripSet('stops', 2, 'leg-cycle', 0)
tripSet('stops', 2, 'leg2', 9)
tripSet('stops', 3, 'leg2', 0)
tripSet('stops', 2, 'leg2', 0)
for (const stays of [[15, 0], [0, 120], [121, 0], [15], [1.5, 0], '', 'nonsense']) tripSummary('stops', stays)
tripRecord('stops', stops.names.slice(1), [15, 0], 0)
tripRecord('stops', stops.names, [15], 0)
tripRecord('stops', stops.names, [15, 0], 3)
tripRecord('stops', ['Senedd \u{1D504}', ...stops.names.slice(1)], [15, 0], 1)
const saved = tripRecord('stops', stops.names, [15, 0], 0)
free('trip_free', 'stops', x.nav_trip_free)
for (const name of ['leg0', 'leg1', 'leg2', 'leg-cycle']) free('plan_free', name, x.nav_plan_free)
const itinerary = JSON.parse(saved)
itinerary.parts.forEach((part, i) => {
  for (const stage of ['firstWalk', 'road', 'walk']) {
    if (stage !== 'road' && !part[stage]) continue
    const name = 'part' + i + '-' + stage
    guideOpenPart(name, saved, i, stage)
    guideInfo(name)
    const path = stage === 'road' ? part.path : part[stage].path
    for (const [lat, lon, accuracy, time] of fixes(path, stage === 'road' ? 60 : 8)) guideFix(name, lat, lon, accuracy, time)
    // A new route for the stage that ends the second leg short of its stop.
    if (i === 1) {
      const mid = path[Math.floor(path.length / 2)]
      const here = [Math.round((mid[0] + 0.0004) * 1e6) / 1e6, mid[1]]
      guideReroute(name, here[0], here[1])
      const ask = JSON.parse(take(x.nav_guide_reroute(handles.get(name), here[0], here[1])))
      const turns = [{ type: 1, text: 'Head south.' }, { type: 10, text: 'Turn right.' }, { type: 4, text: 'You have arrived.' }]
      guideReplace(name, ask, { trip: trip([here, mid, path.at(-1)], turns).trip })
      guideReroute(name, here[0], here[1])
    }
    free('guide_free', name, x.nav_guide_free)
  }
})
guideOpenPart('part-missing', saved, 3, 'road')
guideOpenPart('stage-missing', saved, 1, 'walk')
guideOpenPart('stage-bad', saved, 0, 'bad')
guideOpenPart('version-3', { ...itinerary, version: 3 }, 0, 'road')
guideOpenPart('mixed', { ...itinerary, parts: [itinerary.parts[0], { ...itinerary.parts[1], mode: 'walk' }, itinerary.parts[2]] }, 0, 'road')
guideOpenPart('empty-part', '', 0, 'road')
guideOpen('whole-trip', saved, 'road')
// A saved trip's totals, and the minutes after each stage of a trip with no ferry.
const tripSavedSummary = (input) => record('trip_saved_summary', input, take(call(x.nav_trip_saved_summary, [field(input)])))
tripSavedSummary(saved)
tripSavedSummary({ ...itinerary, version: 3 })
tripSavedSummary('')
const noFerry = JSON.stringify({ version: 2, index: 0, stays: [15], parts: itinerary.parts.slice(0, 2) })
tripSavedSummary(noFerry)
const afterStages = (saved, prefix) =>
  JSON.parse(saved).parts.forEach((part, i) => {
    for (const stage of ['firstWalk', 'road', 'walk']) {
      if (stage !== 'road' && !part[stage]) continue
      const name = prefix + i + '-' + stage
      guideOpenPart(name, saved, i, stage)
      guideInfo(name)
      free('guide_free', name, x.nav_guide_free)
    }
  })
afterStages(noFerry, 'after')
// The ferry first: hidden on its road, shown once it is behind.
afterStages(JSON.stringify({ version: 2, index: 0, stays: [5], parts: [itinerary.parts[2], itinerary.parts[0]] }), 'ferry-first')
assert.equal(handles.size, 0, 'Every handle is released: ' + [...handles.keys()])

const text = lines.join('\n') + '\n'
if (process.argv.includes('--check')) {
  assert.equal(readFileSync(target, 'utf8'), text, 'navigation/native/vectors.tsv is stale: run node navigation/scripts/native-vectors.mjs')
  console.log(lines.length + ' native vectors are current')
} else {
  writeFileSync(target, text)
  console.log(lines.length + ' native vectors written')
}
