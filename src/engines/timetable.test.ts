import { describe, expect, it } from 'vitest'
import { timetableQuery } from '../routing.js'

const from = { lat: 0.201, lon: 0.21, label: 'Private' }
const to = { lat: 0.201, lon: 0.25 }
const deadline = Date.parse('2030-05-06T00:05:00Z')
const minute = (n: number) => deadline + n * 60000
const bus = (start: number, end: number) => ({
  mode: 'BUS',
  startTime: minute(start),
  endTime: minute(end),
  from: { name: 'Gallery' },
  to: { name: 'Market' },
  route: { shortName: '42' },
  headsign: 'Market',
  legGeometry: { points: 'ggf@o_h@?_yF' },
})
const plan = (...legs: ReturnType<typeof bus>[]) => ({
  startTime: legs[0].startTime,
  endTime: legs.at(-1)!.endTime,
  legs,
})
const reply = (...nodes: unknown[]) => ({
  data: { planConnection: { edges: nodes.map((node) => ({ node })) } },
})

describe('OpenTripPlanner timetable', () => {
  it('binds the deadline to the response, leaves labels out and permits smaller comparisons', () => {
    const { body, read } = timetableQuery(from, to, { latestArrival: deadline })
    expect(body.query).toContain('legGeometry')
    expect(JSON.stringify(body)).not.toContain('Private')
    expect(body.variables.dateTime?.latestArrival).toBe('2030-05-06T00:05:00.000Z')
    const trip = read(reply(plan(bus(-60, -1)), plan(bus(-45, -36), bus(-31, -20)), plan(bus(-15, 2))))
    expect(trip).toMatchObject({
      departure: minute(-45),
      arrival: minute(-20),
      durationMinutes: 25,
      requiredMinutes: 45,
    })
    expect(trip?.legs[0]).toMatchObject({
      mode: 'BUS',
      service: '42',
      headsign: 'Market',
      coordinates: [
        [0.21, 0.201],
        [0.25, 0.201],
      ],
    })
    expect(timetableQuery(from, to, { geometry: false }).body.query).not.toContain('legGeometry')
  })
  it('chooses the earliest arrival without a deadline and preserves sub-minute timing', () => {
    const { body, read } = timetableQuery(from, to)
    expect(body.variables.dateTime).toBeNull()
    const leg = { ...bus(-30, -15), startTime: minute(-30) - 30000 }
    const trip = read(reply(plan(bus(-20, -10)), plan(leg)))
    expect(trip?.departure).toBe(leg.startTime)
    expect(trip?.requiredMinutes).toBe(15.5)
  })
  it('rejects missed connections, non-transit, late and malformed trips, including partial results', () => {
    const { read } = timetableQuery(from, to, { latestArrival: deadline })
    const valid = plan(bus(-20, 0))
    for (const node of [
      null,
      {},
      plan(bus(-20, 1)),
      plan(bus(-10, -11)),
      plan(bus(-30, -15), bus(-16, 0)),
      plan({ ...bus(-20, 0), mode: 'WALK' }),
      plan({ ...bus(-20, 0), mode: 'CAR' }),
      { ...valid, startTime: minute(-25) },
      { ...valid, endTime: NaN },
      { ...valid, legs: [] },
    ])
      expect(read(reply(node))).toBeNull()
    expect(read({ ...reply(valid), errors: [{ message: 'partial' }] })).toBeNull()
    expect(read(reply(null, valid))?.arrival).toBe(deadline)
    expect(() => timetableQuery(from, to, { latestArrival: NaN })).toThrow()
    expect(() => timetableQuery({ lat: 91, lon: 0 }, to)).toThrow()
  })
  it('keeps timings when geometry is missing or damaged', () => {
    for (const points of ['', '?', 'zzzzzz', '???', '~~?']) {
      const leg = { ...bus(-20, -1), legGeometry: { points } }
      const trip = timetableQuery(from, to).read(reply(plan(leg)))
      expect(trip?.legs[0].coordinates).toEqual([])
    }
  })
})
