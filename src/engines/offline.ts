import { distanceFromCoords } from 'geohash-kit/core'
import { circleToPolygon } from '../geo.js'
import { SPEED_KMH } from '../hull.js'
import type { Isochrone, LatLon, RouteGeometry, RouteMatrix, RoutingEngine, TransportMode } from '../types.js'

/** Local straight-line estimates. Does not account for roads, barriers or timetables. */
export class OfflineEngine implements RoutingEngine {
  readonly name = 'Offline'
  readonly offline = true
  readonly speedsKmh: Readonly<Record<TransportMode, number>>

  constructor(options: { speedsKmh?: Partial<Record<TransportMode, number>> } = {}) {
    this.speedsKmh = Object.freeze({ ...SPEED_KMH, ...options.speedsKmh })
    if (Object.values(this.speedsKmh).some((s) => !Number.isFinite(s) || s <= 0)) {
      throw new RangeError('Speeds must be positive and finite')
    }
  }

  private measure(a: LatLon, b: LatLon, mode: TransportMode) {
    const distanceKm = distanceFromCoords(a.lat, a.lon, b.lat, b.lon) / 1000
    return { distanceKm, durationMinutes: (distanceKm * 60) / this.speedsKmh[mode] }
  }

  /** Approximate the travel budget with a geodesic circle. */
  async computeIsochrone(
    origin: LatLon,
    mode: TransportMode,
    timeMinutes: number,
    signal?: AbortSignal,
  ): Promise<Isochrone> {
    signal?.throwIfAborted()
    const metres = (this.speedsKmh[mode] * 1000 * timeMinutes) / 60
    return { origin, mode, timeMinutes, polygon: circleToPolygon([origin.lon, origin.lat], metres) }
  }

  /** Estimate all travel times locally. */
  async computeRouteMatrix(
    origins: LatLon[],
    destinations: LatLon[],
    mode: TransportMode,
    signal?: AbortSignal,
  ): Promise<RouteMatrix> {
    signal?.throwIfAborted()
    const entries = origins.flatMap((a, originIndex) =>
      destinations.map((b, destinationIndex) => ({
        originIndex,
        destinationIndex,
        ...this.measure(a, b, mode),
      })),
    )
    return { origins, destinations, entries }
  }

  /** Return a direct line for visualisation, without navigation instructions. */
  async computeRoute(
    origin: LatLon,
    destination: LatLon,
    mode: TransportMode,
    signal?: AbortSignal,
  ): Promise<RouteGeometry> {
    signal?.throwIfAborted()
    return {
      origin,
      destination,
      mode,
      ...this.measure(origin, destination, mode),
      geometry: {
        type: 'LineString',
        coordinates: [
          [origin.lon, origin.lat],
          [destination.lon, destination.lat],
        ],
      },
    }
  }
}
