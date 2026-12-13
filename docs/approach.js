import { distanceFromCoords } from './lib/geohash/geodesy.js'
import { journeyFor, prepareGuide } from './guidance.js'

const eligible = (road, gap) =>
  (road.mode === 'drive' || road.mode === 'cycle') && Number.isInteger(gap) && gap >= 15 && gap <= 500
const valid = (lat, lon) =>
  Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lon) && Math.abs(lon) <= 180

// The unqualified "walk" field is the final leg in existing offline journeys.
function connection(road, key) {
  if (key === 'firstWalk') return { gap: road.startGap, point: road.path[0], first: true }
  if (key === 'walk') return { gap: road.endGap, point: road.path.at(-1), first: false }
  throw Error('Unknown walking stage')
}

/** Request exactly one walk in travel order. Never infer a pin from a distance. */
export function walkingRequest(road, pin, key = 'walk') {
  const {
    gap,
    point: [lat, lon],
    first,
  } = connection(road, key)
  if (!eligible(road, gap) || road[key] || !pin || !valid(pin.lat, pin.lon) || !valid(lat, lon)) return null
  const metres = distanceFromCoords(lat, lon, pin.lat, pin.lon)
  if (metres <= 15 || metres > 500 || Math.round(metres) !== gap) return null
  const selected = { lat: pin.lat, lon: pin.lon }
  return first ? { from: selected, to: { lat, lon } } : { from: { lat, lon }, to: selected }
}

/** Recheck the join and the saved gap on restore. The original pin is not saved. */
export function prepareWalk(road, key = 'walk') {
  const walk = road[key]
  if (walk === undefined) return null
  const { gap, point, first } = connection(road, key)
  if (
    !eligible(road, gap) ||
    !walk ||
    walk.walk !== undefined ||
    walk.firstWalk !== undefined ||
    walk.mode !== 'walk' ||
    walk.name !== road.name ||
    walk.startGap !== undefined ||
    walk.endGap !== undefined ||
    !Number.isFinite(walk.distanceKm) ||
    walk.distanceKm <= 0 ||
    !Number.isFinite(walk.durationMinutes) ||
    walk.durationMinutes <= 0
  )
    throw Error('Invalid walking stage')
  const guide = prepareGuide(walk)
  if (
    walk.steps.some((step) => step.ferry) ||
    distanceFromCoords(...point, ...walk.path.at(first ? -1 : 0)) > 15 ||
    Math.abs(distanceFromCoords(...point, ...walk.path.at(first ? 0 : -1)) - gap) > 15.5
  )
    throw Error('Disconnected walking stage')
  return guide
}

/** Accept a pedestrian route only when its geometry meets both requested points. */
export function checkedWalk(road, pin, route, key = 'walk') {
  const request = walkingRequest(road, pin, key)
  if (!request) throw Error('No walk requested')
  const walk = {
    ...journeyFor({ ...route, origin: request.from, destination: request.to }, road.name, 'walk'),
    distanceKm: route.distanceKm,
    durationMinutes: route.durationMinutes,
  }
  prepareWalk({ ...road, [key]: walk }, key)
  return walk
}

/** Reserve whole minutes for the separate walking part on departure boards. */
export function walkTime(walk) {
  return walk ? Math.ceil(walk.durationMinutes) : 0
}

/** Label the actual path separately from the gap it replaces. */
export function walkNote(walk, key = 'walk') {
  const length =
    walk.distanceKm >= 1 ? walk.distanceKm.toFixed(1) + ' km' : Math.round(walk.distanceKm * 1000) + ' m'
  return (key === 'firstWalk' ? 'First walk · ' : 'Final walk · ') + length + ' · ' + walkTime(walk) + ' min'
}

/** Count each checked stage once, rounding each duration up independently. */
export function walkingMinutes(plan) {
  return walkTime(plan?.firstWalk) + walkTime(plan?.walk)
}

/** Include checked footpaths in the total distance. */
export function walkingKm(plan) {
  return (plan?.firstWalk?.distanceKm ?? 0) + (plan?.walk?.distanceKm ?? 0)
}

/** Keep any unconfirmed gaps visible even when the other end is connected. */
export function remainingGaps(plan, [start, end]) {
  return [plan?.firstWalk ? 0 : start, plan?.walk ? 0 : end]
}

/** List the confirmed walks in travel order. */
export function walkingNotes(plan) {
  return [plan?.firstWalk && walkNote(plan.firstWalk, 'firstWalk'), plan?.walk && walkNote(plan.walk)]
    .filter(Boolean)
    .join(' · ')
}
