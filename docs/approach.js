import { distanceFromCoords } from './lib/geohash/geodesy.js'
import { journeyFor, prepareGuide } from './guidance.js'

const eligible = (road) =>
  (road.mode === 'drive' || road.mode === 'cycle') &&
  Number.isInteger(road.endGap) &&
  road.endGap >= 15 &&
  road.endGap <= 500
const valid = (lat, lon) =>
  Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lon) && Math.abs(lon) <= 180

/** A walk can start at the checked road endpoint. Never infer the target from the gap alone. */
export function walkingRequest(road, pin) {
  if (!eligible(road) || road.walk || !pin || !valid(pin.lat, pin.lon)) return null
  const [lat, lon] = road.path.at(-1)
  if (!valid(lat, lon)) return null
  const gap = distanceFromCoords(lat, lon, pin.lat, pin.lon)
  if (gap <= 15 || gap > 500 || Math.round(gap) !== road.endGap) return null
  return { from: { lat, lon }, to: { lat: pin.lat, lon: pin.lon } }
}

/** Validate the walking part independently, including on offline restore.
 * The requested pin itself is never persisted. Its rounded gap bounds how far
 * the end of a saved walk can be from the end of the road route.
 */
export function prepareWalk(road) {
  if (road.walk === undefined) return null
  const walk = road.walk
  if (
    !eligible(road) ||
    !walk ||
    walk.walk !== undefined ||
    walk.mode !== 'walk' ||
    walk.name !== road.name ||
    walk.endGap !== undefined ||
    !Number.isFinite(walk.distanceKm) ||
    walk.distanceKm <= 0 ||
    !Number.isFinite(walk.durationMinutes) ||
    walk.durationMinutes <= 0
  )
    throw Error('Invalid final walk')
  const guide = prepareGuide(walk)
  const end = road.path.at(-1)
  if (
    walk.steps.some((step) => step.ferry) ||
    distanceFromCoords(...end, ...walk.path[0]) > 15 ||
    Math.abs(distanceFromCoords(...end, ...walk.path.at(-1)) - road.endGap) > 15.5
  )
    throw Error('Disconnected final walk')
  return guide
}

/** Accept a pedestrian route only when its geometry meets both requested points. */
export function checkedWalk(road, pin, route) {
  const request = walkingRequest(road, pin)
  if (!request) throw Error('No final walk requested')
  const walk = {
    ...journeyFor({ ...route, origin: request.from, destination: request.to }, road.name, 'walk'),
    distanceKm: route.distanceKm,
    durationMinutes: route.durationMinutes,
  }
  prepareWalk({ ...road, walk })
  return walk
}

/** Reserve whole minutes for the separate walking part on departure boards. */
export function walkTime(walk) {
  return walk ? Math.ceil(walk.durationMinutes) : 0
}

/** Label the actual path separately from the gap it replaces. */
export function walkNote(walk) {
  const length =
    walk.distanceKm >= 1 ? walk.distanceKm.toFixed(1) + ' km' : Math.round(walk.distanceKm * 1000) + ' m'
  return 'Final walk · ' + length + ' · ' + walkTime(walk) + ' min'
}
