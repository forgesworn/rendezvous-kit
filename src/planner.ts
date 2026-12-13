import { decode, distanceFromCoords } from 'geohash-kit/core'
import { SPEED_KMH } from './hull.js'
import type {
  FairnessStrategy,
  LatLon,
  PlanningOptions,
  RendezvousSuggestion,
  RoutingEngine,
  TransportMode,
  TravelTimeRange,
  Venue,
} from './types.js'

interface Traveller {
  point: LatLon
  label: string
  mode: TransportMode
  minutes: number
  radiusKm: number
}

export function prepare(options: PlanningOptions): Traveller[] {
  const { participants, matrixBatchSize = 1000 } = options
  options.signal?.throwIfAborted()
  if (participants.length < 2) throw new RangeError('findRendezvous requires at least 2 participants')
  if (participants.length > 100) throw new RangeError('findRendezvous supports at most 100 participants')
  if (!Number.isSafeInteger(matrixBatchSize) || matrixBatchSize < 1)
    throw new RangeError('Invalid matrixBatchSize')
  if (options.limit !== undefined && !Number.isFinite(options.limit)) throw new RangeError('Invalid limit')
  if (options.strategy !== undefined && !['hull', 'isochrone', 'auto'].includes(options.strategy))
    throw new RangeError('Invalid strategy')
  if (options.fairness !== undefined && !['min_max', 'min_total', 'min_variance'].includes(options.fairness))
    throw new RangeError('Invalid fairness strategy')
  const used = new Set<string>()
  return participants.map((p, i) => {
    const mode = p.mode ?? options.mode
    const minutes = p.maxTimeMinutes ?? options.maxTimeMinutes
    if (!mode || !Object.hasOwn(SPEED_KMH, mode)) throw new RangeError('Invalid transport mode')
    if (minutes === undefined || !Number.isFinite(minutes) || minutes <= 0)
      throw new RangeError('Invalid maxTimeMinutes')
    if (minutes > 1440) throw new RangeError('maxTimeMinutes exceeds 24-hour cap')
    const base = p.label ?? `participant_${i}`
    let label = base
    for (let n = 2; used.has(label); n++) label = base + ' (' + n + ')'
    used.add(label)
    let point: LatLon,
      radiusKm = 0
    if ('geohash' in p) {
      if (!p.geohash || p.geohash.length > 12) throw new RangeError('Invalid participant geohash')
      const { lat, lon, error } = decode(p.geohash)
      point = { lat, lon }
      radiusKm =
        Math.max(
          ...[-1, 1].map((side) => distanceFromCoords(lat, lon, lat + side * error.lat, lon + error.lon)),
        ) / 1000
    } else point = { lat: p.lat, lon: p.lon }
    if (!Number.isFinite(point.lat) || Math.abs(point.lat) > 90)
      throw new RangeError(`Invalid latitude for participant ${i}`)
    if (!Number.isFinite(point.lon) || Math.abs(point.lon) > 180)
      throw new RangeError(`Invalid longitude for participant ${i}`)
    return { point, mode, minutes, label, radiusKm }
  })
}

/** Compute the longest time, sum, or population standard deviation in minutes. */
export function computeFairnessScore(times: readonly number[], strategy: FairnessStrategy): number {
  if (!times.length || times.some((t) => !Number.isFinite(t) || t < 0))
    throw new RangeError('Invalid travel times')
  const total = times.reduce((sum, t) => sum + t, 0)
  switch (strategy) {
    case 'min_max':
      return Math.max(...times)
    case 'min_total':
      return total
    case 'min_variance': {
      const mean = total / times.length
      return Math.sqrt(times.reduce((sum, t) => sum + (t - mean) ** 2, 0) / times.length)
    }
    default:
      throw new RangeError('Invalid fairness strategy')
  }
}

async function travelTimes(
  engine: RoutingEngine,
  people: Traveller[],
  venues: Venue[],
  options: PlanningOptions,
) {
  const { matrixBatchSize: size = 1000, signal } = options
  const groups = new Map<TransportMode, number[]>()
  people.forEach(({ mode }, i) => {
    if (!groups.has(mode)) groups.set(mode, [])
    groups.get(mode)!.push(i)
  })
  const durations = venues.map(() => Array<number>(people.length).fill(-1))
  for (const [mode, indices] of groups) {
    for (let start = 0; start < indices.length; start += size) {
      const rows = indices.slice(start, start + size)
      const origins = rows.map((i) => people[i].point)
      const width = Math.floor(size / rows.length)
      for (let j = 0; j < venues.length; j += width) {
        signal?.throwIfAborted()
        const targets = venues.slice(j, j + width).map(({ lat, lon }) => ({ lat, lon }))
        const matrix = await engine.computeRouteMatrix(origins, targets, mode, signal)
        signal?.throwIfAborted()
        for (const { originIndex: row, destinationIndex: col, durationMinutes } of matrix.entries) {
          if (Number.isInteger(row) && rows[row] !== undefined && Number.isInteger(col) && targets[col]) {
            durations[j + col][rows[row]] = durationMinutes
          }
        }
      }
    }
  }
  return durations
}

/** Rank caller-supplied candidates without any venue lookup or isochrone request. */
export async function rankVenues(
  engine: RoutingEngine,
  venues: Venue[],
  options: PlanningOptions,
): Promise<RendezvousSuggestion[]> {
  return score(engine, venues, options, prepare(options))
}

export async function score(
  engine: RoutingEngine,
  venues: Venue[],
  options: PlanningOptions,
  people: Traveller[],
) {
  for (const { lat, lon } of venues) {
    if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lon) || Math.abs(lon) > 180)
      throw new RangeError('Invalid venue coordinates')
  }
  const durations = await travelTimes(engine, people, venues, options)
  const suggestions: RendezvousSuggestion[] = []
  const speeds = engine.speedsKmh ?? SPEED_KMH
  for (const [index, times] of durations.entries()) {
    if (times.some((t, i) => !Number.isFinite(t) || t < 0 || t > people[i].minutes)) continue
    const ranges: [string, TravelTimeRange][] = []
    const travelTimes = Object.fromEntries(
      people.map(({ label, mode, radiusKm }, i) => {
        if (radiusKm) {
          const margin = (radiusKm * 60) / speeds[mode]
          ranges.push([
            label,
            {
              minMinutes: Math.max(0, Math.floor((times[i] - margin) * 10) / 10),
              maxMinutes: Math.ceil((times[i] + margin) * 10) / 10,
            },
          ])
        }
        return [label, Math.round(times[i] * 10) / 10]
      }),
    )
    suggestions.push({
      venue: venues[index],
      travelTimes,
      ...(ranges.length ? { travelTimeRanges: Object.fromEntries(ranges) } : {}),
      fairnessScore: computeFairnessScore(times, options.fairness ?? 'min_max'),
    })
  }
  suggestions.sort((a, b) => a.fairnessScore - b.fairnessScore)
  return suggestions.slice(0, Math.max(1, Math.min(50, Math.round(options.limit ?? 5))))
}
