import { describe, expect, it, afterEach, vi } from 'vitest'
import {
  CachedEngine,
  OfflineEngine,
  ValhallaEngine,
  GraphHopperEngine,
  computeSearchHull,
  findRendezvous,
  rankVenues,
  searchVenues,
  polygonArea,
  intersectPolygonsAll,
  type GeoJSONPolygon,
  type RendezvousOptions,
  type Venue,
} from './index.js'
import { encode } from 'geohash-kit'

const participants = [
  { lat: 51.5, lon: -0.12, label: 'Ali' },
  { lat: 51.5, lon: -0.11, label: 'Bo' },
]
const defaults: RendezvousOptions = { participants, mode: 'walk', maxTimeMinutes: 15, venueTypes: ['cafe'] }
const cafe: Venue = { name: 'North', lat: 51.5009, lon: -0.115, venueType: 'cafe' }
const triangle: GeoJSONPolygon = {
  type: 'Polygon',
  coordinates: [
    [
      [0, 0],
      [1, 0],
      [0, 1],
      [0, 0],
    ],
  ],
}
const config = { baseUrl: 'https://example.invalid' }
afterEach(() => vi.unstubAllGlobals())

describe('planner', () => {
  it('buffers a line and a single shared position into a search area', () => {
    for (const points of [participants, [participants[0], participants[0]]]) {
      const hull = computeSearchHull(points, 'walk', 15)
      expect(polygonArea({ type: 'Polygon', coordinates: [[...hull, hull[0]]] })).toBeGreaterThan(100)
    }
  })
  it('rejects bbox corners and holes and preserves named centres', async () => {
    const elements = [
      [0.8, 0.8],
      [0.2, 0.2],
      [0.1, 0.1],
    ].map(([lon, lat], id) => ({
      type: 'way',
      id,
      center: { lon, lat },
      tags: { name: 'Cafe ' + id, amenity: 'cafe' },
    }))
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ elements })),
    )
    const hole = [
      [0.15, 0.15],
      [0.15, 0.25],
      [0.25, 0.25],
      [0.25, 0.15],
      [0.15, 0.15],
    ]
    const polygon: GeoJSONPolygon = { type: 'Polygon', coordinates: [...triangle.coordinates, hole] }
    expect((await searchVenues(polygon, ['cafe'])).map((v) => v.name)).toEqual(['Cafe 2'])
    const inner: GeoJSONPolygon = {
      type: 'Polygon',
      coordinates: [
        [
          [0.16, 0.16],
          [0.18, 0.16],
          [0.16, 0.18],
          [0.16, 0.16],
        ],
      ],
    }
    expect(intersectPolygonsAll([polygon, inner])).toEqual([])
  })
  it.each([
    ['Valhalla', ValhallaEngine],
    ['GraphHopper', GraphHopperEngine],
  ] as const)('maps absent routes to -1, preserves true zero (%s)', async (_name, Engine) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          sources_to_targets: [
            [
              { time: null, distance: null },
              { time: 0, distance: 0 },
            ],
          ],
          times: [[null, 0]],
          distances: [[null, 0]],
        }),
      ),
    )
    const result = await new Engine(config).computeRouteMatrix([participants[0]], participants, 'walk')
    expect(result.entries.map((e) => [e.durationMinutes, e.distanceKm])).toEqual([
      [-1, -1],
      [0, 0],
    ])
  })
  it('can plan without a single network call and inject local candidates', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const engine = new OfflineEngine()
    for (const strategy of ['isochrone', 'hull'] as const) {
      const opts = { ...defaults, strategy }
      const local = await findRendezvous(engine, {
        ...opts,
        venueSearch: async () => [cafe, { ...cafe, lat: 51 }],
      })
      expect(local.map((v) => v.venue)).toEqual([cafe])
      for (const extra of [{}, { venueSearch: false as const }, { venueTypes: [] }]) {
        expect((await findRendezvous(engine, { ...opts, ...extra }))[0].venue.name).toBe('Meeting point')
      }
    }
    expect(fetch).not.toHaveBeenCalled()
  })
  it('uses the configured endpoint only, even when it fails', async () => {
    const fetch = vi.fn(async (_url: string) => new Response('', { status: 503 }))
    vi.stubGlobal('fetch', fetch)
    for (const strategy of ['hull', 'isochrone'] as const) {
      await expect(
        findRendezvous(new OfflineEngine(), { ...defaults, strategy, overpassUrl: config.baseUrl }),
      ).rejects.toThrow('503')
    }
    expect(fetch.mock.calls.map((c) => c[0])).toEqual([config.baseUrl, config.baseUrl])
  })
  it('groups mixed modes, restores row and column indices, enforces individual budgets and retains duplicate names', async () => {
    const engine = new OfflineEngine({ speedsKmh: { walk: 4, cycle: 16 } })
    const matrix = vi.spyOn(engine, 'computeRouteMatrix')
    const opts = {
      ...defaults,
      matrixBatchSize: 1,
      participants: [
        { ...participants[0], mode: 'cycle' as const },
        { ...participants[1], label: 'Ali', maxTimeMinutes: 6 },
      ],
    }
    const west = { ...cafe, lon: -0.12, name: 'West' }
    const results = await rankVenues(engine, [west, cafe], opts)
    expect(matrix.mock.calls.map((c) => c[2])).toEqual(['cycle', 'cycle', 'walk', 'walk'])
    expect(results.map((s) => s.venue.name)).toEqual(['North'])
    expect(Object.values(results[0].travelTimes)).toEqual([1.4, 5.4])
  })
  it('returns uncertainty ranges, never hands the original geohash to the routing adapter', async () => {
    const engine = new OfflineEngine()
    const spy = vi.spyOn(engine, 'computeRouteMatrix')
    const [result] = await findRendezvous(engine, {
      ...defaults,
      venueSearch: false,
      participants: participants.map((p) => ({
        geohash: encode(p.lat, p.lon, 7),
        mode: 'walk',
        label: p.label,
      })),
    })
    const range = result.travelTimeRanges?.Ali
    expect(range?.minMinutes).toBeLessThan(result.travelTimes.Ali)
    expect(range?.maxMinutes).toBeGreaterThan(result.travelTimes.Ali)
    expect(spy.mock.calls[0][0][0]).not.toHaveProperty('geohash')
  })
  it('stops during an in-flight request without falling back', async () => {
    const abort = new AbortController()
    const fetch = vi.fn(async (_url, init) => {
      abort.abort()
      init.signal.throwIfAborted()
      return Response.json({ elements: [] })
    })
    vi.stubGlobal('fetch', fetch)
    await expect(
      findRendezvous(new ValhallaEngine(config), { ...defaults, signal: abort.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })
  it('bounds and expires the caller-owned cache, isolates results and preserves offline defaults', async () => {
    const engine = new OfflineEngine()
    const spy = vi.spyOn(engine, 'computeRouteMatrix')
    const clock = vi.spyOn(Date, 'now').mockReturnValue(0)
    try {
      const cached = new CachedEngine(engine, { maxEntries: 1, ttlMs: 100 })
      const run = () => findRendezvous(cached, defaults)
      const first = await run()
      first[0].travelTimes.Ali = 500
      expect((await run())[0].travelTimes.Ali).toBeLessThan(15)
      expect(spy).toHaveBeenCalledTimes(1)
      clock.mockReturnValue(101)
      await run()
      expect(spy).toHaveBeenCalledTimes(2)
      await cached.computeIsochrone(participants[0], 'walk', 10)
      await run()
      expect(spy).toHaveBeenCalledTimes(3)
    } finally {
      clock.mockRestore()
    }
  })
})

it('uses configured speeds for planning and treats mixed hulls symmetrically', async () => {
  const slow = new OfflineEngine({ speedsKmh: { walk: 2 } })
  const [result] = await findRendezvous(slow, defaults)
  expect(result.metadata?.strategy).toBe('isochrone')
  const search = vi.fn(async (_region: GeoJSONPolygon) => [cafe])
  const people = [
    { ...participants[0], mode: 'drive' as const },
    { ...participants[1], mode: 'walk' as const, maxTimeMinutes: 6 },
  ]
  for (const group of [people, [...people].reverse()]) {
    await findRendezvous(slow, { ...defaults, participants: group, strategy: 'hull', venueSearch: search })
  }
  expect(search.mock.calls[0][0]).toEqual(search.mock.calls[1][0])
})
it('never repopulates a cleared cache with in-flight results', async () => {
  const engine = new OfflineEngine()
  const call = vi.spyOn(engine, 'computeRoute')
  const cached = new CachedEngine(engine)
  const run = () => cached.computeRoute(participants[0], participants[1], 'walk')
  const pending = run()
  cached.clear()
  await pending
  await run()
  expect(call).toHaveBeenCalledTimes(2)
})
it('rejects invalid options and candidates before routing', async () => {
  const engine = new OfflineEngine()
  const matrix = vi.spyOn(engine, 'computeRouteMatrix')
  await expect(rankVenues(engine, [{ ...cafe, lon: 190 }], defaults)).rejects.toThrow(RangeError)
  await expect(rankVenues(engine, [], { ...defaults, fairness: 'bad' as never })).rejects.toThrow(RangeError)
  await expect(findRendezvous(engine, { ...defaults, strategy: 'bad' as never })).rejects.toThrow(RangeError)
  expect(matrix).not.toHaveBeenCalled()
})
