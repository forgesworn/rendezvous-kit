import type {
  RoutingEngine, Isochrone, RouteMatrix, RouteGeometry, MatrixEntry,
  TransportMode, LatLon, GeoJSONPolygon, RouteLeg,
} from '../types.js'
import { requestSignal, normaliseMetric, validateHttpUrl, validateTimeout, safeJson, truncateBody } from '../validate.js'

/**
 * Error thrown by ValhallaEngine when the server returns a non-200 response.
 * Includes the HTTP status code and response body for error handling
 * (e.g. detecting 402 Payment Required for L402 flows).
 */
export class ValhallaError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly body: string,
  ) {
    super(message)
    this.name = 'ValhallaError'
  }
}

/** Decode a polyline encoded with precision 6 (Valhalla default) into [lon, lat] pairs. */
function decodePolyline6(encoded: string): number[][] {
  if (typeof encoded !== 'string' || !encoded) throw new Error('Missing Valhalla route shape')
  const coordinates: number[][] = []
  let index = 0
  let lat = 0
  let lon = 0
  function delta(): number {
    let value = 0
    // A longitude change of 360 degrees fits in six five-bit groups.
    for (let shift = 0; shift < 30 && index < encoded.length; shift += 5) {
      const byte = encoded.charCodeAt(index++) - 63
      if (byte < 0 || byte > 63) break
      value |= (byte & 31) << shift
      if (byte < 32) return (value & 1) ? ~(value >> 1) : (value >> 1)
    }
    throw new Error('Invalid Valhalla route shape')
  }
  while (index < encoded.length) {
    lat += delta()
    lon += delta()
    if (Math.abs(lat) > 90e6 || Math.abs(lon) > 180e6) throw new Error('Invalid Valhalla coordinate')
    coordinates.push([lon / 1e6, lat / 1e6])
  }
  if (coordinates.length < 2) throw new Error('Incomplete Valhalla route shape')
  return coordinates
}

const COSTING: Record<TransportMode, string> = {
  drive: 'auto',
  cycle: 'bicycle',
  walk: 'pedestrian',
  public_transit: 'multimodal',
}

/**
 * Valhalla routing engine adapter.
 *
 * Requires a self-hosted Valhalla instance — no API key needed.
 * Supports isochrone computation and route matrices.
 *
 * @example
 * ```typescript
 * const engine = new ValhallaEngine({ baseUrl: 'http://localhost:8002' })
 * ```
 */
export class ValhallaEngine implements RoutingEngine {
  readonly name = 'Valhalla'
  private readonly baseUrl: string
  private readonly extraHeaders: Record<string, string>
  private readonly timeoutMs: number
  private readonly transport?: typeof fetch

  constructor(config: {
    baseUrl: string
    headers?: Record<string, string>
    timeoutMs?: number
    /** Optional Fetch implementation for all requests, including caller-specific network policies. */
    fetch?: typeof fetch
  }) {
    this.transport = config.fetch
    this.baseUrl = validateHttpUrl(config.baseUrl, 'ValhallaEngine baseUrl')
    this.extraHeaders = config.headers ?? {}
    this.timeoutMs = validateTimeout(config.timeoutMs, 'ValhallaEngine')
  }

