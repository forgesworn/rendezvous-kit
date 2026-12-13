import { it, expect } from 'vitest'
import {
  OfflineEngine,
  findRendezvous,
  rankVenues,
  assessVenues,
  compareJourneys,
  computeFairnessScore,
  type PlanningOptions,
} from './index.js'

const engine = new OfflineEngine()
const cafe = { name: 'Tea', venueType: 'cafe', lat: 0, lon: 180 }
const people = [
  { lat: 0, lon: 179.995 },
  { lat: 0, lon: -179.995 },
]
it.each(['auto', 'hull', 'isochrone'] as const)(
  'resolves date-line groups and bounds venue requests for %s',
  async (strategy) => {
    const boxes: number[][] = []
    const result = await findRendezvous(engine, {
      participants: people,
      mode: 'walk',
      maxTimeMinutes: 20,
      strategy,
      venueTypes: ['cafe'],
      venueSearch: async (area) => {
        boxes.push(area.coordinates[0].map((p) => p[0]))
        return [cafe, { ...cafe, lon: 0, name: 'Wrong' }]
      },
    })
    expect(result.map((r) => r.venue.name)).toEqual(['Tea'])
    expect(Object.values(result[0].travelTimes)).toEqual([6.7, 6.7])
    expect(boxes).toHaveLength(2)
    for (const xs of boxes) {
      expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(0.03)
      expect(xs.every((x) => Math.abs(x) <= 180)).toBe(true)
    }
    const [middle] = await findRendezvous(engine, {
      participants: [...people].reverse(),
      mode: 'walk',
      maxTimeMinutes: 20,
      strategy,
    })
    expect(Math.abs(middle.venue.lon)).toBeCloseTo(180, 3)
  },
)
it('checks conservative limits without discarding a useful explanation', async () => {
  const options: PlanningOptions = {
    participants: [
      { label: 'A', geohash: 'gcpvj0' },
      { label: 'B', lat: 51.5074, lon: -0.1278 },
    ],
    mode: 'walk',
    maxTimeMinutes: 10,
  }
  const venues = [{ ...cafe, lat: 51.51365283203125, lon: -0.1263427734375 }]
  expect(await rankVenues(engine, venues, options)).toHaveLength(1)
  options.uncertainty = 'upper'
  expect(await rankVenues(engine, venues, options)).toHaveLength(0)
  const [review] = await assessVenues(engine, venues, options)
  expect(review.extraMinutes).toEqual({ A: 6 })
  expect(review.requiredLimit).toBe(16)
  expect(review.feasible).toBe(false)
})
it('identifies the smallest concession for the East Midlands example', () => {
  const result = compareJourneys(
    [
      { venue: cafe, travelTimes: { Alice: 47.6, Bob: 42.9, Carol: 66 } },
      { venue: { ...cafe, name: 'Next' }, travelTimes: { Alice: 68.9, Bob: 57.6, Carol: 43.9 } },
    ],
    { Alice: 60, Bob: 60, Carol: 60 },
  )
  expect(result[0].extraMinutes).toEqual({ Carol: 6 })
  expect(result[0].requiredLimit).toBe(66)
  expect(result[0].longest).toBe(66)
  expect(result[0].total).toBeCloseTo(156.5)
})
it('supports weights, scheduled journeys, costs and carbon without changing default scores', async () => {
  expect(computeFairnessScore([2, 4], 'min_total', [3, 1])).toBe(10)
  expect(() => computeFairnessScore([1, 2], 'min_total', [1, 0])).toThrow()
  const options: PlanningOptions = {
    participants: people,
    mode: 'walk',
    maxTimeMinutes: 20,
    arriveBy: 1000,
    journeyDetails: ({ participant }) => ({
      durationMinutes: participant === 0 ? 8 : 10,
      cost: 2,
      carbonGrams: 15,
    }),
    objectives: { cost: 2, carbonGrams: 0.1 },
  }
  const [a] = await assessVenues(engine, [{ ...cafe, opensAt: 900, closesAt: 1001 }], options)
  expect(a.score).toBe(21)
  expect(a.departures).toEqual({ participant_0: 992, participant_1: 990 })
  expect(await rankVenues(engine, [{ ...cafe, closesAt: 1000 }], options)).toHaveLength(0)
})
it('filters unmet requirements and opening times before requesting journeys', async () => {
  const journeys: string[] = []
  const options: PlanningOptions = {
    participants: [{ ...people[0], requires: ['step-free'] }, people[1]],
    mode: 'walk',
    maxTimeMinutes: 20,
    arriveBy: 500,
    journeyDetails: ({ venue }) => {
      journeys.push(venue.name)
      return {}
    },
  }
  const accessible = { ...cafe, facilities: ['step-free'] }
  const results = await rankVenues(
    engine,
    [cafe, { ...accessible, closesAt: 500 }, { ...accessible, opensAt: 500 }],
    options,
  )
  expect(results).toHaveLength(1)
  expect(journeys).toEqual(['Tea', 'Tea'])
  expect(results[0].venue.opensAt).toBe(500)
})
it('uses fares to break a tie and excludes missed services', async () => {
  const options: PlanningOptions = {
    participants: people,
    mode: 'walk',
    maxTimeMinutes: 20,
    objectives: { cost: 1 },
    journeyDetails: async ({ venue }) =>
      venue.name === 'Closed' ? null : { cost: venue.name === 'Free' ? 0 : 5 },
  }
  const ranked = await rankVenues(
    engine,
    [cafe, { ...cafe, name: 'Closed' }, { ...cafe, name: 'Free' }],
    options,
  )
  expect(ranked.map((s) => s.venue.name)).toEqual(['Free', 'Tea'])
  expect(ranked[1].score).toBeCloseTo(ranked[0].fairnessScore + 10)
  await expect(rankVenues(engine, [cafe], { ...options, journeyDetails: () => ({}) })).rejects.toThrow(
    /Missing journey metric/,
  )
  await expect(
    rankVenues(engine, [cafe], { ...options, journeyDetails: () => ({ cost: -1 }) }),
  ).rejects.toThrow(/Invalid journey metric/)
})
it('stops after cancellation in the timetable lookup', async () => {
  const cancel = new AbortController()
  let calls = 0
  await expect(
    assessVenues(engine, [cafe], {
      participants: people,
      mode: 'walk',
      maxTimeMinutes: 20,
      signal: cancel.signal,
      journeyDetails: async () => {
        calls++
        cancel.abort(new Error('cancelled'))
        return {}
      },
    }),
  ).rejects.toThrow('cancelled')
  expect(calls).toBe(1)
})
it('ignores partial records and rejects scores that overflow', () => {
  expect(compareJourneys([{ venue: cafe, travelTimes: { A: 1 } }], { A: 10, B: 10 })).toEqual([])
  expect(() => computeFairnessScore([5, 9], 'min_max', [Number.MAX_VALUE, 1])).toThrow(/overflow/)
})
