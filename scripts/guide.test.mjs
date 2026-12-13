import assert from 'node:assert/strict'
import { journeyFor, prepareGuide } from '../docs/guidance.js'

const source = {
  origin: { name: 'private name', lat: 23, lon: 23 },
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