  async computeIsochrone(
    origin: LatLon,
    mode: TransportMode,
    timeMinutes: number,
    signal?: AbortSignal,
  ): Promise<Isochrone> {
    const body = {
      locations: [{ lat: origin.lat, lon: origin.lon }],
      costing: COSTING[mode],
      contours: [{ time: timeMinutes }],
      polygons: true,
    }

    const res = await (this.transport ?? fetch)(`${this.baseUrl}/isochrone`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...this.extraHeaders },
      body: JSON.stringify(body),
      signal: requestSignal(this.timeoutMs, signal),
    })

    if (!res.ok) {
      const text = await res.text().catch(() => '')
      throw new ValhallaError(`Valhalla isochrone error: ${res.status} ${res.statusText} — ${truncateBody(text)}`, res.status, text)
    }

    const data = await safeJson<{
      features: Array<{ geometry: GeoJSONPolygon }>
    }>(res, 'Valhalla isochrone')

    if (!data.features?.length) {
      throw new Error('Valhalla returned no isochrone features')
    }

    return {
      origin,
      mode,
      timeMinutes,
      polygon: data.features[0].geometry,
    }
  }

  async computeRouteMatrix(
    origins: LatLon[],
    destinations: LatLon[],
    mode: TransportMode,
    signal?: AbortSignal,
  ): Promise<RouteMatrix> {
    const body = {
      sources: origins.map((c) => ({ lat: c.lat, lon: c.lon })),
      targets: destinations.map((c) => ({ lat: c.lat, lon: c.lon })),
      costing: COSTING[mode],
    }

    const res = await (this.transport ?? fetch)(`${this.baseUrl}/sources_to_targets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...this.extraHeaders },
      body: JSON.stringify(body),
      signal: requestSignal(this.timeoutMs, signal),
    })

    if (!res.ok) {
      const text = await res.text().catch(() => '')
      throw new ValhallaError(`Valhalla matrix error: ${res.status} ${res.statusText} — ${truncateBody(text)}`, res.status, text)
    }

    const data = await safeJson<{
      sources_to_targets: Array<Array<{ time: number; distance: number }>>
    }>(res, 'Valhalla matrix')

    const entries: MatrixEntry[] = []
    for (let oi = 0; oi < origins.length; oi++) {
      for (let di = 0; di < destinations.length; di++) {
        const cell = data.sources_to_targets?.[oi]?.[di]
        entries.push({
          originIndex: oi,
          destinationIndex: di,
          durationMinutes: normaliseMetric(cell?.time, 60),
          // Valhalla returns distance in km (unlike ORS which returns metres)
          distanceKm: normaliseMetric(cell?.distance, 1),
        })
      }
    }

    return { origins, destinations, entries }
  }

  async computeRoute(
    origin: LatLon,
    destination: LatLon,
    mode: TransportMode,
    signal?: AbortSignal,
  ): Promise<RouteGeometry> {
    const [route] = await this.requestRoutes(origin, destination, mode, false, signal)
    return route
  }

  /**
   * Request the preferred path and up to two alternatives in one call.
   * Results retain Valhalla's order. The router may return just one path.
   */
  async computeRoutes(
    origin: LatLon,
    destination: LatLon,
    mode: TransportMode,
    signal?: AbortSignal,
  ): Promise<RouteGeometry[]> {
    return this.requestRoutes(origin, destination, mode, true, signal)
  }

  private async requestRoutes(
    origin: LatLon,
    destination: LatLon,
    mode: TransportMode,
    alternatives: boolean,
    signal?: AbortSignal,
  ): Promise<RouteGeometry[]> {
    const body = {
      ...(alternatives ? { alternates: 2 } : {}),
      locations: [
        { lat: origin.lat, lon: origin.lon },
        { lat: destination.lat, lon: destination.lon },
      ],
      costing: COSTING[mode],
      directions_type: 'instructions',
      language: 'en-US',
      directions_options: { units: 'km' },
    }

    const res = await (this.transport ?? fetch)(`${this.baseUrl}/route`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...this.extraHeaders },
      body: JSON.stringify(body),
      signal: requestSignal(this.timeoutMs, signal),
    })

    if (!res.ok) {
      const text = await res.text().catch(() => '')
      throw new ValhallaError(`Valhalla route error: ${res.status} ${res.statusText} — ${truncateBody(text)}`, res.status, text)
    }

    const data = await safeJson<{ trip: Trip; alternates?: Array<{ trip: Trip }> }>(res, 'Valhalla route')
    const primary = decodeTrip(data.trip, origin, destination, mode)
    const routes = [primary]
    if (alternatives && Array.isArray(data.alternates)) {
      const seen = new Set([data.trip.legs[0].shape])
      for (const option of data.alternates.slice(0, 2)) {
        const shape = option?.trip?.legs?.[0]?.shape
        if (!shape || seen.has(shape)) continue
        try {
          routes.push(decodeTrip(option.trip, origin, destination, mode))
          seen.add(shape)
        } catch {
          // A damaged optional path must not invalidate the main route.
        }
      }
    }
    return routes
  }
}

type Trip = {
  summary: { time: number; length: number }
  legs: Array<{
    shape: string
    maneuvers: Array<{
      instruction: string
      length: number
      time: number
      type?: number
      street_names?: string[]
      begin_street_names?: string[]
      verbal_pre_transition_instruction?: string
      toll?: boolean
      highway?: boolean
      ferry?: boolean
      rough?: boolean
      gate?: boolean
      bearing_before?: number
      bearing_after?: number
      begin_shape_index?: number
      end_shape_index?: number
    }>
  }>
}

function decodeTrip(trip: Trip, origin: LatLon, destination: LatLon, mode: TransportMode): RouteGeometry {
  const { time, length } = trip.summary
  if (!Number.isFinite(time) || time < 0 || !Number.isFinite(length) || length < 0 || trip.legs.length !== 1) {
    throw new Error('Invalid Valhalla trip')
  }
  const tripLeg = trip.legs[0]
  const coordinates = decodePolyline6(tripLeg.shape)

  const legs: RouteLeg[] = tripLeg.maneuvers.map((m) => ({
    instruction: m.instruction,
    distanceKm: m.length,
    durationMinutes: m.time / 60,
    type: m.type,
    streetNames: m.street_names?.length ? m.street_names : undefined,
    beginStreetNames: m.begin_street_names?.length ? m.begin_street_names : undefined,
    verbalInstruction: m.verbal_pre_transition_instruction || undefined,
    toll: m.toll || undefined,
    highway: m.highway || undefined,
    ferry: m.ferry || undefined,
    rough: m.rough || undefined,
    gate: m.gate || undefined,
    bearingBefore: m.bearing_before,
    bearingAfter: m.bearing_after,
    beginShapeIndex: m.begin_shape_index,
    endShapeIndex: m.end_shape_index,
  }))

  return {
    origin,
    destination,
    mode,
    durationMinutes: time / 60,
    distanceKm: length,
    geometry: {
      type: 'LineString',
      coordinates,
    },
    legs,
  }
}
