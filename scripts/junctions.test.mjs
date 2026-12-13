// Synthetic metre-scale roads. All progress, uncertainty and distances are local.
import assert from 'node:assert/strict'
import { prepareGuide } from '../docs/guidance.js'
import { spokenTurn } from '../docs/voice.js'
import { GuidanceCues } from '../docs/lib/index.js'

const point = (x, y) => [y / 111195, x / 111195]
const journey = (points, mode = 'drive') =>
  prepareGuide({
    version: 1,
    name: 'Gallery',
    mode,
    path: points.map((p) => point(...p)),
    steps: points.map((_, index) => ({ index, text: 'Step ' + index, minutes: 1 })),
  })
const fix = (guide, x, y, accuracy = 10) => guide.fix(...point(x, y), accuracy)
const loop = journey([
  [0, 0],
  [1000, 0],
  [1000, 14],
  [0, 14],
])
const cues = new GuidanceCues('drive')
// Two carriageways are separated by 14 m but over a kilometre apart in the instructions.
// Even successive noisy matches must not jump from outbound to inbound.
for (const [i, y] of [0, 9, 10, 9, 0, 10, 9, 0].entries()) {
  const update = fix(loop, 200 + i * 10, y)
  assert.equal(update.state, 'following')
  assert.equal(update.step, 1)
  assert.ok(update.pos.remainingMetres > 1700)
  assert.equal(cues.update(update).prompt, i === 0 ? 'advance' : null)
}
// A genuine change to the return road still wins, including after a gap.
assert.equal(fix(loop, 250, 14, 3).step, 1)
assert.equal(fix(loop, 240, 14, 3).step, 3)
assert.equal(fix(loop, 230, 14, 3).step, 3)
assert.equal(fix(loop, 230, 70, 5).state, 'away')
assert.equal(fix(loop, 110, 0, 5).step, 1)
assert.equal(fix(loop, 110, 14, 60).state, 'uncertain')
assert.equal(fix(loop, 110, 14, 5).step, 3)
loop.reset()
assert.equal(fix(loop, 100, 0).step, 1)
assert.equal(fix(loop, 100, 140).state, 'away')
assert.equal(fix(loop, 100, 14).step, 3)

// A short final footpath can be narrower than the accuracy radius. Two
// endpoint fixes separated by one ambiguous fix on that footpath still count.
const last = journey(
  [
    [0, 0],
    [100, 0],
    [100, 8],
  ],
  'walk',
)
const finish = (y, a) => fix(last, 100, y, a).state
assert.equal(finish(0), 'following')
assert.equal(finish(8), 'following')
assert.equal(finish(2), 'following')
assert.equal(finish(8), 'arrived')
// Leaving the final leg, unreliable fixes and two inconclusive samples all
// invalidate old evidence. Holding a previous match must never create arrival.
for (const gap of [
  () => fix(last, 80, 0),
  () => fix(last, 100, 8, 28),
  () => fix(last, 100, 22, 10),
  () => {
    finish(1)
    finish(1)
  },
  () => last.reset(),
]) {
  last.reset()
  assert.equal(finish(8), 'following')
  gap()
  assert.equal(finish(8), 'following')
  assert.equal(finish(8), 'arrived')
}
// A short journey must not end merely by starting near its destination.
const short = journey(
  [
    [0, 0],
    [0, 8],
  ],
  'walk',
)
for (const y of [0, 1, 0, 2, 0, 3, 0]) assert.equal(fix(short, 0, y).state, 'following')

// When the entrance and exit are within one accuracy circle the initial
// samples cannot establish that the route has already been completed.
const round = journey(
  [
    [0, 0],
    [130, 0],
    [130, 7],
    [0, 7],
  ],
  'walk',
)
for (const y of [6, 6, 5, 7, 6, 4, 0]) {
  const sample = fix(round, 0, y)
  assert.equal(sample.state, 'following')
  assert.equal(sample.step, 0)
  assert.ok(sample.remaining > 260)
}
assert.equal(fix(round, 20, 0).step, 1)
assert.equal(fix(round, 120, 0).step, 1)
fix(round, 130, 7)
fix(round, 110, 7)
assert.equal(fix(round, 50, 7).step, 3)
assert.equal(fix(round, 0, 7).state, 'following')
assert.equal(fix(round, 0, 7).state, 'arrived')
round.reset()
assert.equal(fix(round, 30, 7, 3).step, 3)

// One false projection across a short switchback must not skip a turn.
// A second consistent match releases it. The underlying fix is still visible.
const zigzag = journey(
  [
    [0, 0],
    [50, 0],
    [50, 6],
    [20, 6],
    [20, 30],
  ],
  'walk',
)
assert.equal(fix(zigzag, 44, 0).step, 1)
const held = fix(zigzag, 44, 6)
assert.equal(held.step, 1)
assert.ok(held.pos.metres > 60)
assert.ok(held.remaining > 60)
assert.equal(fix(zigzag, 45, 0).step, 1)
assert.equal(fix(zigzag, 44, 6).step, 1)
assert.equal(fix(zigzag, 42, 6).step, 3)

// Three closely spaced turns can all fall between two fixes. Preview the
// whole sequence but never let the chain include an arrival instruction.
const cluster = journey(
  [
    [0, 0],
    [90, 0],
    [90, 4],
    [95, 4],
    [95, 104],
  ],
  'cycle',
)
const turns = cluster.nextTurn(1)
assert.equal(turns.text, 'Step 2')
assert.equal(turns.after.text, 'Step 3')
assert.equal(Math.round(turns.after.metres), 5)
assert.equal(cluster.nextTurn(2).after, undefined)
assert.equal(cluster.nextTurn(3), null)
assert.equal(
  journey(
    [
      [0, 0],
      [90, 0],
      [90, 15],
      [105, 15],
      [105, 104],
    ],
    'walk',
  ).nextTurn(1).after,
  undefined,
)

const spoken = 'Turn left. Then in 4 metres, Step 2 Then in 5 metres, Step 3'
assert.equal(spokenTurn('Turn left.', 0, false, turns), spoken)
assert.equal(spokenTurn('Turn left. Then in 4 metres, Step 2', 0, false, turns), spoken)
assert.equal(spokenTurn(spoken, 0, false, turns), spoken)

// Even a moderate first bend can put a projection beyond the junction
// while the start is still inside the first location's accuracy circle.
const fork = journey(
  [
    [0, 0],
    [10, 0],
    [2, 28],
    [2, 110],
  ],
  'walk',
)
assert.equal(fix(fork, 9, 3.5).step, 0)
assert.equal(fix(fork, 9, 3.5).step, 2)

// A preference for the current road must never create a deviation when
// the return leg is still inside the off-route threshold.
const separated = journey([
  [0, 0],
  [1000, 0],
  [1000, 70],
  [0, 70],
])
assert.equal(fix(separated, 200, 0, 20).step, 1)
assert.equal(fix(separated, 201, 37, 20).state, 'following')
assert.equal(fix(separated, 201, 110, 20).state, 'away')

console.log('Parallel roads, loop starts, reversals, clustered turns and short final approaches passed')
