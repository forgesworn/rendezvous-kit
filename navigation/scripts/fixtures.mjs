// Synthetic router responses and traffic snapshots around public Cardiff
// landmarks. Shapes are drawn by hand, not taken from any person's journey.
import { readFileSync } from 'node:fs'
import { gunzipSync, gzipSync } from 'node:zlib'
import { encodeLine } from '../../scripts/route-fixture.mjs'

const rad = Math.PI / 180
export function metres(a, b) {
  const dLat = (b[0] - a[0]) * rad
  const dLon = (b[1] - a[1]) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLon / 2) ** 2
  return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)))
}

/** Densify corners every ~25 m and record where each corner lands. */
function densify(corners) {
  const path = [corners[0]]
  const at = [0]
  for (let i = 1; i < corners.length; i++) {
    const [a, b] = [corners[i - 1], corners[i]]
    const n = Math.max(1, Math.round(metres(a, b) / 25))
    for (let k = 1; k <= n; k++) path.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n])
    at.push(path.length - 1)
  }
  return { path, at }
}

/**
 * A Valhalla trip over `corners`, with one manoeuvre per corner.
 * `turns[i]` describes the manoeuvre at corner i (the last is arrival).
 */
export function trip(corners, turns, { speed = 8, toll = false, motorway = false } = {}) {
  const { path, at } = densify(corners)
  const length = (from, to) => {
    let m = 0
    for (let i = from; i < to; i++) m += metres(path[i], path[i + 1])
    return m
  }
  const maneuvers = turns.map((turn, i) => {
    const end = i + 1 < at.length ? at[i + 1] : at[i]
    const m = i + 1 < at.length ? length(at[i], end) : 0
    return {
      type: turn.type,
      instruction: turn.text,
      verbal_pre_transition_instruction: turn.speech ?? turn.text,
      ...(turn.street ? { street_names: [turn.street] } : {}),
      ...(turn.exit ? { roundabout_exit_count: turn.exit } : {}),
      ...(turn.towards ? { sign: { exit_toward_elements: [{ text: turn.towards }] } } : {}),
      ...(toll && i === 1 ? { toll: true } : {}),
      ...(motorway && i === 1 ? { highway: true } : {}),
      length: m / 1000,
      time: m / speed,
      begin_shape_index: at[i],
      end_shape_index: end,
    }
  })
  const total = length(0, path.length - 1)
  return {
    path,
    trip: {
      summary: { time: total / speed, length: total / 1000, has_toll: toll, has_highway: motorway, has_ferry: false },
      legs: [{ shape: encodeLine(path.map(([lat, lon]) => ({ lat, lon }))), maneuvers }],
    },
  }
}

export const castle = { name: 'Cardiff Castle', lat: 51.4822, lon: -3.1812 }
export const senedd = { name: 'Senedd, Cardiff Bay', lat: 51.4643, lon: -3.1631 }

/** The gateway's lane extension for `path` (latitude first): one row per
 * `[index, lanes]`, located on the decoded shape. `{ off: true }` moves a
 * row off its point, which both decoders must skip. */
export function laneRows(path, rows) {
  const six = (n) => Math.round(n * 1e6) / 1e6
  return rows.map(([index, lanes, { off = false } = {}]) => ({
    geometry_index: index,
    location: [six(path[index][1]) + (off ? 1e-5 : 0), six(path[index][0])],
    lanes,
  }))
}

const lane = (indications, chosen) => ({ indications, active: !!chosen, valid: !!chosen, ...(chosen ? { valid_indication: chosen } : {}) })
const possible = (indications, chosen) => ({ indications, active: false, valid: true, valid_indication: chosen })

/** The first bay drive with lane diagrams: at the right turn, between turns,
 * at the left turn (with an unmarked lane), one row off the shape and one
 * whose lanes cannot be trusted. */
export function bayLanes() {
  const { paths, response } = bayDrives()
  const turns = response.trip.legs[0].maneuvers.map((m) => m.begin_shape_index)
  const mid = Math.round((turns[2] + turns[3]) / 2)
  const trip = structuredClone(response.trip)
  trip.legs[0].lane_guidance = laneRows(paths[0], [
    [turns[1], [lane(['straight']), lane(['straight', 'right'], 'right'), lane(['right'], 'right')]],
    [turns[1] + 2, [lane(['straight']), lane(['right'], 'right')], { off: true }],
    [mid, [lane(['straight'], 'straight'), lane(['straight'], 'straight'), possible(['straight', 'slight right'], 'straight')]],
    [mid + 3, [lane(['straight']), { indications: ['merge'], active: true, valid: true, valid_indication: 'merge' }]],
    [turns[3], [lane(['left'], 'left'), lane(['straight']), lane([])]],
    // Seven lanes with a split choice and every kind of lane, the widest diagram the apps must fit.
    [turns[4], [lane(['straight'], 'straight'), lane(['straight'], 'straight'), possible(['straight', 'right'], 'straight'), lane(['straight'], 'straight'),
      lane(['right']), lane(['right']), lane(['uturn'])]],
  ])
  return { paths, response: { trip, alternates: response.alternates } }
}

