import assert from 'node:assert/strict'
import { visitOrder, schedule } from './index.js'
assert.deepEqual(
  visitOrder([
    [0, 12],
    [null, 0],
  ]),
  { order: [0, 1], cost: 12 },
)
assert.deepEqual(
  visitOrder([
    [0, 8, 1, 3],
    [null, 0, 10, 1],
    [2, 2, 0, null],
    [4, 1, 4, 0],
  ]),
  { order: [0, 2, 1, 3], cost: 4 },
)
assert.equal(
  visitOrder([
    [0, 1, 1],
    [4, 0, null],
    [1, 4, 0],
  ]),
  null,
)
assert.deepEqual(visitOrder(Array.from({ length: 16 }, () => Array(16).fill(0))), {
  order: Array.from({ length: 16 }, (_, i) => i),
  cost: 0,
})
for (const bad of [
  [],
  [[0]],
  [[0], [1]],
  [
    [0, -1],
    [1, 0],
  ],
  [
    [0, 0.1],
    [1, 0],
  ],
  [
    [0, NaN],
    [1, 0],
  ],
  [
    [0, 2 ** 32],
    [1, 0],
  ],
  Array(17).fill([]),
])
  assert.throws(() => visitOrder(bad))
assert.deepEqual(schedule([5, 6, 7], [8, 2], 10), {
  start: -18,
  end: 10,
  duration: 28,
  legs: [
    [-18, -13],
    [-5, 1],
    [3, 10],
  ],
})
assert.deepEqual(schedule([1], []), { start: 0, end: 1, duration: 1, legs: [[0, 1]] })
for (const args of [
  [[], []],
  [[1], [-1]],
  [[2, 3], []],
  [[1, 2], [1.2]],
  [[NaN], []],
  [[1], [], Infinity],
  [[1], [], -Number.MAX_SAFE_INTEGER],
])
  assert.throws(() => schedule(...args))
console.log('Directed order, ties, missing legs, stop times and deadlines passed')
