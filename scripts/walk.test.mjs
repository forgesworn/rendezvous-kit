import assert from 'node:assert/strict'
import { journeyFor, prepareGuide } from '../docs/guidance.js'
import { walkingRequest, checkedWalk, prepareWalk, walkTime, walkNote } from '../docs/approach.js'

const pin = { lat: 51.50203, lon: -0.12, extra: 'private' }
const road = {
  version: 1,
  name: 'Gallery',
  mode: 'drive',
  endGap: 115,
  path: [
    [51.5, -0.122],
    [51.501, -0.12],
  ],
  steps: [
    { index: 0, text: 'Go east', minutes: 8 },
    { index: 1, text: 'End', minutes: 0 },
  ],
}
const request = walkingRequest(road, pin)
assert.deepEqual(request, { from: { lat: 51.501, lon: -0.12 }, to: { lat: 51.50203, lon: -0.12 } })
assert.deepEqual(walkingRequest({ ...road, mode: 'cycle' }, pin), request)
for (const [r, d] of [
  [road, undefined],
  [road, { lat: NaN, lon: 0 }],
  [road, { lat: 51.6, lon: 0 }],
  [{ ...road, mode: 'walk' }, pin],
  [{ ...road, endGap: undefined }, pin],
  [{ ...road, endGap: 501 }, pin],
])
  assert.equal(walkingRequest(r, d), null)
const route = {
  origin: { ...request.from, extra: 'private' },
  destination: pin,
  durationMinutes: 2.25,
  distanceKm: 0.148,
  geometry: {
    coordinates: [
      [-0.12001, 51.501],
      [-0.1202, 51.5017],
      [-0.12, 51.502],
    ],
  },
  legs: [
    { beginShapeIndex: 0, instruction: 'Follow the lane.', durationMinutes: 1.5 },
    { beginShapeIndex: 1, instruction: 'Turn right.', durationMinutes: 0.75 },
    { beginShapeIndex: 2, instruction: 'Finish.', durationMinutes: 0 },
  ],
}
const walk = checkedWalk(road, pin, route)
assert.equal(walk.mode, 'walk')
assert.equal(walk.name, road.name)
assert.equal(walkTime(walk), 3)
assert.match(walkNote(walk), /148 m.*3 min/)
assert.equal(walkTime(undefined), 0)
assert.deepEqual(walk.path[2], [51.502, -0.12])
const combined = JSON.parse(JSON.stringify({ ...road, walk }))
assert.doesNotMatch(JSON.stringify(combined), /private|51\.50203|origin|destination/)
assert.equal(walkingRequest(combined, pin), null)
assert.equal(prepareWalk(road), null)
assert.equal(prepareGuide(road).endGap, 115)
const follow = prepareWalk(combined)
assert.equal(follow.fix(...walk.path.at(-1), 5).state, 'following')
assert.equal(follow.fix(...walk.path.at(-1), 5).state, 'arrived')
for (const coordinates of [
  [
    [-0.12, 51.5008],
    [-0.1202, 51.5017],
    [-0.12, 51.502],
  ],
  [
    [-0.12, 51.501],
    [-0.1202, 51.5017],
    [-0.12, 51.5018],
  ],
  [
    [-0.12, 51.501],
    [-0.1202, 51.5017],
    [-0.12, 51.5],
  ],
  [
    [-0.12, 51.501],
    [-0.1202, NaN],
    [-0.12, 51.502],
  ],
])
  assert.throws(() => checkedWalk(road, pin, { ...route, geometry: { coordinates } }))
for (const bad of [
  { distanceKm: 0 },
  { durationMinutes: NaN },
  { legs: [{ ...route.legs[0], ferry: true }, ...route.legs.slice(1)] },
  { legs: route.legs.slice(1) },
])
  assert.throws(() => checkedWalk(road, pin, { ...route, ...bad }))
for (const patch of [
  { mode: 'cycle' },
  { name: 'Other' },
  { distanceKm: -2 },
  { durationMinutes: 0 },
  { path: road.path },
  { steps: [] },
  { walk },
  { endGap: 15 },
  { path: [[51.5008, -0.12], ...walk.path.slice(1)] },
]) {
  assert.throws(() => prepareWalk({ ...road, walk: { ...walk, ...patch } }))
}
assert.throws(() => prepareWalk({ ...road, mode: 'walk', walk }))
assert.throws(() => prepareWalk({ ...road, endGap: 215, walk }))
assert.equal(journeyFor(route, road.name, 'walk').endGap, undefined)

// The first walk runs from the selected pin to the first road point.
// Neither the pin nor the two walking stages may leak into one another.
const start = { lat: 51.49897, lon: -0.122, label: 'private' }
const trip = journeyFor(
  {
    origin: start,
    destination: pin,
    geometry: { coordinates: road.path.map(([lat, lon]) => [lon, lat]) },
    legs: route.legs.slice(0, 2),
  },
  road.name,
  road.mode,
)
assert.equal(trip.startGap, 115)
assert.equal(prepareGuide(trip).startGap, 115)
assert.throws(() => prepareGuide({ ...trip, startGap: 501 }))
const join = { lat: 51.5, lon: -0.122 }
assert.deepEqual(walkingRequest(trip, start, 'firstWalk'), {
  from: { lat: start.lat, lon: start.lon },
  to: join,
})
assert.equal(walkingRequest(trip, pin, 'firstWalk'), null)
assert.equal(walkingRequest({ ...trip, mode: 'walk' }, start, 'firstWalk'), null)
const inbound = [
  [-0.122, 51.499],
  [-0.1222, 51.4995],
  [-0.122, 51.5],
]
const addFirst = (coordinates) =>
  checkedWalk(trip, start, { ...route, geometry: { coordinates } }, 'firstWalk')
const firstWalk = addFirst(inbound)
const saved = JSON.parse(JSON.stringify({ ...trip, firstWalk, walk }))
assert.doesNotMatch(JSON.stringify(saved), /private|51\.49897|51\.50203|origin|destination/)
assert.equal(walkingRequest(saved, start, 'firstWalk'), null)
assert.ok(prepareWalk(saved, 'firstWalk'))
assert.ok(prepareWalk(saved))
assert.equal(prepareWalk(combined, 'firstWalk'), null)
assert.match(walkNote(firstWalk, 'firstWalk'), /First walk.*148 m.*3 min/)
for (const coordinates of [
  inbound.toReversed(),
  [[-0.122, 51.49925], ...inbound.slice(1)],
  [...inbound.slice(0, 2), [-0.122, 51.4998]],
  [[-0.122, 51.501], ...inbound.slice(1)],
])
  assert.throws(() => addFirst(coordinates))
for (const patch of [{ walk }, { firstWalk }, { startGap: 19 }, { endGap: 16 }, { path: walk.path }])
  assert.throws(() => prepareWalk({ ...saved, firstWalk: { ...firstWalk, ...patch } }, 'firstWalk'))
assert.throws(() => prepareWalk({ ...saved, walk: { ...walk, firstWalk } }))
assert.throws(() => prepareWalk({ ...saved, startGap: 225 }, 'firstWalk'))
console.log('Checked walking stages, mode, duration and saved journey boundaries passed')
