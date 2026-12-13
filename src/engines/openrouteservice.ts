import type { RoutingEngine, Isochrone, RouteMatrix, RouteGeometry, LatLon, TransportMode } from '../types.js'
import { requestSignal, normaliseMetric, validateHttpUrl, validateTimeout, safeJson, truncateBody } from '../validate.js'

const ORS_BASE = 'https://api.openrouteservice.org'

const MODE_MAP: Record<TransportMode, string> = {
  drive: 'driving-car',
  cycle: 'cycling-regular',
  walk: 'foot-walking',
  public_transit: 'driving-car', // ORS doesn't support public transit; fallback to driving
}

/** Constructor options for the OpenRouteService engine adapter. */
export interface OpenRouteServiceOptions {
  /** ORS API key (required — obtain from https://openrouteservice.org/dev). */
  apiKey: string
  /** Base URL override. Defaults to the public ORS API (`https://api.openrouteservice.org`). */
  baseUrl?: string
  /** Request timeout in milliseconds (default 30 000). */
  timeoutMs?: number
}

/**
 * OpenRouteService routing engine adapter.
 *
 * Requires an API key from https://openrouteservice.org/dev.
 * Supports isochrone computation and route matrices.
 * Note: ORS does not support `public_transit` mode — falls back to driving.
 *
 * @example
 * ```typescript
 * const engine = new OpenRouteServiceEngine({ apiKey: 'your-key' })
 * ```
 */
export class OpenRouteServiceEngine implements RoutingEngine {
  readonly name = 'OpenRouteService'
  private readonly apiKey: string
  private readonly baseUrl: string
  private readonly timeoutMs: number

  constructor(options: OpenRouteServiceOptions) {
    this.apiKey = options.apiKey
    this.baseUrl = options.baseUrl
      ? validateHttpUrl(options.baseUrl, 'OpenRouteServiceEngine baseUrl')
      : ORS_BASE
    this.timeoutMs = validateTimeout(options.timeoutMs, 'OpenRouteServiceEngine')
  }

  async computeIsochrone(origin: LatLon, mode: TransportMode, timeMinutes: number, signal?: AbortSignal): Promise<Isochrone> {
    const profile = MODE_MAP[mode]
    const body = {
      locations: [[origin.lon, origin.lat]],
      range: [timeMinutes * 60],
      range_type: 'time',
    }

    const response = await fetch(`${this.baseUrl}/v2/isochrones/${profile}`, {
      method: 'POST',
      headers: {
        'Authorization': this.apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: requestSignal(this.timeoutMs, signal),
    })

    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new Error(`ORS isochrone API error ${response.status}: ${truncateBody(text)}`)
    }

    const data = await safeJson<{
      features: Array<{ geometry: { type: 'Polygon'; coordinates: number[][][] } }>
    }>(response, 'ORS isochrone')

    if (!data.features?.length) {
      throw new Error('ORS returned no isochrone features')
    }

    return {
      origin,
      mode,
      timeMinutes,
      polygon: data.features[0].geometry,
    }
  }

  async computeRouteMatrix(origins: LatLon[], destinations: LatLon[], mode: TransportMode, signal?: AbortSignal): Promise<RouteMatrix> {
    const profile = MODE_MAP[mode]
    const allLocations = [...origins, ...destinations]
    const body = {
      locations: allLocations.map(p => [p.lon, p.lat]),
      sources: origins.map((_, i) => i),
      destinations: destinations.map((_, i) => i + origins.length),
      metrics: ['duration', 'distance'],
    }

    const response = await fetch(`${this.baseUrl}/v2/matrix/${profile}`, {
      method: 'POST',
      headers: {
        'Authorization': this.apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: requestSignal(this.timeoutMs, signal),
    })

    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new Error(`ORS matrix API error ${response.status}: ${truncateBody(text)}`)
    }

    const data = await safeJson<{
      durations: (number | null)[][]
      distances: (number | null)[][]
    }>(response, 'ORS matrix')

    const entries = []
    for (let oi = 0; oi < origins.length; oi++) {
      for (let di = 0; di < destinations.length; di++) {
        const dur = data.durations?.[oi]?.[di]
        const dist = data.distances?.[oi]?.[di]
        entries.push({
          originIndex: oi,
          destinationIndex: di,
          durationMinutes: normaliseMetric(dur, 60),
          distanceKm: normaliseMetric(dist, 1000),
        })
      }
    }

    return { origins, destinations, entries }
  }

  async computeRoute(_origin: LatLon, _destination: LatLon, _mode: TransportMode, _signal?: AbortSignal): Promise<RouteGeometry> {
    throw new Error('computeRoute is not yet implemented for OpenRouteService')
  }
}
