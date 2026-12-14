import assert from 'node:assert/strict'
import { attachLanes, laneResponse } from '../server/lanes.mjs'
import { driveFetch } from '../docs/drive.js'
import { home } from '../docs/places.js'
import { journeyFor, prepareGuide } from '../docs/guidance.js'
import { ValhallaEngine } from '../docs/lib/index.js'

const lane = (direction, active) => ({
  indications: [direction],
  valid: active,
  active,
  ...(active ? { valid_indication: direction } : {}),
})
const left = [lane('left', true), lane('right', false)]
const right = [lane('left', false), lane('right', true)]
const point = { geometry_index: 1, location: [0.001, 0], lanes: left, name: 'discard' }
const make = (shape) => ({
  trip: {
    summary: { time: 30, length: 0.3 },
    legs: [
      {
        shape,
        maneuvers: [0, 2, 3].map((index, i) => ({
          instruction: 'Road ' + i,
          time: 15,
          length: 0.1,
          begin_shape_index: index,
        })),
      },
    ],
  },
})
const a = '???o}@?o}@?o}@'
const b = '???o}@o}@?o}@?'
const routes = () => ({ ...make(a), alternates: [make(b)] })
const osrm = (geometry, p) => ({
  geometry,
  legs: [
    {
      steps: [
        { intersections: [{ geometry_index: 0 }, p] },
        { intersections: [{ geometry_index: 2, location: [0.002, 0], lanes: left }] },
        { intersections: [{ geometry_index: 3 }] },
      ],
    },
  ],
})
const extra = { code: 'Ok', routes: [osrm(b, { ...point, lanes: right }), osrm(a, point)] }
const result = routes()
attachLanes(result, extra)
assert.deepEqual(result.trip.legs[0].lane_guidance[0], {
  geometry_index: 1,
  location: point.location,
  lanes: left,
})
assert.equal(result.trip.legs[0].lane_guidance.length, 2)
assert.deepEqual(result.alternates[0].trip.legs[0].lane_guidance[0].lanes, right)
for (const wrong of [
  { routes: [osrm(b, point)] },
  { routes: [osrm(a, point), osrm(a, point)] },
  { code: 'Ok', routes: [osrm('???o}@?o}@', point)] },
  { code: 'Ok', routes: [osrm(a, point), osrm(a, point)] },
  { code: 'Ok', routes: [osrm(a, { ...point, geometry_index: 2 })] },
  { code: 'Ok', routes: [{ geometry: a, legs: [] }] },
]) {
  const partial = routes()
  attachLanes(partial, wrong)
  assert.equal(partial.trip.legs[0].lane_guidance, undefined)
}
const bytes = Buffer.from(JSON.stringify(routes()))
const request = { costing: 'auto', alternates: 2, costing_options: { auto: { use_tolls: 0 } } }
const signal = new AbortController().signal
for (const fetcher of [
  () => {
    throw Error('unavailable')
  },
  () => Response.error(),
  () => new Response('bad'),
  () => new Response('x'.repeat(4 * 1024 * 1024 + 1)),
  () => Response.json({ code: 'Ok', routes: [] }),
])
  assert.equal(await laneResponse(bytes, request, signal, fetcher), bytes)
const wire = await laneResponse(bytes, request, signal, (url, init) => {
  assert.equal(url, 'http://127.0.0.1:18572/route')
  assert.deepEqual(JSON.parse(init.body), { ...request, format: 'osrm' })
  assert.equal(init.redirect, 'error')
  return Response.json(extra)
})
assert.deepEqual(JSON.parse(wire), result)
const router = new ValhallaEngine({
  baseUrl: 'http://localhost:8002',
  fetch: async () => Response.json(result),
})
const paths = await router.computeRoutes({ lat: 0, lon: 0 }, { lat: 0, lon: 0.003 }, 'drive')
assert.equal(paths[0].laneGuidance.length, 2)
assert.equal(paths[1].laneGuidance.length, 1) // The second coordinate is wrong for this alternative
assert.equal(paths[1].laneGuidance[0].lanes[1].selected, 'right')
const plan = journeyFor(paths[0], 'Library', 'drive')
const guide = prepareGuide(JSON.parse(JSON.stringify(plan)))
assert.equal(guide.lanes.length, 2)
assert.equal(guide.lanes[0].step, 0)
assert.equal(guide.lanes[1].step, 1)
assert.equal(guide.lanes[0].atTurn, false)
assert.equal(guide.lanes[1].atTurn, true)
assert.equal(guide.fix(0, 0.0005, 6).lane?.index, 1)
assert.equal(guide.fix(0, 0.00095, 8).lane, undefined) // within error radius
assert.equal(guide.fix(0, 0.0012, 6).lane?.index, 2)
assert.equal(guide.fix(0, 0.0013, 32).lane, undefined)
assert.equal(guide.fix(0, 0.0014, 100).lane, undefined)
assert.equal(guide.fix(1, 1, 5).lane, undefined)
assert.equal(guide.fix(0, 0.0021, 4).lane, undefined)
assert.equal(prepareGuide({ ...plan, laneGuidance: undefined }).lanes.length, 0)
assert.throws(() => prepareGuide({ ...plan, mode: 'walk' }))
assert.throws(() => prepareGuide({ ...plan, laneGuidance: [...plan.laneGuidance].reverse() }))
assert.throws(() => prepareGuide({ ...plan, laneGuidance: [{ index: 1, lanes: [null] }] }))
const original = globalThis.fetch
try {
  const sent = []
  globalThis.fetch = async (_, init) => {
    sent.push(JSON.parse(init.body))
    return Response.json({})
  }
  for (const [url, costing, expected] of [
    [home + 'api/route', 'auto', true],
    [home + 'api/route', 'pedestrian', undefined],
    [home + 'api/sources_to_targets', 'auto', undefined],
    ['http://localhost:8002/route', 'auto', undefined],
  ]) {
    await driveFetch(url, { body: JSON.stringify({ costing }) })
    assert.equal(sent.at(-1).lanes, expected)
  }
} finally {
  globalThis.fetch = original
}
console.log('Lane data matched by shape, turn boundaries, position, preferences and travel mode')
