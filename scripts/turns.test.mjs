import assert from 'node:assert/strict'
import { journeyFor, prepareGuide } from '../docs/guidance.js'
import { junctionFrame, turnSearch, signLines } from '../docs/turns.js'
import { packJourney, unpackJourney } from '../docs/route-map.js'
const sign = {
  exitNumbers: ['8A'],
  branches: ['A40'],
  towards: ['Café Square', 'Park'],
  names: ['Bridge Interchange'],
}
const route = {
  geometry: {
    coordinates: [
      [0, 0],
      [1, 0],
      [1, 0],
      [1, 0.0003],
      [1.0002, 0.0005],
      [1.002, 0.0005],
      [2, 0],
    ],
  },
  legs: [
    { type: 1, beginShapeIndex: 0, instruction: 'Head east.', durationMinutes: 5 },
    {
      type: 26,
      roundaboutExit: 3,
      beginShapeIndex: 1,
      instruction: 'Take the third exit.',
      durationMinutes: 1,
    },
    { type: 27, sign, beginShapeIndex: 4, instruction: 'Leave the roundabout.', durationMinutes: 5 },
    { type: 4, beginShapeIndex: 6, instruction: 'Arrive.', durationMinutes: 0 },
  ],
}
const { journey } = await unpackJourney(packJourney(journeyFor(route, 'Museum', 'drive')))
const guide = prepareGuide(journey)
const { steps, path } = journey
assert.equal(steps[1].type, 26)
assert.equal(steps[1].roundaboutExit, 3)
assert.deepEqual(steps[2].sign, sign)
assert.deepEqual(signLines(steps[1]), ['3rd exit'])
assert.deepEqual(signLines(steps[2]), ['Junction 8A', 'A40', 'Café Square · Park', 'Bridge Interchange'])
assert.deepEqual(signLines({ type: 26, roundaboutExit: 11 }), ['11th exit'])
assert.deepEqual(signLines({ type: 26, roundaboutExit: 22 }), ['22nd exit'])
assert.deepEqual(signLines({ type: 15, roundaboutExit: 1 }), [])
const search = turnSearch(steps)
assert.deepEqual(search('', false), [0, 1, 2, 3])
assert.deepEqual(search('', true), [1, 2])
assert.deepEqual(search('cafe 8A', true), [2])
assert.deepEqual(search('a40', false), [2])
assert.deepEqual(search('3rd', true), [1])
assert.deepEqual(search('east', true), [])
assert.deepEqual(search('east', false), [0])
for (const bad of [
  { roundaboutExit: 0 },
  { type: '15' },
  { sign: { towards: [42] } },
  { sign: { names: Array(10).fill('name') } },
  { sign: { branches: ['x'.repeat(128)] } },
]) {
  assert.throws(() =>
    prepareGuide({ ...journey, steps: [steps[0], { ...steps[1], ...bad }, steps[2], steps[3]] }),
  )
}
// Keep the whole roundabout and a short approach on both sides, even on
// a route with duplicate points and a long straight before the junction.
for (const i of [1, 2]) {
  const frame = junctionFrame(path, guide, steps, i, 'drive')
  assert.ok(frame[0][1] < 1 && frame[0][1] > 0.997)
  assert.ok(frame.at(-1)[1] > 1.0002 && frame.at(-1)[1] < 1.003)
  assert.ok(frame.includes(path[3]))
}
const start = junctionFrame(path, guide, steps, 0, 'walk')
assert.ok(start.at(-1)[1] > 0 && start.at(-1)[1] < 0.001)
const end = junctionFrame(path, guide, steps, 3, 'cycle')
assert.ok(end[0][1] > 1.998 && end[0][1] < 2)
const legacy = journeyFor(
  { ...route, legs: route.legs.map(({ type, roundaboutExit, sign, ...leg }) => leg) },
  'Museum',
  'walk',
)
assert.deepEqual(signLines(legacy.steps[0]), [])
prepareGuide(legacy)
assert.deepEqual(turnSearch(legacy.steps)('third', false), [1])
console.log('Local turn search, signs, saved routes, roundabouts and approach geometry passed')
