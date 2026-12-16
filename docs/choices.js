import { journeyFor, prepareGuide, accessGaps } from './guidance.js'
import { prepareRoute } from './map/index.js'
import { unwrapLongitude } from './lib/geohash/geodesy.js'

// Compare at the same precision travellers see in the list.
const shownKm = (km) => (km >= 1 ? Number(km.toFixed(1)) : Math.round(km * 1000) / 1000)

// A good "via" street distinguishes this path and covers a useful stretch of it.
function roadsOn(legs) {
  const roads = new Map()
  for (const leg of legs) {
    const road = leg.streetNames?.[0]
    if (typeof road !== 'string' || !road.trim()) continue
    const length = Number.isFinite(leg.distanceKm) ? Math.max(0, leg.distanceKm) : 0
    roads.set(road, (roads.get(road) || 0) + length)
  }
  return roads
}

// Sample by distance, not vertex count. Prefer the stretches furthest from
// the other paths so a badge doesn't suggest the wrong branch at a junction.
function positions(path, otherTracks) {
  const at = prepareRoute(path.map(([lat, lon]) => [lat, unwrapLongitude(lon, path[0][1])]))
  const samples = []
  for (let n = 2; n <= 18; n++) {
    const point = at(n / 20)
    const lat = point[0],
      lon = unwrapLongitude(point[1], 0)
    const gap = Math.min(...otherTracks.map((track) => track.locate(lat, lon).offsetMetres))
    samples.push({ point, gap: gap * (1 - Math.abs(n - 10) / 32) })
  }
  return samples.sort((a, b) => b.gap - a.gap).map((s) => s.point)
}

/** Prepare up to three independently navigable routes, retaining router order.
 * Validate each one before comparing or labelling any of them. */
export function journeyChoices(routes, name, mode) {
  const usable = []
  for (const route of routes.slice(0, 3)) {
    if (
      !Number.isFinite(route.distanceKm) ||
      route.distanceKm <= 0 ||
      !Number.isFinite(route.durationMinutes) ||
      route.durationMinutes <= 0
    )
      continue
    try {
      const journey = journeyFor(route, name, mode)
      const gaps = accessGaps(route)
      if (Math.max(...gaps) > 500) continue
      const { track } = prepareGuide(journey)
      const roads = roadsOn(route.legs)
      const warnings = []
      const ferry = route.legs.some((l) => l.ferry)
      if (ferry) warnings.push('Ferry')
      if (route.legs.some((l) => l.toll)) warnings.push('Tolls')
      if (route.legs.some((l) => l.rough)) warnings.push('Rough surface')
      const trip = {
        journey,
        gaps,
        ferry,
        warnings,
        durationMinutes: route.durationMinutes,
        distanceKm: route.distanceKm,
      }
      usable.push({ trip, track, roads })
    } catch {
      // A path missing a valid turn index or endpoint cannot be followed.
    }
  }
  if (usable.length < 2) return usable.map((item) => item.trip)
  const named = new Set()
  return usable.map(({ trip, roads }, i) => {
    const others = usable.filter((_, j) => j !== i)
    let via,
      sharing = Infinity,
      longest = -1
    for (const [road, length] of roads) {
      if (named.has(road)) continue
      const count = others.filter((r) => r.roads.has(road)).length
      if (count < sharing || (count === sharing && length > longest)) {
        via = road
        sharing = count
        longest = length
      }
    }
    if (via) named.add(via)
    const label = via ? 'Via ' + via : 'Route ' + (i + 1)
    const tags = []
    if (
      !usable.some((r) => r.trip.ferry) &&
      others.every((r) => Math.ceil(trip.durationMinutes) < Math.ceil(r.trip.durationMinutes))
    )
      tags.push('Fastest')
    if (others.every((r) => shownKm(trip.distanceKm) < shownKm(r.trip.distanceKm))) tags.push('Shortest')
    if (i === 0 && !tags.length) tags.push('Suggested')
    return {
      ...trip,
      label,
      tags,
      positions: positions(
        trip.journey.path,
        others.map((r) => r.track),
      ),
    }
  })
}
