import assert from 'node:assert/strict'
import { spokenTurn } from '../docs/voice.js'
import { journeyFor, prepareGuide } from '../docs/guidance.js'

const source = {
  origin: { name: 'private name', lat: 0.00001, lon: 0.00001 },
  geometry: {
    coordinates: [
      [0, 0],
      [0.001, 0],
      [0.002, 0],
      [0.002, 0.002],
    ],
  },
  legs: [
    {
      beginShapeIndex: 0,
      instruction: 'Head east',
      verbalInstruction: 'Head east on High Street.',
      streetNames: ['High Street'],
      durationMinutes: 3,
    },
    { beginShapeIndex: 2, instruction: 'Turn left', durationMinutes: 4 },
    { beginShapeIndex: 3, instruction: 'Arrive', durationMinutes: 0 },
  ],
  durationMinutes: 7,
}
const saved = journeyFor(source, 'Museum', 'walk')
assert.deepEqual(Object.keys(saved).sort(), ['mode', 'name', 'path', 'steps', 'version'])
assert.ok(!JSON.stringify(saved).includes('private name'))
const guide = prepareGuide(JSON.parse(JSON.stringify(saved)))
assert.equal(saved.steps[0].street, 'High Street')
assert.equal(saved.steps[0].speech, 'Head east on High Street.')
const at = (lat, lon, accuracy = 5) => guide.fix(lat, lon, accuracy)
assert.equal(at(0, 0).step, 0)
let update = at(0, 0.001)
assert.equal(update.step, 1)
assert.ok(Math.abs(update.until - 111) < 1)
assert.ok(Math.abs(update.minutes - 5.5) < 0.01)
// Sparse fixes can jump straight from departure to a junction.
guide.reset()
assert.equal(at(0, 0).step, 0)
assert.equal(at(0, 0.002).step, 1)
assert.equal(at(0.00001, 0.002).step, 1)
assert.equal(at(0.00001, 0.002).until, 0)
assert.equal(at(0.00004, 0.002).step, 2)
// Fixes a few metres either side of a junction must not keep replaying it.
assert.equal(at(0, 0.00199).step, 2)
assert.equal(at(0.00003, 0.002).step, 2)
assert.equal(at(0, 0.00185).step, 1) // A real reversal must restore the earlier turn.
assert.equal(at(0.00005, 0.002).step, 2)
assert.equal(at(0, 0.00199, 70).state, 'uncertain')
assert.equal(at(0, 0.00199).step, 1)
assert.equal(at(0.00005, 0.002).step, 2)
assert.equal(at(0.001, 0.001).state, 'away')
assert.equal(at(0, 0.00199).step, 1)
assert.equal(at(0.00005, 0.002).step, 2)
guide.reset()
assert.equal(at(0, 0.00199).step, 1)
// The hold must never manufacture an arrival.
assert.equal(at(0.002, 0.002).state, 'following')
assert.equal(at(0.00184, 0.002, 10).state, 'following')
assert.equal(at(0.002, 0.002).state, 'following')
assert.equal(at(0.002, 0.002).state, 'arrived')

