import type {
  RoutingEngine, Isochrone, RouteMatrix, RouteGeometry, MatrixEntry,
  TransportMode, LatLon,
} from '../types.js'
import { requestSignal, normaliseMetric, validateHttpUrl, validateTimeout, safeJson, truncateBody } from '../validate.js'

const PROFILE: Record<TransportMode, string> = {
  drive: 'car',
  cycle: 'bike',
  walk: 'foot',
  public_transit: 'car', // OSRM does not support public transit; fallback to driving
}

/**
 * OSRM routing engine adapter (route matrix only).
 *
 * OSRM does not support isochrone computation — calling `computeIsochrone`
 * throws an error. Use this engine only when you need a fast route matrix
 * and are supplying your own intersection polygon.
 *
 * Requires a self-hosted OSRM instance — no API key needed.
 *
 * @example
 * ```typescript
 * const engine = new OsrmEngine({ baseUrl: 'http://localhost:5000' })
 * ```
 */
export class OsrmEngine implements RoutingEngine {
  readonly name = 'OSRM'
  private readonly baseUrl: string
  private readonly timeoutMs: number

  constructor(config: { baseUrl: string; timeoutMs?: number }) {
    this.baseUrl = validateHttpUrl(config.baseUrl, 'OsrmEngine baseUrl')
    this.timeoutMs = validateTimeout(config.timeoutMs, 'OsrmEngine')
  }

  computeIsochrone(_origin: LatLon, _mode: TransportMode, _timeMinutes: number, _signal?: AbortSignal): Promise<Isochrone> {
    throw new Error(
      'OSRM does not support isochrone computation. Use Valhalla, ORS, or GraphHopper instead.'
    )
  }

  async computeRouteMatrix(
    origins: LatLon[],
    destinations: LatLon[],
    mode: TransportMode,
    signal?: AbortSignal,
  ): Promise<RouteMatrix> {
    const profile = PROFILE[mode]
    const allCoords = [...origins, ...destinations]
      .map((c) => `${c.lon},${c.lat}`)
      .join(';')
    const sources = origins.map((_, i) => i).join(';')
    const dests = destinations.map((_, i) => origins.length + i).join(';')

    const res = await fetch(
      `${this.baseUrl}/table/v1/${profile}/${allCoords}?sources=${sources}&destinations=${dests}&annotations=duration,distance`,
      { signal: requestSignal(this.timeoutMs, signal) },
    )

    if (!res.ok) {
      const text = await res.text().catch(() => '')
      throw new Error(`OSRM matrix error: ${res.status} — ${truncateBody(text)}`)
    }

    // OSRM returns durations in seconds, distances in metres
    const data = await safeJson<{
      durations: (number | null)[][]
      distances: (number | null)[][]
    }>(res, 'OSRM matrix')

    const entries: MatrixEntry[] = []
    for (let oi = 0; oi < origins.length; oi++) {
      for (let di = 0; di < destinations.length; di++) {
        const dur = data.durations?.[oi]?.[di]
        const dist = data.distances?.[oi]?.[di]
        entries.push({
          originIndex: oi,
          destinationIndex: di,
          // OSRM returns seconds; convert to minutes
          durationMinutes: normaliseMetric(dur, 60),
          // OSRM returns metres; convert to km
          distanceKm: normaliseMetric(dist, 1000),
        })
      }
    }

    return { origins, destinations, entries }
  }

  async computeRoute(_origin: LatLon, _destination: LatLon, _mode: TransportMode, _signal?: AbortSignal): Promise<RouteGeometry> {
    throw new Error('computeRoute is not yet implemented for OSRM')
  }
}
