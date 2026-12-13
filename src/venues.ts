import { containsPoint } from './geo.js'
import type { GeoJSONPolygon, Venue, VenueType } from './types.js'
import { requestSignal, safeJson, validateHttpUrl } from './validate.js'

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
]

/** Pattern for safe Overpass tag values (alphanumeric + underscore). */
const SAFE_TAG_VALUE = /^[a-zA-Z][a-zA-Z0-9_]*$/

/** Map VenueType to Overpass tag queries. */
const VENUE_TAG_MAP: Record<string, string> = {
  park: 'leisure=park',
  cafe: 'amenity=cafe',
  restaurant: 'amenity=restaurant',
  service_station: 'amenity=fuel',
  library: 'amenity=library',
  pub: 'amenity=pub',
  playground: 'leisure=playground',
  community_centre: 'amenity=community_centre',
  bar: 'amenity=bar',
  fast_food: 'amenity=fast_food',
  garden: 'leisure=garden',
  theatre: 'amenity=theatre',
  arts_centre: 'amenity=arts_centre',
  fitness_centre: 'leisure=fitness_centre',
  sports_centre: 'leisure=sports_centre',
  escape_game: 'leisure=escape_game',
  swimming_pool: 'leisure=swimming_pool',
}

function polygonBBox(polygon: GeoJSONPolygon): { south: number; west: number; north: number; east: number } {
  const coords = polygon.coordinates[0]
  let south = Infinity, west = Infinity, north = -Infinity, east = -Infinity
  for (const [lon, lat] of coords) {
    if (lat < south) south = lat
    if (lat > north) north = lat
    if (lon < west) west = lon
    if (lon > east) east = lon
  }
  return { south, west, north, east }
}

/**
 * Search for venues within a polygon using the Overpass API.
 * Uses the bounding box of the polygon for the query.
 */
export async function searchVenues(
  polygon: GeoJSONPolygon,
  venueTypes: VenueType[],
  overpassUrl?: string,
  resultLimit = 200,
  signal?: AbortSignal,
): Promise<Venue[]> {
  if (overpassUrl !== undefined) {
    validateHttpUrl(overpassUrl, 'searchVenues overpassUrl')
  }
  signal?.throwIfAborted()
  if (venueTypes.length === 0) return []
  if (!Number.isFinite(resultLimit)) throw new RangeError('Invalid result limit')
  const clampedLimit = Math.max(1, Math.min(1000, Math.round(resultLimit)))
  if (venueTypes.length > 20) {
    throw new RangeError(`Too many venue types: ${venueTypes.length} (max 20)`)
  }

  const bbox = polygonBBox(polygon)
  const bboxStr = `${bbox.south},${bbox.west},${bbox.north},${bbox.east}`

  const tagQueries = venueTypes
    .map(vt => {
      if (Object.hasOwn(VENUE_TAG_MAP,vt)) return VENUE_TAG_MAP[vt]
      if (!SAFE_TAG_VALUE.test(vt)) {
        throw new TypeError(`Invalid venue type: "${vt}" — must be a known type or match ${SAFE_TAG_VALUE}`)
      }
      return `amenity=${vt}`
    })
    .flatMap(tag => {
      const [key, value] = tag.split('=')
      return [
        `node["${key}"="${value}"]["name"](${bboxStr});`,
        `way["${key}"="${value}"]["name"](${bboxStr});`,
        `relation["${key}"="${value}"]["name"](${bboxStr});`,
      ]
    })
    .join('\n')

  const query = `[out:json][timeout:25];(\n${tagQueries}\n);out center ${clampedLimit};`
  const body = `data=${encodeURIComponent(query)}`

  const endpoints = overpassUrl ? [overpassUrl] : OVERPASS_ENDPOINTS
  let lastError: Error | undefined

  for (const url of endpoints) {
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        signal: requestSignal(30_000, signal),
      })

      if (response.ok) {
        const data = await safeJson<{
          elements: Array<{
            type: string
            id: number
            lat?: number
            lon?: number
            center?: { lat: number; lon: number }
            tags: Record<string, string>
          }>
        }>(response, 'Overpass API')

        return data.elements
          .filter(el => el.tags?.name)
          .map(el => {
            // Nodes have lat/lon directly; ways/relations have center from `out center;`
            const lat = el.lat ?? el.center?.lat
            const lon = el.lon ?? el.center?.lon
            if (lat === undefined || lon === undefined) return null
            return {
              name: el.tags.name,
              lat,
              lon,
              venueType: inferVenueType(el.tags, venueTypes),
              osmId: `${el.type}/${el.id}`,
            }
          })
          .filter((v): v is NonNullable<typeof v> => v !== null && Number.isFinite(v.lat) && Number.isFinite(v.lon) && containsPoint(polygon, v))
      }

      // 429 or 5xx — try next endpoint
      lastError = new Error(`Overpass API error ${response.status}`)
    } catch (err) {
      signal?.throwIfAborted()
      lastError = err instanceof Error ? err : new Error(String(err))
    }
  }

  throw lastError ?? new Error('All Overpass endpoints failed')
}

function inferVenueType(tags: Record<string, string>, requested: VenueType[]): VenueType {
  for (const vt of requested) {
    const mapping = Object.hasOwn(VENUE_TAG_MAP, vt) ? VENUE_TAG_MAP[vt] : 'amenity=' + vt
    if (mapping) {
      const [key, value] = mapping.split('=')
      if (tags[key] === value) return vt
    }
  }
  return requested[0] ?? 'unknown'
}