// A pair of fixes can be 17 m apart but 24 m apart along two arms of
// a right-angle turn. Both still fit inside the same 10 m accuracy disc.
const corner = prepareGuide(saved)
const past = () => corner.fix(0.00011, 0.002, 10)
const before = () => corner.fix(0, 0.00189, 10)
assert.equal(past().step, 2)
const drift = before()
assert.equal(drift.step, 2)
assert.ok(drift.pos.metres < corner.starts[1]) // Keep showing the actual match.
assert.equal(before().step, 2)
assert.equal(past().step, 2)
assert.equal(before().step, 2)
assert.equal(before().step, 2)
assert.equal(before().step, 1) // Sustained retracing still restores the turn.
assert.equal(past().step, 2)
assert.equal(corner.fix(0, 0.0017, 10).step, 1) // Clear reversal in one sample.
assert.equal(past().step, 2)
assert.equal(before().step, 2)
assert.equal(before().step, 2)
assert.equal(corner.fix(0, 0, 80).state, 'uncertain')
assert.equal(before().step, 1)
// A projection to the road can add several metres to the separation.
corner.reset()
assert.equal(corner.fix(0.00014, 0.00196, 10).step, 2)
assert.equal(corner.fix(0.00004, 0.00186, 10).step, 2)
assert.equal(corner.fix(0.0001, 0.002, 10).step, 2)
// The first sample may already be several metres along a short first road.
const start = prepareGuide({
  ...saved,
  path: [
    [0, 0],
    [0, 0.00005],
    [0, 0.0001],
    [0.001, 0.0001],
  ],
})
assert.equal(start.fix(0, 0.00008, 10).step, 0)
assert.equal(start.nextTurn(0).text, 'Turn left')
assert.equal(start.fix(0, 0.00008, 10).step, 1)
start.reset()
assert.equal(start.fix(0.00001, 0.0001, 10).step, 1)
const combined = 'Walk east. Then turn left.'
assert.equal(spokenTurn(combined, 0, false, start.nextTurn(0)), combined)
assert.equal(spokenTurn('Walk east.', 0, false, start.nextTurn(0)), 'Walk east. Then in 11 metres, Turn left')
// On a short switchback, a first fix can match the far side while its
// accuracy still covers the start. Include both departure and first turn.
const hook = prepareGuide({
  ...saved,
  path: [
    [0, 0],
    [0, 0.00007],
    [0, 0.00014],
    [0.00004, 0.00014],
    [0.00004, 0],
    [0.001, 0],
  ],
  steps: [saved.steps[0], saved.steps[1], { ...saved.steps[2], index: 5 }],
})
assert.equal(hook.fix(0.00004, 0.000075, 10).step, 0)
assert.equal(hook.nextTurn(0).text, 'Turn left')
assert.equal(hook.fix(0.00004, 0.000075, 10).step, 2)
hook.reset()
assert.equal(hook.fix(0.00004, 0.000075, 3).step, 2)
hook.reset()
assert.equal(hook.fix(0, 0.00014, 20).step, 1)
// Parallel arms of a hairpin may be closer than the reported accuracy.
// Confirm a jump between arms before advancing or replaying a turn.
const bend = prepareGuide({
  ...saved,
  path: [
    [0, 0],
    [0, 0.001],
    [0.00004, 0.001],
    [0.00004, 0],
  ],
})
assert.equal(bend.fix(0, 0.0004, 6).step, 1)
assert.equal(bend.fix(0.00004, 0.0004, 6).step, 1)
assert.equal(bend.fix(0, 0.0004, 6).step, 1)
assert.equal(bend.fix(0.00004, 0.0004, 6).step, 1)
assert.equal(bend.fix(0.00004, 0.00035, 6).step, 2)
assert.equal(bend.fix(0, 0.00035, 6).step, 2)
assert.equal(bend.fix(0.00004, 0.0003, 6).step, 2)
// Returning to the earlier arm must work even with little ground separation.
assert.equal(bend.fix(0, 0.0003, 6).step, 2)
assert.equal(bend.fix(0, 0.0003, 6).step, 2)
assert.equal(bend.fix(0, 0.0003, 6).step, 1)
// Only a jump to the far arm fits a position close to the departure.
// One more ambiguous sample just outside the start radius is not evidence
// that the first two turns have already happened.
const loop = prepareGuide({
  ...saved,
  path: [
    [0, 0],
    [0, 0.00014],
    [0, 0.00028],
    [0.00006, 0.00028],
    [0.00006, 0],
    [0.001, 0],
  ],
  steps: [saved.steps[0], saved.steps[1], { ...saved.steps[2], index: 5 }],
})
assert.equal(loop.fix(0.00006, 0.00003, 10).step, 0)
assert.equal(loop.fix(0.00006, 0.00003, 10).step, 0)
const outside = loop.fix(0.00006, 0.00011, 10)
assert.ok(outside.pos.metres > loop.starts[1])
assert.equal(outside.step, 0)
assert.equal(loop.fix(0, 0.00012, 10).step, 1)
loop.reset()
assert.equal(loop.fix(0.00006, 0.00011, 10).step, 2) // Starting part-way is still supported.
loop.reset()
assert.equal(loop.fix(0.00006, 0.00003, 10).step, 0)
assert.equal(loop.fix(0.00006, 0.00011, 10).step, 0)
assert.equal(loop.fix(0.00006, 0.00012, 10).step, 2) // Confirmed on the other arm.

// A first sample can be on the short return bend, within three metres of
// the first turn but also within the reported accuracy of the start.
const forkedStart = prepareGuide({
  ...saved,
  path: [
    [0, 0],
    [0, 0.00005],
    [0, 0.00009],
    [0.000006, 0.000068],
    [0.001, 0.000068],
  ],
  steps: [saved.steps[0], saved.steps[1], { ...saved.steps[2], index: 4 }],
})
assert.equal(forkedStart.fix(0.000006, 0.000068, 10).step, 0)
assert.equal(forkedStart.fix(0.000006, 0.000068, 10).step, 1)

