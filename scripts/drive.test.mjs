import assert from 'node:assert/strict'
import { routeRequest } from '../server/limits.mjs'
import { driveFetch, matchingDrives } from '../docs/drive.js'
import { journeyFor, prepareGuide } from '../docs/guidance.js'
import { home } from '../docs/places.js'

const locations = [
  { lat: 51.5, lon: -0.12 },
  { lat: 51.52, lon: -0.13 },
]
const avoid = ['motorways', 'ferries', 'tolls']
const body = {
  locations,
  costing: 'auto',
  avoid,
  alternates: 2,
  costing_options: { auto: { use_ferry: 1, use_highways: 1 } },
}
const options = { auto: { use_ferry: 0, use_highways: 0, use_tolls: 0, toll_booth_penalty: 3600 } }
assert.deepEqual(routeRequest('route', body).costing_options, options)
assert.deepEqual(
  routeRequest('sources_to_targets', { ...body, sources: locations, targets: locations }).costing_options,
  options,
)
assert.deepEqual(routeRequest('route', { ...body, avoid: undefined }).costing_options, {
  auto: { use_ferry: 0 },
})
for (const bad of [
  null,
  [],
  {},
  ['motorway'],
  ['tolls', 'tolls'],
  ['tolls', 'ferries', 'motorways', 'other'],
  'ferries',
  [1],
  ['__proto__'],
]) {
  assert.throws(() => routeRequest('route', { ...body, avoid: bad }))
}
for (const costing of ['bicycle', 'pedestrian'])
  assert.throws(() => routeRequest('route', { ...body, costing }))
assert.throws(() =>
  routeRequest('isochrone', { ...body, locations: locations.slice(1), contours: [{ time: 3 }] }),
)

const path = (name, flag = {}, turn = {}) => ({
  trip: {
    name,
    summary: { has_highway: false, has_toll: false, has_ferry: false, ...flag },
    legs: [{ maneuvers: [turn] }],
  },
})
const ok = path('clear')
for (const flag of ['toll', 'highway', 'ferry']) {
  for (const value of [true, undefined, 0, 'false']) {
    const primary = path('main', { ['has_' + flag]: value })
    const other = path('other', {}, { [flag]: true })
    const result = matchingDrives({ ...primary, alternates: [other, ok] }, avoid)
    assert.equal(result.trip.name, 'clear')
    assert.deepEqual(result.alternates, [])
    assert.throws(() => matchingDrives({ ...primary, alternates: [other, null, ok] }, avoid))
  }
}
const ferry = path('boat', { has_ferry: true })
assert.equal(matchingDrives({ ...ok, alternates: [ferry] }, ['tolls']).alternates[0].trip.name, 'boat')
assert.throws(() => matchingDrives({ trip: {} }, avoid))

const route = {
  geometry: {
    coordinates: [
      [0, 0],
      [0.001, 0],
    ],
  },
  legs: [
    { beginShapeIndex: 0, instruction: 'Start', durationMinutes: 1 },
    { beginShapeIndex: 1, instruction: 'Arrive', durationMinutes: 0 },
  ],
}
const journey = journeyFor({ ...route, avoid }, 'Museum', 'drive')
assert.deepEqual(journey.avoid, avoid)
prepareGuide(JSON.parse(JSON.stringify(journey)))
assert.throws(() => prepareGuide({ ...journey, avoid: ['tolls', 'tolls'] }))
assert.throws(() => prepareGuide({ ...journey, mode: 'walk' }))
const sent = []
const original = globalThis.fetch
try {
  globalThis.fetch = async (url, opts) => {
    sent.push(JSON.parse(opts.body))
    return Response.json({ ...ferry, alternates: [ok] })
  }
  const req = { method: 'POST', body: JSON.stringify({ locations, costing: 'auto' }) }
  const url = home + 'api/route'
  const filtered = await driveFetch(url, req, avoid)
  assert.equal((await filtered.json()).trip.name, 'clear')
  assert.deepEqual(sent.at(-1).avoid, avoid)
  await driveFetch(home + 'api/sources_to_targets', req, avoid)
  assert.deepEqual(sent.at(-1).avoid, avoid)
  await driveFetch(url, { body: JSON.stringify({ locations, costing: 'bicycle' }) }, avoid)
  assert.equal(sent.at(-1).avoid, undefined)
  await driveFetch(url, req, [])
  assert.equal(sent.at(-1).avoid, undefined)
  await assert.rejects(() => driveFetch(url + '.other', req, avoid))
  await assert.rejects(() => driveFetch(url, req, ['unknown']))
  assert.equal(sent.length, 4)
} finally {
  globalThis.fetch = original
}
console.log('Driving options, gateway bounds, route filtering and saved journeys passed')
