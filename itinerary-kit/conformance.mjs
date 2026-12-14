import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { visitOrder, schedule } from './index.js'
let seed = 12479
function random(n) {
  seed = (1664525 * seed + 1013904223) >>> 0
  return seed % n
}
const cases = [],
  expected = []
// Independent enumeration. Keep the first minimum in ascending input order.
function exhaustive(matrix) {
  const last = matrix.length - 1
  let answer = null
  function extend(order, cost) {
    const from = order.at(-1)
    if (order.length === last) {
      const final = matrix[from][last]
      if (final !== null && (!answer || cost + final < answer.cost))
        answer = { order: [...order, last], cost: cost + final }
      return
    }
    for (let i = 1; i < last; i++)
      if (matrix[from][i] !== null && !order.includes(i)) extend([...order, i], cost + matrix[from][i])
  }
  extend([0], 0)
  return answer
}
for (let n = 2; n <= 9; n++)
  for (let k = 0; k < 128; k++) {
    const m = Array.from({ length: n }, (_, i) =>
      Array.from({ length: n }, (_, j) => (i === j ? 0 : random(5) === 0 ? null : random(20))),
    )
    const travel = Array.from({ length: n - 1 }, () => random(1000))
    const pauses = Array.from({ length: n - 2 }, () => random(30))
    const end = random(3000) - 750
    const a = exhaustive(m)
    assert.deepEqual(visitOrder(m), a)
    const s = schedule(travel, pauses, end)
    let t = end
    for (let i = travel.length - 1; i >= 0; i--) {
      assert.deepEqual(s.legs[i], [t - travel[i], t])
      t -= travel[i] + (pauses[i - 1] ?? 0)
    }
    assert.equal(s.start, t)
    cases.push([n, ...m.flat().map((x) => x ?? -1), ...travel, ...pauses, end].join(' '))
    expected.push(
      [...(a ? [a.cost, ...a.order] : [-1]), s.start, s.end, s.duration, ...s.legs.flat()].join(' '),
    )
  }
const output = execFileSync(
  'cargo',
  [
    'run',
    '--quiet',
    '--locked',
    '--release',
    '--manifest-path',
    'itinerary-kit/rust/Cargo.toml',
    '--example',
    'check',
  ],
  { input: cases.join('\n') },
)
  .toString()
  .trim()
  .split('\n')
assert.equal(output.length, cases.length)
output.forEach((line, i) => assert.equal(line, expected[i], 'case ' + i))
console.log(
  cases.length +
    ' directed matrices and schedules matched exhaustive order and reverse timing in JavaScript and Rust',
)