/** Two drives from Cardiff Castle to Cardiff Bay. */
export function bayDrives() {
  const a = trip(
    [
      [51.4821, -3.1811],
      [51.4801, -3.1789],
      [51.476, -3.17],
      [51.47, -3.168],
      [51.4651, -3.1641],
      [51.4643, -3.1632],
    ],
    [
      { type: 2, text: 'Drive south-east on Castle Street.', street: 'Castle Street' },
      { type: 10, text: 'Turn right onto Westgate Street.', street: 'Westgate Street' },
      { type: 26, text: 'Enter the roundabout and take the 2nd exit onto Bute Street.', street: 'Bute Street', exit: 2, towards: 'Cardiff Bay' },
      { type: 15, text: 'Turn left onto Bute Place.', street: 'Bute Place' },
      { type: 8, text: 'Continue onto Pierhead Street.', street: 'Pierhead Street' },
      { type: 4, text: 'You have arrived at your destination.' },
    ],
  )
  const b = trip(
    [
      [51.4821, -3.1811],
      [51.4801, -3.1789],
      [51.481, -3.165],
      [51.472, -3.158],
      [51.466, -3.158],
      [51.4643, -3.1632],
    ],
    [
      { type: 2, text: 'Drive south-east on Castle Street.', street: 'Castle Street' },
      { type: 15, text: 'Turn left onto Queen Street.', street: 'Queen Street' },
      { type: 10, text: 'Turn right onto Lloyd George Avenue.', street: 'Lloyd George Avenue' },
      { type: 8, text: 'Continue onto Roald Dahl Plass.', street: 'Roald Dahl Plass' },
      { type: 10, text: 'Turn right onto Pierhead Street.', street: 'Pierhead Street' },
      { type: 4, text: 'You have arrived at your destination.' },
    ],
    { speed: 7.2, toll: true },
  )
  return { paths: [a.path, b.path], response: { trip: a.trip, alternates: [{ trip: b.trip }] } }
}

/**
 * The bay drives between two pins set back from the road's ends, with a
 * walking reply for each gap: from the start pin to the road's start, and
 * from the road's end to the destination pin, each with a dog-leg so the walk
 * is longer than the straight gap.
 */
export function bayWalks() {
  const { paths, response } = bayDrives()
  const start = { lat: 51.4831, lon: -3.1822 }
  const end = { lat: 51.4635, lon: -3.1645 }
  const walk = (corners) =>
    trip(
      corners,
      [
        { type: 1, text: 'Walk south on the footway.' },
        { type: 10, text: 'Turn right onto the footway.' },
        { type: 4, text: 'You have arrived at your destination.' },
      ],
      { speed: 1.4 },
    )
  const first = walk([[start.lat, start.lon], [51.4824, -3.1822], paths[0][0]])
  const last = walk([paths[0].at(-1), [51.4636, -3.1634], [end.lat, end.lon]])
  return {
    paths,
    request: { from: start, to: end, mode: 'drive', alternates: true },
    response,
    firstWalk: { path: first.path, response: { trip: first.trip } },
    walk: { path: last.path, response: { trip: last.trip } },
  }
}

/**
 * A trip with two stops, each leg planned on its own: the bay drive between
 * set-back pins (with its walks), on from the Senedd's pin to a pin 40 m off
 * the road (with an alternative), then back to the castle with a toll, a
 * rough stretch and a ferry crossing marked on the manoeuvres.
 */
export function bayStops() {
  const first = bayWalks()
  const turns = [
    { type: 2, text: 'Drive south on the bay road.', street: 'Bay Road' },
    { type: 15, text: 'Turn left.', street: 'Dock Road' },
    { type: 10, text: 'Turn right.', street: 'Harbour Road' },
    { type: 4, text: 'You have arrived at your destination.' },
  ]
  const stop = { lat: 51.4545, lon: -3.17 }
  const on = trip([[51.4637, -3.1636], [51.46, -3.165], [51.456, -3.169], [51.45475, -3.16955]], turns)
  const other = trip([[51.4637, -3.1636], [51.4615, -3.1675], [51.457, -3.171], [51.45475, -3.16955]], turns, { speed: 7 })
  const back = trip([[51.4545, -3.17], [51.465, -3.176], [51.476, -3.18], [51.4821, -3.1811]], turns, { toll: true })
  back.trip.legs[0].maneuvers[1].rough = true
  back.trip.legs[0].maneuvers[2].ferry = true
  return {
    names: ['Senedd', 'Harbour Road', 'Cardiff Castle'],
    legs: [
      { request: first.request, response: first.response, firstWalk: first.firstWalk.response, walk: first.walk.response },
      { request: { from: first.request.to, to: stop, mode: 'drive', alternates: true }, response: { trip: on.trip, alternates: [{ trip: other.trip }] } },
      { request: { from: stop, to: { lat: castle.lat, lon: castle.lon }, mode: 'drive' }, response: { trip: back.trip } },
    ],
  }
}

