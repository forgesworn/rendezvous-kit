import assert from 'node:assert/strict'
import { transitPlayback } from '../docs/transit.js'
import { liveEngine, details } from '../docs/services.js'
const from = { lat: 52, lon: 179.999 }
const to = { lat: 52, lon: -179.999 }
const signal = new AbortController().signal
const original = globalThis.fetch
try {
  const engine = liveEngine(null, new URL('https://example.org/plan'), '2030-05-05T10:00')
  let count = 0
  globalThis.fetch = async (url, req) => {
    assert.equal(url.href, 'https://example.org/plan')
    assert.equal(req.credentials, 'omit')
    assert.equal(req.cache, 'no-store')
    assert.equal(req.redirect, 'error')
    assert.equal(req.referrerPolicy, 'no-referrer')
    const { variables } = JSON.parse(req.body)
    assert.equal(variables.origin.location.coordinate.longitude, 179.999)
    assert.equal(variables.destination.location.coordinate.latitude, 52)
    assert.ok(variables.dateTime.latestArrival.endsWith('Z'))
    const endTime = Date.parse(variables.dateTime.latestArrival) - 20 * 60000
    const startTime = endTime - 930000
    const node = {
      duration: 930,
      startTime,
      endTime,
      legs: [
        {
          mode: 'BUS',
          startTime,
          endTime,
          from: { name: 'Station' },
          to: { name: 'Park' },
          route: { shortName: '42' },
        },
      ],
    }
    return Response.json({ data: { planConnection: { edges: ++count === 3 ? [] : [{ node }] } } })
  }
  const mode = 'public_transit'
  assert.equal((await engine.computeRouteMatrix([from], [to], mode, signal)).entries[0].durationMinutes, 35.5)
  const route = await engine.computeRoute(from, to, mode, signal)
  assert.equal(route.durationMinutes, 15.5)
  assert.equal(route.timetable.departure, Date.parse('2030-05-05T09:24:30'))
  assert.match(route.legs[0].instruction, /Bus 42/)
  assert.equal((await engine.computeRouteMatrix([from], [to], mode, signal)).entries[0].durationMinutes, -1)
  globalThis.fetch = async (url, req) => {
    assert.equal(req.body.get('data').match(/nwr/g).length, 2)
    return Response.json({
      elements: [
        {
          tags: {
            name: 'Accessible',
            amenity: 'cafe',
            wheelchair: 'yes',
            image: 'https://example.org/image.jpg',
          },
          center: from,
        },
        { lat: 91, lon: 1, tags: { name: 'Other', amenity: 'cafe' } },
      ],
    })
  }
  const found = await details(from, ['cafe'], new URL('https://example.org/overpass'), signal)
  assert.equal(found.length, 1)
  assert.equal(found[0].wheelchair, 'yes')
  assert.equal(found[0].photo, 'https://example.org/image.jpg')
  globalThis.fetch = async (_, req) => {
    const query = req.body.get('data')
    assert.ok(query.includes('shop'))
    return Response.json({
      elements: [
        { center: from, tags: { name: 'Arts Hall', tourism: 'gallery' } },
        { center: from, tags: { name: 'Print Shop', shop: 'gallery' } },
        { center: from, tags: { name: 'Arcade', shop: 'mall' } },
      ],
    })
  }
  const places = await details(from, ['gallery', 'mall'], new URL('https://example.org/overpass'), signal)
  assert.deepEqual(
    places.map((p) => p.name),
    ['Arts Hall', 'Arcade'],
  )
} finally {
  globalThis.fetch = original
}
const schedule = {
  departure: 0,
  arrival: 1800000,
  legs: [
    { departure: 0, arrival: 600000 },
    { departure: 900000, arrival: 1800000 },
  ],
}
const mapped = transitPlayback(schedule, [
  [
    [0, 0],
    [0, 1],
  ],
  [
    [0, 1],
    [1, 1],
  ],
])
assert.deepEqual(mapped(5), [0, 0.5])
for (const m of [10, 12, 15]) assert.deepEqual(mapped(m), [0, 1])
assert.deepEqual(mapped(22.5), [0.5, 1])
assert.deepEqual(mapped(45), [1, 1])
const estimated = transitPlayback(
  schedule,
  [
    [],
    [
      [0, 1],
      [1, 1],
    ],
  ],
  [0, 0],
  [1, 1],
)
assert.deepEqual(estimated(11), estimated(14))
assert.deepEqual(estimated(38), [1, 1])
console.log('Timetable, missing service, date-line venue fields passed')
