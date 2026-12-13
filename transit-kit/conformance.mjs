import assert from 'node:assert/strict'
import { createTimetable } from './index.js'
// Independent reference search on a small network. The stops are too far
// apart for walking between them. Enumerate every trip and transfer.
const day = Date.UTC(2026, 0, 4) / 1000
const pins = Array.from({ length: 5 }, (_, i) => ({ lat: 53.5, lon: (i * 2500 - 230000) / 1e5 }))
const stops = pins.map(({ lat, lon }, i) => [Math.round(lat * 1e5), Math.round(lon * 1e5), String(i)])
const paths = [],
  runs = [],
  connections = []
for (const [i, seq] of [
  [0, 1, 2],
  [0, 3],
  [1, 4],
  [3, 4],
  [4, 2, 0],
  [1, 2, 3],
  [2, 3, 0],
  [0, 4],
].entries()) {
  paths.push([[], seq.flatMap((j) => [j, 3, -1])])
  const times = seq.flatMap((_, n) => [n * (200 + i * 31), n * (200 + i * 31) + n * 30])
  const starts = []
  for (let k = 0; k < 6; k++) {
    const base = 3600 + i * 63 + 600 * k
    const active = (i + k) % 3 !== 1
    starts.push(base, active ? 1 : 2)
    if (!active) continue
    for (let a = 0; a < seq.length - 1; a++)
      for (let b = a + 1; b < seq.length; b++)
        connections.push({
          a: seq[a],
          b: seq[b],
          leave: base + times[2 * a + 1],
          arrive: base + times[2 * b],
        })
  }
  runs.push([i, 'BUS', String(i), '', times, starts])
}
const s = createTimetable({ version: 1, days: [day, day + 86400], stops, paths, runs })
const at = (sec) => (day + sec) * 1000
let cases = 0
for (const [a, from] of pins.entries()) {
  const results = []
  function visit(stop, earliest, start, depth) {
    if (depth === 3) return
    for (const c of connections) {
      if (c.a !== stop || c.leave < earliest) continue
      const departure = start ?? c.leave - 120
      results.push({ departure, arrival: c.arrive, b: c.b })
      visit(c.b, c.arrive + 180, departure, depth + 1)
    }
  }
  visit(a, 0, undefined, 0)
  for (const [b, to] of pins.entries()) {
    if (a === b) continue
    for (let t = 3400; t < 8900; t += 137) {
      const feasible = results.filter((c) => c.b === b)
      const arrival = Math.min(...feasible.filter((c) => c.departure >= t).map((c) => c.arrival))
      const departure = Math.max(...feasible.filter((c) => c.arrival <= t).map((c) => c.departure))
      const early = s.journeys(from, to, { leaveAt: at(t) })[0]
      const late = s.journeys(from, to, { arriveBy: at(t) })[0]
      assert.equal(early?.arrival, Number.isFinite(arrival) ? at(arrival) : undefined)
      assert.equal(late?.departure, Number.isFinite(departure) ? at(departure) : undefined)
      cases += 2
    }
  }
}
console.log(cases, 'timetable searches matched exhaustive enumeration')