/**
 * A Traffic Wales snapshot for the `bayStops` trip: lane works on the first option of leg 1 only (the
 * second option keeps clear of it), and an incident on leg 3. Leg 2 has none. Synthetic points.
 */
export function bayStopsBulletin(asOf) {
  return bulletin(asOf, [
    { lat: 51.472889, lon: -3.168963, kind: 'works', title: 'Bute Street: lane closed for resurfacing', times: '14/12/2026 08:00 – 15/12/2026 18:00' },
    { lat: 51.465, lon: -3.176, kind: 'event', title: 'Dock Road: broken-down vehicle', times: '' },
  ])
}

/** A Traffic Wales snapshot with one report beside the first drive. */
export function bulletin(asOf, reports) {
  return {
    version: 1,
    asOf,
    credit: 'Traffic Wales © Crown copyright ' + new Date(asOf).getUTCFullYear(),
    source: 'https://traffic.wales/rss',
    adapted: true,
    licence: 'https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/',
    reports: reports ?? [
      { lat: 51.4735, lon: -3.1692, kind: 'works', title: 'Bute Street: lane closed for resurfacing', times: '14/12/2026 08:00 – 15/12/2026 18:00' },
      { lat: 52.3, lon: -3.5, kind: 'event', title: 'A470 Rhayader: road closed both ways', times: '' },
    ],
  }
}

/** A Princes Street drive in Edinburgh, west to east, as one Valhalla trip. */
export function edinburghDrive() {
  return trip(
    [[55.9496, -3.2105], [55.9512, -3.2035], [55.9526, -3.1953], [55.9533, -3.1883]],
    [
      { type: 2, text: 'Drive east on Princes Street.', street: 'Princes Street' },
      { type: 8, text: 'Continue on Princes Street.', street: 'Princes Street' },
      { type: 8, text: 'Continue onto Waterloo Place.', street: 'Waterloo Place' },
      { type: 4, text: 'You have arrived at your destination.' },
    ],
  )
}

/** A daily Scottish road works snapshot in the scotland-v1 shape. */
export function scottishWorks(asOf, reports) {
  return {
    version: 1,
    asOf,
    lifetime: 30 * 3600000,
    interval: 'daily',
    credit: 'Contains Scottish Road Works Register data, 2026. Public sector information licensed under the Open Government Licence v3.0.',
    source: 'https://roadworks.scot/publications/scottish-road-works-register-open-data',
    adapted: true,
    licence: 'https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/',
    coverage: 'Planned and current road works on Scottish public roads. Not incidents or congestion.',
    reports: reports ?? [
      { id: 'EX001-SYNTHETIC/1', lat: 57.1497, lon: -2.0943, kind: 'works', title: 'Union Street, Aberdeen: lane closure', status: 'active', start: asOf - 3600000, end: asOf + 48 * 3600000, geometry: [[[57.1494, -2.0953], [57.1497, -2.0943], [57.1500, -2.0933]]] },
      { id: 'EX005-SYNTHETIC/1', lat: 57.1478, lon: -2.0981, kind: 'closure', title: 'Bridge Street, Aberdeen: road closed', status: 'planned', start: asOf + 3600000, end: asOf + 8 * 3600000, geometry: [[[57.1475, -2.0985], [57.1478, -2.0981]], [[57.1481, -2.0977]]] },
    ],
  }
}

/**
 * The planner's full venue and street lists, cut to central Cardiff so checks
 * stay quick: venues around the Bay, and the streets named Bute or Queen
 * Street. Both gzipped, as the service serves them.
 */
export function fullLists() {
  const map = (name) => gunzipSync(readFileSync(new URL('../../docs/map/' + name, import.meta.url)))
  const bay = (r) => r[2] > 5146000 && r[2] < 5149000 && r[3] > -319000 && r[3] < -316000
  return {
    venues: gzipSync(JSON.stringify(JSON.parse(map('venues.json.gz')).filter(bay))),
    streets: gzipSync(streetSubset(map('streets.bin.gz'), /^(Bute|Queen Street)/)),
  }
}

/** The rows of an RVS1 street index whose labels match [wanted], as a new index. */
export function streetSubset(index, wanted) {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const view = new DataView(index.buffer, index.byteOffset, index.byteLength)
  const at = (i) => view.getUint32(8 + 4 * i, true)
  const picked = []
  for (let i = 0, n = view.getUint32(4, true); i < n; i++) {
    const row = index.subarray(at(i), at(i + 1))
    if (wanted.test(decoder.decode(row.subarray(1, 1 + row[0])))) picked.push(row)
  }
  const header = 12 + 4 * picked.length
  const bytes = new Uint8Array(header + picked.reduce((sum, r) => sum + r.length, 0))
  const out = new DataView(bytes.buffer)
  bytes.set(new TextEncoder().encode('RVS1'))
  out.setUint32(4, picked.length, true)
  let offset = header
  picked.forEach((row, i) => {
    out.setUint32(8 + 4 * i, offset, true)
    bytes.set(row, offset)
    offset += row.length
  })
  out.setUint32(8 + 4 * picked.length, offset, true)
  return bytes
}
