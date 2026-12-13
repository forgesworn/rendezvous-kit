import { assessVenues, compareJourneys, computeFairnessScore } from './lib/index.js'
import { distanceFromCoords, EARTH_RADIUS_M } from './lib/geohash/geodesy.js'

/** Find matches in the latitude-sorted pack without disclosing the centre or category. */
export function withinRadius(rows, centre, types, metres) {
  const y = centre.lat * 1e5
  const span = Math.ceil((metres * 180 * 1e5) / (Math.PI * EARTH_RADIUS_M))
  let lo = 0,
    hi = rows.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (rows[mid][2] < y - span) lo = mid + 1
    else hi = mid
  }
  const hits = []
  for (let i = lo; i < rows.length && rows[i][2] <= y + span; i++) {
    const [name, venueType, latE5, lonE5, entries, outline] = rows[i]
    if (!types.includes(venueType)) continue
    const lat = latE5 / 1e5,
      lon = lonE5 / 1e5
    if (distanceFromCoords(centre.lat, centre.lon, lat, lon) <= metres)
      hits.push(entries ? { name, venueType, lat, lon, entries, outline } : { name, venueType, lat, lon })
  }
  return hits
}

/** Keep the visible five, then sample different streets among the highest ranked estimates. */
export function roadCandidates(venues, limit) {
  if (venues.length <= limit || limit <= 5) return venues.slice(0, limit)
  const chosen = venues.slice(0, 5)
  const pool = venues.slice(5, limit * 8)
  // Relax the spacing in dense clusters. A small pool bounds the work in large cities.
  for (const gap of [180, 75, 0]) {
    for (const v of pool) {
      if (chosen.includes(v)) continue
      if (gap && chosen.some((p) => distanceFromCoords(v.lat, v.lon, p.lat, p.lon) < gap)) continue
      chosen.push(v)
      if (chosen.length === limit) return chosen
    }
  }
  return chosen
}

/** Retain exact minutes for priority previews. The SDK rounds travelTimes for display. */
export async function assessPlaces(engine, venues, options) {
  const minutes = new Map()
  const results = await assessVenues(engine, venues, {
    ...options,
    journeyDetails({ venue, participant, durationMinutes }) {
      if (!minutes.has(venue)) minutes.set(venue, { order: minutes.size, times: [] })
      minutes.get(venue).times[participant] = durationMinutes
      return {}
    },
  })
  for (const result of results) {
    const { order, times } = minutes.get(result.venue)
    result.order = order
    result.priorityTimes =
      options.uncertainty === 'upper'
        ? times.map((time, i) => result.travelTimeRanges?.[options.participants[i].label]?.maxMinutes ?? time)
        : times
  }
  return results
}

/** Find all three priority winners without sorting a city-sized list three times. */
export function priorityWinners(pool, points, strategies) {
  const weights = points.map((p) => p.weight ?? 1)
  const best = {}
  if (pool[0].feasible) {
    for (const r of pool) {
      if (!r.feasible) break
      const times = r.priorityTimes ?? points.map((p) => r.travelTimes[p.label])
      for (const id of strategies) {
        const score = computeFairnessScore(times, id, weights)
        if (!best[id] || score < best[id].score || (score === best[id].score && r.order < best[id].order))
          best[id] = { score, venue: r.venue, order: r.order }
      }
    }
  } else {
    // Delegate the ordering of over-budget journeys to the SDK.
    const scores = [...pool]
      .sort((a, b) => a.order - b.order)
      .map((r) => ({
        venue: r.venue,
        travelTimes: Object.fromEntries(
          points.map((p, i) => [p.label, r.priorityTimes?.[i] ?? r.travelTimes[p.label]]),
        ),
      }))
    const limits = Object.fromEntries(points.map((p) => [p.label, p.maxTimeMinutes]))
    const importance = Object.fromEntries(points.map((p, i) => [p.label, weights[i]]))
    for (const id of strategies) best[id] = compareJourneys(scores, limits, id, importance)[0]
  }
  return best
}
