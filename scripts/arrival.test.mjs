import assert from 'node:assert/strict'
import { arrivalPlan, duration } from '../docs/arrival.js'

for (const [minutes, label] of [
  [0, '0 min'],
  [0.5, '1 min'],
  [59, '59 min'],
  [59.2, '1 h'],
  [60 + 1e-12, '1 h'],
  [60.1, '1 h 1 min'],
  [120, '2 h'],
  [337, '5 h 37 min'],
  [1515, '25 h 15 min'],
])
  assert.equal(duration(minutes), label)

function part(minutes, extra) {
  return {
    steps: [{ minutes }, { minutes: 0 }],
    ...extra,
  }
}
const now = Date.UTC(2026, 11, 16, 23, 52)
const inMinutes = (n) => now + 60000 * n
const journey = part(5, {
  startGap: 42,
  firstWalk: { durationMinutes: 1.1 },
  endGap: 70,
  walk: { durationMinutes: 2.8 },
})
const trip = arrivalPlan([part(600), journey, journey, part(7)], [30, 12, 2], 1)
const first = trip(now, 'firstWalk', 1)
assert.equal(first.finish, inMinutes(40))
assert.equal(first.gaps, false)
assert.deepEqual(first.times, [
  [now, inMinutes(9)],
  [inMinutes(21), inMinutes(31)],
  [inMinutes(33), inMinutes(40)],
])
// The active road can be longer following a reroute. Never count the first walk twice.
assert.equal(trip(now, 'road', 6.5).finish, inMinutes(40.5))
assert.equal(trip(now, 'walk', 1.5).finish, inMinutes(32.5))
const rest = trip(inMinutes(4), 'stop', 0, { reached: now })
assert.equal(rest.leave, inMinutes(12))
assert.equal(rest.finish, inMinutes(31))
assert.equal(trip(inMinutes(12), 'stop', 0, { reached: now }).finish, rest.finish)
assert.equal(trip(inMinutes(14), 'stop', 0, { reached: now }).finish, inMinutes(33))
assert.equal(trip(now, 'road', 6, { gap: true }).gaps, true)
assert.equal(trip(now, 'road', 6, { ferry: true }), null)
assert.equal(arrivalPlan([journey, part(1, { startGap: 30 })], [0], 0)(now, 'road', 5).gaps, true)
const crossing = part(1, { steps: [{ minutes: 1, ferry: true }, { minutes: 0 }] })
assert.equal(arrivalPlan([journey, crossing], [0], 0)(now, 'road', 1), null)
assert.equal(arrivalPlan([crossing, journey], [0], 1)(now, 'road', 1).finish, inMinutes(4))
assert.equal(arrivalPlan([part(1, { endGap: 20 })], [], 0)(now, 'road', 1).gaps, true)
console.log('Whole-trip times, access, ferries, remaining stays, reroutes and midnight passed')
