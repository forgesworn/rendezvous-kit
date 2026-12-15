// Traffic-aware fair meeting points: two candidate places, two drivers and
// a walker. With equal weights and the shortest worst journey, A wins. A
// verified official 15-minute delay to A's second driver makes B win, the
// walk is unchanged, and when the delay ends the baseline returns.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createTraffic } from '../traffic-kit/index.js'
import { fairerWithTraffic } from '../docs/traffic-fairness.js'
import { compareJourneys } from '../docs/lib/planner.js'

const kit = await createTraffic(readFileSync(new URL('../docs/traffic-kit/traffic.wasm', import.meta.url)))
const NOW = 1_800_000_000_000
const HOUR = 3_600_000
const A = { name: 'Llandrindod Wells', lat: 52.2413, lon: -3.3787 }
const B = { name: 'Builth Wells', lat: 52.1489, lon: -3.4044 }
const records = [
  { venue: A, travelTimes: { 'Driver 1': 10, 'Driver 2': 20, Walker: 10 } },
  { venue: B, travelTimes: { 'Driver 1': 18, 'Driver 2': 24, Walker: 12 } },
]
const budgets = { 'Driver 1': 60, 'Driver 2': 60, Walker: 60 }
const modes = { 'Driver 1': 'drive', 'Driver 2': 'drive', Walker: 'walk' }
const delay = (over = {}) => ({
  venue: 0,
  person: 'Driver 2',
  minutes: 15,
  source: 'official',
  verified: true,
  from: NOW - HOUR,
  until: NOW + HOUR,
  reason: 'A483 closed at Howey',
  ...over,
})
const plan = (over = {}, now = NOW) => fairerWithTraffic(kit, { records, budgets, modes, delays: [delay()], ...over }, now)
const times = (ranked, venue) => ranked.find((r) => r.venue === venue).travelTimes

// Baseline: A's worst journey is 20 minutes, B's is 24.
{
  const result = plan({ delays: [] })
  assert.equal(result.winner.baseline, A)
  assert.equal(result.winner.live, A)
  assert.equal(result.winner.changed, false)
  assert.deepEqual(result.changes, [])
  assert.equal(result.nextChange, null)
}

// The delay makes A's worst journey 35 minutes, so B is now fairer.
{
  const result = plan()
  assert.equal(result.at, NOW)
  assert.equal(result.winner.baseline, A)
  assert.equal(result.winner.live, B)
  assert.equal(result.winner.changed, true)
  assert.deepEqual([result.winner.baselineIndex, result.winner.liveIndex], [0, 1])
  assert.deepEqual(result.changes, [{ venue: A, person: 'Driver 2', baseline: 20, minutes: 35, delay: 15, reason: 'A483 closed at Howey' }])
  assert.deepEqual(times(result.live, A), { 'Driver 1': 10, 'Driver 2': 35, Walker: 10 })
  assert.deepEqual(times(result.live, B), { 'Driver 1': 18, 'Driver 2': 24, Walker: 12 })
  assert.deepEqual(times(result.baseline, A), records[0].travelTimes)
  assert.deepEqual(result.live.map((r) => r.score), [24, 35])
  // The result stands until the delay ends, then must be recalculated.
  assert.equal(result.nextChange, NOW + HOUR)
  const later = plan({}, result.nextChange)
  assert.equal(later.winner.live, A)
  assert.equal(later.winner.changed, false)
  assert.deepEqual(later.changes, [])
  assert.equal(later.nextChange, null)
}

// Only verified, official delays to drives change a time.
for (const over of [{ verified: false }, { source: 'community' }, { person: 'Walker' }, { from: NOW + HOUR, until: NOW + 2 * HOUR }]) {
  const result = plan({ delays: [delay(over)] })
  assert.equal(result.winner.live, A, JSON.stringify(over))
  assert.deepEqual(result.changes, [], JSON.stringify(over))
  assert.deepEqual(result.live, result.baseline, JSON.stringify(over))
}

