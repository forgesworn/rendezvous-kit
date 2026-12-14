import assert from 'node:assert/strict'
import { gunzipSync } from 'node:zlib'
import { openFootpaths } from '../footpath-kit/index.js'
import { footpathFixture } from '../scripts/footpath-fixture.mjs'
import { createTimetable } from './index.js'
const day = Date.UTC(2026, 0, 1) / 1000
const at = (minutes) => (day + minutes * 60) * 1000
const pack = {
  version: 1,
  days: [day],
  stops: [
    [5347700, -226000, 'City'],
    [5347700, -223000, 'West'],
    [5347700, -222900, 'East'],
    [5347700, -229000, 'Port'],
  ],
  paths: [
    [[], [0, 1, -1, 1, 2, -1]],
    [[], [2, 1, -1, 3, 2, -1]],
    [[], [0, 1, -1, 3, 2, -1]],
  ],
  runs: [
    [0, 'BUS', '14', 'West', [0, 0, 300, 300], [600, 1]],
    [1, 'TRAM', 'Red', 'Port', [0, 0, 600, 600], [1200, 1, 2400, 1]],
    [2, 'BUS', '22', 'Port', [0, 0, 2400, 2400], [780, 1]],
  ],
}
const city = { lat: 53.477, lon: -2.26 },
  bank = { lat: 53.477, lon: -2.23 },
  port = { lat: 53.477, lon: -2.29 }
const direct = createTimetable(pack)
const footpaths = openFootpaths(gunzipSync(footpathFixture))
const s = createTimetable(pack, { footpaths })
assert.equal(direct.journeys(city, port, { leaveAt: at(0) })[0].arrival, at(30))
for (const options of [{ leaveAt: at(0) }, { arriveBy: at(60) }]) {
  const [route] = s.journeys(city, port, options)
  assert.deepEqual(
    route.legs.map((l) => l.service),
    ['22'],
  )
}
assert.equal(s.journeys(city, port, { arriveBy: at(40) }).length, 0)
const [trip] = s.journeys(bank, port, { leaveAt: at(5) })
assert.equal(trip.departure, at(24))
assert.equal(trip.arrival, at(50))
assert.equal(trip.legs[0].walk.steps, true)
assert.ok(trip.legs[0].coordinates.length > 5)
assert.deepEqual(s.journeys(bank, port, { arriveBy: at(51) })[0], { ...trip, requiredMinutes: 27 })
const [summary] = s.journeys(bank, port, { arriveBy: at(51), geometry: false })
assert.equal(summary.departure, trip.departure)
assert.equal(summary.legs[0].coordinates.length, 0)
assert.equal(s.journeys({ lat: 53.477, lon: -2.2285 }, port, { arriveBy: at(60) }).length, 0)
const [last] = s.journeys(city, { lat: 53.477, lon: -2.229 }, { arriveBy: at(30) })
assert.equal(last.arrival, at(29))
assert.equal(last.legs.at(-1).walk.steps, true)
console.log('Footpath times and geometry changed access, egress and transfer eligibility in both directions')
