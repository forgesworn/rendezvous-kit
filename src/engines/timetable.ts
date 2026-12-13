import type { LatLon } from '../types.js'
import { decodePolyline } from './polyline.js'

/** A public transport ride or walk. Times are Unix milliseconds. Coordinates are [longitude, latitude]. */
export interface TimetableLeg {
  mode: string
  service: string
  headsign: string
  from: string
  to: string
  departure: number
  arrival: number
  coordinates: number[][]
}

/** A checked connection, including any access walks reported by OpenTripPlanner. */
export interface TimetableJourney {
  departure: number
  arrival: number
  /** Door to door, including interchange time. */
  durationMinutes: number
  /** Time from departure until the meeting, or the journey duration without a deadline. */
  requiredMinutes: number
  legs: TimetableLeg[]
}

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object'
const text = (value: unknown) => (typeof value === 'string' ? value.trim().slice(0, 120) : '')
const timestamp = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value < 253402300800000
const transit = new Set([
  'BUS',
  'COACH',
  'RAIL',
  'SUBWAY',
  'TRAM',
  'FERRY',
  'FUNICULAR',
  'GONDOLA',
  'CABLE_CAR',
  'TROLLEYBUS',
  'MONORAIL',
  'AIRPLANE',
])

function location({ lat, lon }: LatLon) {
  if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lon) || Math.abs(lon) > 180)
    throw new RangeError('Invalid timetable location')
  return { location: { coordinate: { latitude: lat, longitude: lon } } }
}

function itinerary(node: unknown, deadline?: number): TimetableJourney | null {
  if (!object(node)) return null
  const { startTime: departure, endTime: arrival, legs: parts } = node
  if (
    !timestamp(departure) ||
    !timestamp(arrival) ||
    arrival <= departure ||
    (deadline !== undefined && arrival > deadline) ||
    !Array.isArray(parts) ||
    !parts.length ||
    parts.length > 64
  )
    return null
  let previous = departure
  let ride = false
  const legs: TimetableLeg[] = []
  for (const part of parts) {
    if (!object(part)) return null
    const { startTime, endTime, mode, from, to, route } = part
    if (
      !timestamp(startTime) ||
      !timestamp(endTime) ||
      startTime < previous ||
      endTime < startTime ||
      (!legs.length && startTime !== departure) ||
      !object(from) ||
      !object(to) ||
      !text(from.name) ||
      !text(to.name) ||
      typeof mode !== 'string' ||
      (mode !== 'WALK' && !transit.has(mode))
    )
      return null
    if (mode !== 'WALK') {
      if (!object(route) || endTime === startTime) return null
      ride = true
    }
    legs.push({
      mode,
      from: text(from.name),
      to: text(to.name),
      departure: startTime,
      arrival: endTime,
      service: object(route) ? text(route.shortName) || text(route.longName) : '',
      headsign: text(part.headsign),
      coordinates: [],
    })
    previous = endTime
  }
  if (!ride || previous !== arrival) return null
  return {
    departure,
    arrival,
    legs,
    durationMinutes: (arrival - departure) / 60000,
    requiredMinutes: ((deadline ?? arrival) - departure) / 60000,
  }
}

/**
 * Build an OpenTripPlanner GTFS GraphQL POST body and matching response reader. No I/O.
 * Supply latestArrival in Unix milliseconds to pick the latest feasible departure.
 * Otherwise choose the earliest arrival. Set geometry to false for time comparisons.
 */
export function timetableQuery(
  origin: LatLon,
  destination: LatLon,
  { latestArrival, geometry = true }: { latestArrival?: number; geometry?: boolean } = {},
) {
  if (latestArrival !== undefined && !timestamp(latestArrival)) throw new RangeError('Invalid meeting time')
  const variables = {
    origin: location(origin),
    destination: location(destination),
    dateTime: latestArrival === undefined ? null : { latestArrival: new Date(latestArrival).toISOString() },
  }
  const query =
    'query Trip($origin:PlanLabeledLocationInput!,$destination:PlanLabeledLocationInput!,$dateTime:PlanDateTimeInput){' +
    'planConnection(origin:$origin,destination:$destination,dateTime:$dateTime,first:3){edges{node{' +
    'startTime endTime legs{mode startTime endTime headsign route{shortName longName} from{name} to{name}' +
    (geometry ? ' legGeometry{points}' : '') +
    '}}}}}'
  function read(response: unknown): TimetableJourney | null {
    if (
      !object(response) ||
      (response.errors && (!Array.isArray(response.errors) || response.errors.length)) ||
      !object(response.data) ||
      !object(response.data.planConnection)
    )
      return null
    const { edges } = response.data.planConnection
    if (!Array.isArray(edges)) return null
    let best: TimetableJourney | null = null
    let parts: unknown[] = []
    for (const edge of edges.slice(0, 3)) {
      if (!object(edge) || !object(edge.node)) continue
      const trip = itinerary(edge.node, latestArrival)
      if (!trip) continue
      if (
        best &&
        (latestArrival !== undefined && best.departure !== trip.departure
          ? best.departure > trip.departure
          : best.arrival <= trip.arrival)
      )
        continue
      best = trip
      parts = edge.node.legs as unknown[]
    }
    // Decode only the chosen journey. Keep separate segments so a missing
    // transfer or a broken shape never invents a connecting path.
    if (best && geometry) {
      let remaining = 100000
      for (const [index, part] of parts.entries()) {
        if (!object(part) || !object(part.legGeometry)) continue
        const { points } = part.legGeometry
        if (typeof points !== 'string' || points.length > remaining * 12) continue
        try {
          const line = decodePolyline(points, 1e5, remaining)
          remaining -= line.length
          best.legs[index].coordinates = line
        } catch {
          // A service can still have usable times without a drawable path.
        }
      }
    }
    return best
  }
  return { body: { query, variables }, read }
}
