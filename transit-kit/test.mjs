import assert from 'node:assert/strict'
import { createTimetable } from './index.js'

const day = Date.parse('2026-03-28T00:00:00Z') / 1000
const at = (minutes) => (day + minutes * 60) * 1000
const feed = {
  version: 1,
  days: [day, day + 82800, day + 82800 + 86400],
  stops: [
    [5350000, -233000, 'Hall'],
    [5350100, -230000, 'North'],
    [5350100, -229900, 'South'],
    [5350000, -227000, 'Park'],
  ],
  paths: [
    [
      [5350000, -233000, 150, 1700, -50, 1300],
      [0, 1, 0, 1, 2, 2],
    ],
    [[], [2, 1, -1, 3, 2, -1]],
    [[], [0, 1, -1, 3, 2, -1]],
  ],
  runs: [
    [0, 'BUS', '42', 'North', [0, 0, 600, 600], [86700, 1, 87300, 1]],
    [1, 'TRAM', 'Green', 'Park', [0, 0, 900, 900], [4740, 2, 4800, 2]],
    [2, 'BUS', '1', 'Park', [0, 0, 3600, 3600], [86580, 1]],
  ],
}
const from = { lat: 53.5, lon: -2.33 },
  to = { lat: 53.5, lon: -2.27 }
const schedule = createTimetable(feed)
const options = schedule.journeys(from, to, { leaveAt: at(1440) })
const [first, other] = options
assert.equal(options.length, 2)
assert.equal(first.arrival, at(1475))
assert.equal(first.departure, at(1443))
assert.deepEqual(
  first.legs.map((l) => l.mode),
  ['BUS', 'WALK', 'TRAM'],
)
assert.deepEqual(first.legs[0].coordinates, [
  [-2.33, 53.5],
  [-2.313, 53.5015],
  [-2.3, 53.501],
])
assert.equal(first.legs.at(-1).coordinates.length, 0)
assert.equal(other.legs[0].service, '1')
const [back] = schedule.journeys(from, to, { arriveBy: at(1480), geometry: false })
assert.equal(back.departure, first.departure)
assert.equal(back.requiredMinutes, 37)
assert.equal(back.durationMinutes, 32)
assert.equal(back.legs[0].coordinates.length, 0)
assert.deepEqual(schedule.journeys(from, to, { arriveBy: at(1474) }), [])
assert.deepEqual(schedule.journeys(from, to, { leaveAt: at(1444) }), [])
assert.deepEqual(schedule.journeys(to, from, { leaveAt: at(1440) }), [])
assert.deepEqual(schedule.journeys(from, to, { leaveAt: at(2880) }), [])
assert.throws(() => schedule.journeys(from, to, {}))
const blocked = structuredClone(feed)
blocked.paths[0][1][4] = 1
assert.equal(createTimetable(blocked).journeys(from, to, { leaveAt: at(1440) }).length, 1)
blocked.paths[0][1][5] = 99
assert.throws(() => createTimetable(blocked))
console.log('Timetable calendars, overnight transfers, permissions, deadlines and partial shapes passed')
const otherBus = structuredClone(feed)
otherBus.runs.push([2, 'BUS', '2', 'Park', [0, 0, 3600, 3600], [86520, 1]])
assert.equal(createTimetable(otherBus).journeys(from, to, { arriveBy: at(1510) }).length, 3)