// Three readings several metres off the road can fall behind a tight bend
// while still overlapping the last position. Do not replay the last turn.
const behind = () => corner.fix(0.00004, 0.00189, 10)
corner.reset()
assert.equal(past().step, 2)
for (let i = 0; i < 4; i++) assert.equal(behind().step, 2)
assert.equal(behind().step, 1) // Persistent movement back still wins.
assert.equal(past().step, 2)
assert.equal(before().step, 2)
assert.equal(before().step, 2)
assert.equal(behind().step, 2) // This reading breaks the run of close matches.
assert.equal(past().step, 2)
assert.equal(behind().step, 2)
assert.equal(behind().step, 2)
assert.equal(behind().step, 2)
assert.equal(corner.fix(0, 0.0017, 10).step, 1) // A clear reversal is immediate.
// Show the next instruction even if the first road is shorter than eight metres.
const tiny = prepareGuide({
  ...saved,
  path: [
    [0, 0],
    [0, 0.00002],
    [0, 0.00004],
    [0.00006, 0.00004],
  ],
})
assert.equal(guide.nextTurn(0), null)
assert.equal(tiny.nextTurn(0).text, 'Turn left')
assert.equal(tiny.nextTurn(1), null) // Arrival still requires two independent good fixes.
assert.equal(tiny.fix(0, 0, 5).step, 0)
assert.equal(tiny.fix(0, 0.00003, 5).step, 1)
assert.equal(tiny.fix(0, 0.00003, 5).state, 'following')
assert.equal(tiny.fix(0.000025, 0.00004, 5).step, 2)
assert.equal(tiny.fix(0.00006, 0.00004, 5).state, 'following')
assert.equal(tiny.fix(0.00006, 0.00004, 5).state, 'arrived')
assert.equal(at(0.0002, 0.002, 100).state, 'uncertain')
const detour = at(0.001, 0.001)
assert.equal(detour.state, 'away')
assert.ok(['east', 'south'].includes(detour.direction))
assert.ok(detour.offset > 110 && detour.offset < 112)
assert.equal(at(0.002, 0.003).direction, 'west')
assert.equal(at(0.0002, 0.002).step, 2)
assert.equal(at(0.002, 0.002).state, 'following')
assert.equal(at(0.003, 0.002).state, 'away')
assert.equal(at(0.002, 0.002).state, 'following')
assert.equal(at(0.002, 0.002).state, 'arrived')
guide.reset()
assert.equal(at(0.002, 0.002).state, 'following')
for (const bad of [
  { ...saved, version: 2 },
  {
    ...saved,
    path: [
      [100, 0],
      [0, 0],
    ],
  },
  { ...saved, steps: [] },
  { ...saved, steps: [...saved.steps].reverse() },
  { ...saved, steps: saved.steps.slice(0, -1) },
  { ...saved, steps: saved.steps.map((s) => ({ ...s, index: 100 })) },
  { ...saved, mode: 'random' },
])
  assert.throws(() => prepareGuide(bad))
assert.throws(() => at(1, 2, -5))
console.log('Single-route data, next turns, time, accuracy, off-route and arrival passed')

// A road endpoint outside a museum is not evidence of arrival at the pin.
const offset = journeyFor(
  { ...source, destination: { lat: 0.003, lon: 0.002, private: 'hidden' } },
  'Museum',
  'walk',
)
assert.equal(offset.endGap, 111)
assert.doesNotMatch(JSON.stringify(offset), /hidden|0\.003/)
assert.equal(prepareGuide(JSON.parse(JSON.stringify(offset))).endGap, 111)
assert.equal(
  journeyFor({ ...source, destination: { lat: 0.00201, lon: 0.002 } }, 'Museum', 'walk').endGap,
  undefined,
)
for (const endGap of [-1, NaN, '200', 501]) assert.throws(() => prepareGuide({ ...saved, endGap }))
console.log('Unrouted final metres preserved without retaining an extra pin')

import { journeyChoices } from '../docs/choices.js'

const fork = (x, minutes) => ({
  ...source,
  origin: { lat: 0, lon: 0 },
  destination: { lat: 0.002, lon: 0.002 },
  distanceKm: 0.5,
  durationMinutes: minutes,
  geometry: {
    coordinates: [
      [0, 0],
      [x, 0.001],
      [0.002, 0],
      [0.002, 0.002],
    ],
  },
  legs: [
    { ...source.legs[0], distanceKm: 0.3 },
    { ...source.legs[1], streetNames: ['Bridge Street'], distanceKm: 0.1 },
    source.legs[2],
  ],
})
const forks = journeyChoices([fork(0, 3), fork(-0.002, 4), { ...fork(0, 2), legs: [] }], 'Venue', 'walk')
assert.equal(forks.length, 2)
assert.deepEqual(
  forks.map((f) => f.label),
  ['Via High Street', 'Via Bridge Street'],
)
assert.deepEqual(forks[0].tags, ['Fastest'])
const close = journeyChoices([fork(0, 3), { ...fork(-0.002, 3), distanceKm: 0.52 }], 'Venue', 'walk')
assert.deepEqual(close[0].tags, ['Shortest'])
assert.ok(forks[1].positions[0][1] < 0)
assert.ok(!JSON.stringify(forks[0].journey).includes('-0.002'))
assert.deepEqual(journeyChoices([{ ...fork(0, 1), destination: { lat: 51, lon: 0 } }], 'Venue', 'walk'), [])
console.log('Different branches, local comparisons, independent validation and endpoint limits passed')
assert.equal(spokenTurn('Arrive.', 150, true, null, 2), 'Stop 2 in 150 metres.')
assert.equal(spokenTurn('Arrive.', 4, true, null, 2), 'Near stop 2.')
assert.equal(spokenTurn('Arrive.', 150, true), 'Destination in 150 metres.')
