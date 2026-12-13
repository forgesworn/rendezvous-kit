import assert from 'node:assert/strict'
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
    const { variables } = JSON.parse(req.body)
    assert.equal(variables.origin.location.coordinate.longitude, 179.999)
    assert.equal(variables.destination.location.coordinate.latitude, 52)
    assert.ok(variables.dateTime.latestArrival.endsWith('Z'))
    const node = { duration: 930, legs: [{ mode: 'BUS', from: { name: 'Station' }, to: { name: 'Park' } }] }
    return Response.json({ data: { planConnection: { edges: ++count === 3 ? [] : [{ node }] } } })
  }
  const mode = 'public_transit'
  assert.equal((await engine.computeRouteMatrix([from], [to], mode, signal)).entries[0].durationMinutes, 15.5)
  assert.match((await engine.computeRoute(from, to, mode, signal)).legs[0].instruction, /BUS/)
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
} finally {
  globalThis.fetch = original
}
console.log('Timetable, missing service, date-line venue fields passed')