// Strategy, weights and time limits are kept.
{
  const total = plan({ strategy: 'min_total' })
  assert.equal(total.winner.baseline, A) // 40 against 54
  assert.equal(total.winner.live, B) // 55 against 54
  const tight = plan({ budgets: { ...budgets, 'Driver 2': 30 } })
  const a = tight.live.find((r) => r.venue === A)
  assert.equal(a.feasible, false)
  assert.deepEqual(a.extraMinutes, { 'Driver 2': 5 })
  assert.equal(tight.baseline.find((r) => r.venue === A).feasible, true)
  // Weighting Driver 1 heavily keeps B behind even with the delay: 18 x 3 = 54 > 35.
  const weighted = plan({ weights: { 'Driver 1': 3, 'Driver 2': 1, Walker: 1 } })
  assert.equal(weighted.winner.baseline, A)
  assert.equal(weighted.winner.live, A)
}

// Unreachable journeys are skipped as compareJourneys skips them, and only
// delayed journeys reach the kit, so large groups are not capped by it.
{
  const unreachable = [...records, { venue: { name: 'Rhayader' }, travelTimes: { 'Driver 1': Infinity, 'Driver 2': 30, Walker: 40 } }]
  const result = plan({ records: unreachable })
  assert.deepEqual(result.baseline.map((r) => r.venue), compareJourneys(unreachable, budgets).map((r) => r.venue))
  assert.deepEqual(result.live.map((r) => r.venue), [B, A])
  assert.equal(result.winner.live, B)
  assert.throws(() => plan({ records: unreachable, delays: [delay({ venue: 2, person: 'Driver 1' })] }), /without a time/)
  const crowd = Array.from({ length: 40 }, (_, i) => 'Person ' + i)
  const many = Array.from({ length: 30 }, (_, v) => ({ venue: { name: 'Place ' + v }, travelTimes: Object.fromEntries(crowd.map((p, i) => [p, 10 + v + i])) }))
  const big = fairerWithTraffic(kit, { records: many, budgets: Object.fromEntries(crowd.map((p) => [p, 120])), modes: Object.fromEntries(crowd.map((p) => [p, 'drive'])) }, NOW)
  assert.equal(big.winner.baselineIndex, 0)
  // Two records sharing one venue object are still told apart.
  const shared = [records[0], { venue: A, travelTimes: { 'Driver 1': 18, 'Driver 2': 24, Walker: 12 } }]
  const twice = plan({ records: shared })
  assert.deepEqual([twice.winner.baselineIndex, twice.winner.liveIndex, twice.winner.changed], [0, 1, true])
  // Two records sharing one times object tie at baseline, so the first
  // leads; a delay to the first makes the second fairer.
  const times = { 'Driver 1': 10, 'Driver 2': 20, Walker: 10 }
  const same = plan({ records: [{ venue: A, travelTimes: times }, { venue: B, travelTimes: times }] })
  assert.deepEqual([same.winner.baselineIndex, same.winner.liveIndex, same.winner.changed], [0, 1, true])
  assert.equal(same.winner.live, B)
  assert.deepEqual(times, { 'Driver 1': 10, 'Driver 2': 20, Walker: 10 })
}

// Damaged input is refused rather than ignored, and a delay cannot name its
// own journey id to move to another place or person.
assert.throws(() => plan({ delays: [delay({ person: 'Nobody' })] }), /unknown journey/)
assert.throws(() => plan({ delays: [delay({ venue: 5 })] }), /unknown journey/)
assert.throws(() => plan({ delays: [delay({ minutes: 0 })] }), /Invalid journeys or delays/)
assert.throws(() => plan({ modes: { 'Driver 1': 'drive', Walker: 'walk' } }), /needs a mode/)
assert.throws(() => plan({}, Number.NaN), /finite/)
assert.deepEqual(plan({ delays: [delay({ journey: '1/0' })] }).changes.map((c) => [c.venue, c.person]), [[A, 'Driver 2']])

console.log('Traffic-aware fairness: a verified 15-minute delay moves the meeting from A to B, the walk is unchanged and expiry restores A')
