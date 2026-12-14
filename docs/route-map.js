import { routeTiles } from './map/corridor.js'
import { home } from './places.js'
import { streetDetail } from './overview.js'

const maximum = 80
const tileBytes = 2 * 1024 * 1024
const mapBytes = 24 * 1024 * 1024

/** Plan fixed XYZ requests from the approved journey, including its optional walks. */
export function tilePlan(journey) {
  const parts = journey.version === 2 ? journey.parts : [journey]
  if (!Array.isArray(parts) || !parts.length || parts.length > 5) return null
  const paths = parts.map((part) => (part.firstWalk?.path ?? []).concat(part.path, part.walk?.path ?? []))
  // The bounds of the ForgeSworn islands archive. Never try another source.
  if (paths.some((path) => path.some(([lat, lon]) => lat < 49.5 || lat > 61.1 || lon < -10.8 || lon > 2.1)))
    return null
  for (const [zoom, margin] of [
    [15, 1],
    [14, 1],
    [14, 0],
    [13, 0],
    [12, 0],
  ]) {
    const keys = new Set()
    const fits = paths.every((path) => {
      const tiles = routeTiles(path, zoom, margin, maximum)
      if (!tiles) return false
      for (const [x, y] of tiles) keys.add([zoom, x, y].join('/'))
      return keys.size <= maximum
    })
    if (fits) return { zoom, keys: [...keys] }
  }
  return null
}

/** Stream a fixed, bounded download. Never pass location, invite or page state. */
export async function downloadMap(plan, signal, progress) {
  signal.throwIfAborted()
  const { Pbf, VectorTile } = await import('./map/vector.js')
  const jobs = new AbortController()
  const stop = AbortSignal.any([signal, jobs.signal, AbortSignal.timeout(90000)])
  const tiles = new Map()
  let next = 0,
    total = 0
  async function worker() {
    while (next < plan.keys.length) {
      stop.throwIfAborted()
      const key = plan.keys[next++]
      const res = await fetch(home + 'tiles/islands/' + key + '.mvt', {
        signal: stop,
        referrerPolicy: 'no-referrer',
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
      })
      if (!res.ok || !res.body) throw Error('Missing tile')
      const reader = res.body.getReader()
      const parts = []
      let length = 0
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        length += value.length
        total += value.length
        if (length > tileBytes || total > mapBytes) throw Error('Map too large')
        parts.push(value)
      }
      if (!length) throw Error('Empty tile')
      const bytes = new Uint8Array(length)
      let offset = 0
      for (const part of parts) {
        bytes.set(part, offset)
        offset += part.length
      }
      stop.throwIfAborted()
      // Reject empty layer indexes and non-vector responses before saving.
      const { layers } = new VectorTile(new Pbf(bytes))
      if (!Object.keys(layers).length) throw Error('Invalid tile')
      tiles.set(key, bytes)
      progress(tiles.size)
    }
  }
  try {
    await Promise.all([worker(), worker(), worker()])
    return tiles
  } finally {
    jobs.abort()
  }
}

/** Keep raw bytes for saving. Only build paths and labels for visible squares. */
export async function mapLayer(tiles) {
  const { Pbf, VectorTile } = await import('./map/vector.js')
  const zoom = Number(tiles.keys().next().value.split('/')[0])
  const decoded = new Map()
  return {
    zoom,
    get(key) {
      if (!tiles.has(key)) return
      let tile = decoded.get(key)
      if (tile === undefined) {
        try {
          const { layers } = new VectorTile(new Pbf(tiles.get(key)))
          tile = streetDetail(layers, zoom)
        } catch {
          // An unreadable square must not suppress the overview or directions.
          tile = null
        }
        if (decoded.size >= 48) decoded.delete(decoded.keys().next().value)
      } else decoded.delete(key)
      decoded.set(key, tile)
      return tile
    },
  }
}

// One cache entry keeps replacement and deletion atomic. The original JSON
// format remains readable and is still used for journeys without a route map.
const type = 'application/x-rendezvous-journey-v1'
/** Prefix a binary tile body with a length-delimited JSON index. */
export function packJourney(journey, tiles) {
  if (!tiles) return Response.json(journey)
  const index = Array.from(tiles, ([key, data]) => [key, data.length])
  const header = new TextEncoder().encode(JSON.stringify({ journey, index }))
  const size = new Uint8Array(4)
  new DataView(size.buffer).setUint32(0, header.length)
  return new Response(new Blob([size, header, ...tiles.values()]), { headers: { 'Content-Type': type } })
}
/** Restore only the squares for the stored route. No network repair on errors. */
export async function unpackJourney(res) {
  if (res.headers.get('Content-Type') !== type) return { journey: await res.json() }
  const blob = await res.blob()
  const size = new DataView(await blob.slice(0, 4).arrayBuffer()).getUint32(0)
  if (!size || size + 4 >= blob.size || blob.size - 4 - size > mapBytes) throw Error('Invalid map size')
  const { journey, index } = JSON.parse(await blob.slice(4, 4 + size).text())
  const expected = new Set(tilePlan(journey)?.keys)
  if (!expected.size || !Array.isArray(index) || index.length !== expected.size) throw Error('Invalid map')
  const data = await blob.slice(4 + size).arrayBuffer()
  const tiles = new Map()
  let offset = 0
  for (const [key, length] of index) {
    if (!expected.delete(key) || !Number.isInteger(length) || length < 1 || length > tileBytes)
      throw Error('Invalid square')
    tiles.set(key, new Uint8Array(data, offset, length))
    offset += length
  }
  if (offset !== data.byteLength) throw Error('Unexpected map data')
  return { journey, tiles }
}
