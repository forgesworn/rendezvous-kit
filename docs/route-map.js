import { tileAt } from './map/index.js'
import { routeTiles } from './map/corridor.js'
import { home } from './places.js'
import { streetDetail } from './overview.js'

const maximum = 80
const tileBytes = 2 * 1024 * 1024
const mapBytes = 24 * 1024 * 1024

// Preserve the uniform corridor used by earlier offline saves.
function corridor(paths, limit) {
  for (const [zoom, margin] of [
    [15, 1],
    [14, 1],
    [14, 0],
    [13, 0],
    [12, 0],
  ]) {
    const keys = new Set()
    const fits = paths.every((path) => {
      const tiles = routeTiles(path, zoom, margin, limit)
      if (!tiles) return false
      for (const [x, y] of tiles) keys.add([zoom, x, y].join('/'))
      return keys.size <= limit
    })
    if (fits) return { zoom, keys: [...keys] }
  }
  return null
}

// Select endpoint squares first. Spend the remaining budget across the
// whole route, so a busy first leg cannot crowd out every later junction.
function junctions(parts, count) {
  const stages = parts.flatMap((part) =>
    [part.firstWalk, part, part.walk].filter((stage) => stage?.steps?.length),
  )
  const keys = new Set()
  const key = (point) => '15/' + tileAt(...point, 15).join('/')
  for (const stage of stages) {
    keys.add(key(stage.path[0]))
    keys.add(key(stage.path.at(-1)))
  }
  for (const list of ['steps', 'laneGuidance']) {
    const candidates = new Set()
    for (const stage of stages) {
      for (const { index } of stage[list] ?? []) {
        const k = key(stage.path[index])
        if (!keys.has(k)) candidates.add(k)
      }
    }
    const choices = [...candidates]
    const n = Math.min(choices.length, count - keys.size)
    for (let i = 0; i < n; i++) keys.add(choices[Math.floor(((i + 0.5) * choices.length) / n)])
    if (keys.size >= count) break
  }
  return [...keys].slice(0, count)
}

function mapPaths(parts) {
  if (!Array.isArray(parts) || !parts.length || parts.length > 5) return null
  const paths = parts.map((part) => (part.firstWalk?.path ?? []).concat(part.path, part.walk?.path ?? []))
  // The bounds of the ForgeSworn islands archive. Never try another source.
  if (paths.some((path) => path.some(([lat, lon]) => lat < 49.5 || lat > 61.1 || lon < -10.8 || lon > 2.1)))
    return null
  return paths
}

const fullMaximum = 2048
// Map Kit walks the line through *all* crossed cells, even between distant
// shape points. One neighbouring cell at zoom 17 gives a quarter-tile buffer
// at zoom 15. Fold down only after the walk, keeping the budget per trip.
function strip(paths, buffered) {
  const keys = new Set()
  for (const path of paths) {
    const tiles = buffered ? routeTiles(path, 17, 1, fullMaximum * 16) : routeTiles(path, 15, 0, fullMaximum)
    if (!tiles) return null
    for (const [x, y] of tiles) {
      keys.add('15/' + (buffered ? x >> 2 : x) + '/' + (buffered ? y >> 2 : y))
      if (keys.size > fullMaximum) return null
    }
  }
  return { zoom: 15, full: true, keys: [...keys] }
}

/** A continuous street map for the chosen journey. No requests or GPS input. */
export function fullMap(journey) {
  const paths = mapPaths(journey.version === 2 ? journey.parts : [journey])
  return paths && (strip(paths, true) ?? strip(paths, false))
}

/** Count just the missing tiles for each download, compact first.
 * Never offer a coarser map when every street tile is already present. */
export function mapChoices(journey, existing) {
  const compact = tilePlan(journey)
  const full = compact?.zoom === 15 ? null : fullMap(journey)
  const choices = []
  for (const plan of [compact, full]) {
    if (!plan) continue
    const count = plan.keys.reduce((n, key) => n + Number(!existing?.has(key)), 0)
    if (!count && plan.full) return []
    if (count) choices.push({ plan, count })
  }
  return choices
}

/** Plan the compact download or reconstruct an earlier offline save. */
export function tilePlan(journey, legacy = false) {
  const parts = journey.version === 2 ? journey.parts : [journey]
  const paths = mapPaths(parts)
  if (!paths) return null
  const full = corridor(paths, maximum)
  if (legacy || full?.zoom === 15) return full
  // Up to five legs with three stages each have at most 30 endpoints.
  // Keep a continuous corridor where possible, even on long drives.
  const marks = junctions(parts, maximum)
  if (!marks.length) return full
  const base =
    full && full.keys.length + marks.length > maximum
      ? (corridor(paths, maximum - Math.min(marks.length, 30)) ?? full)
      : full
  const room = maximum - (base?.keys.length ?? 0)
  const detail = marks.length <= room ? marks : junctions(parts, room)
  return { zoom: base?.zoom ?? null, keys: [...(base?.keys ?? []), ...detail] }
}

/** Describe the fixed coverage before requesting consent. */
export function mapCoverage(plan) {
  if (plan.zoom === 15) return 'Street detail. '
  if (plan.zoom === null) return 'Selected junctions and route ends. Overview between them. '
  return plan.keys.some((key) => key.startsWith('15/'))
    ? 'Selected junctions, with less detail between them. '
    : 'This longer route has less detail. '
}

// Read across arbitrary stream boundaries with a decoded byte cap. The browser
// handles HTTP compression. Do not trust the compressed Content-Length.
async function readBytes(res, limit) {
  if (res.status !== 200 || !res.body) throw Error('Missing tile')
  const reader = res.body.getReader()
  const parts = []
  let length = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    length += value.length
    if (length > limit) throw Error('Map too large')
    parts.push(value)
  }
  if (!length) throw Error('Empty tile')
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const part of parts) {
    bytes.set(part, offset)
    offset += part.length
  }
  return bytes
}

/** Stream a fixed, bounded download. Never pass location, invite or page state. */
export async function downloadMap(plan, signal, progress, existing) {
  signal.throwIfAborted()
  if (plan.keys.length > (plan.full ? fullMaximum : maximum)) throw Error('Map too large')
  const { Pbf, VectorTile } = await import('./map/vector.js')
  const jobs = new AbortController()
  const stop = AbortSignal.any([signal, jobs.signal, AbortSignal.timeout(90000)])
  const options = {
    signal: stop,
    referrerPolicy: 'no-referrer',
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
  }
  const tiles = new Map()
  let next = 0,
    total = 0
  const missing = plan.keys.filter((key) => {
    const bytes = existing?.get(key)
    if (!bytes) return true
    total += bytes.length
    tiles.set(key, bytes)
    return false
  })
  if (total > mapBytes) throw Error('Map too large')
  const reused = tiles.size
  function add(key, bytes) {
    stop.throwIfAborted()
    total += bytes.length
    if (!bytes.length || bytes.length > tileBytes || total > mapBytes) throw Error('Map too large')
    const { layers } = new VectorTile(new Pbf(bytes))
    if (!Object.keys(layers).length) throw Error('Invalid tile')
    tiles.set(key, bytes)
  }
  async function worker() {
    while (next < missing.length) {
      stop.throwIfAborted()
      const key = missing[next++]
      const res = await fetch(home + 'tiles/islands/' + key + '.mvt', options)
      add(key, await readBytes(res, tileBytes))
      progress(tiles.size - reused)
    }
  }
  async function batches() {
    // Only one batch in flight. Verify the address and length of every tile
    // before allowing it into a map. Never retry via another service.
    for (let i = 0; i < missing.length; i += 128) {
      stop.throwIfAborted()
      const keys = missing.slice(i, i + 128)
      const addresses = keys.map((key) => key.split('/').slice(1).map(Number))
      const res = await fetch(home + 'api/tiles', {
        ...options,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tiles: addresses }),
      })
      const bytes = await readBytes(res, mapBytes - total + 8 * keys.length)
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
      let offset = 0
      for (const key of keys) {
        if (
          offset + 8 > bytes.length ||
          '15/' + view.getUint16(offset) + '/' + view.getUint16(offset + 2) !== key
        )
          throw Error('Unexpected square')
        const length = view.getUint32(offset + 4)
        offset += 8
        if (!length || offset + length > bytes.length) throw Error('Bad length')
        add(key, bytes.subarray(offset, offset + length))
        offset += length
      }
      if (offset !== bytes.length) throw Error('Unexpected map data')
      progress(tiles.size - reused)
    }
  }
  try {
    if (plan.full) await batches()
    else await Promise.all([worker(), worker(), worker()])
    stop.throwIfAborted()
    return tiles
  } finally {
    jobs.abort()
  }
}

/** Keep raw bytes for saving. Only build paths and labels for visible squares. */
export async function mapLayer(tiles) {
  const { Pbf, VectorTile } = await import('./map/vector.js')
  const zooms = new Set(Array.from(tiles.keys(), (key) => Number(key.split('/')[0])))
  const decoded = new Map()
  return {
    zooms,
    get(key) {
      if (!tiles.has(key)) return
      let tile = decoded.get(key)
      if (tile === undefined) {
        try {
          const { layers } = new VectorTile(new Pbf(tiles.get(key)))
          tile = streetDetail(layers, Number(key.split('/')[0]))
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
  if (!Array.isArray(index) || !index.length || index.length > fullMaximum) throw Error('Invalid map')
  const expected = new Set(index.map(([key]) => key))
  const matches = (plan) =>
    plan && plan.keys.length === expected.size && plan.keys.every((key) => expected.has(key))
  // Recompute the exact footprint, including older mixed and uniform saves.
  if (
    expected.size !== index.length ||
    !(
      (index.length <= maximum && (matches(tilePlan(journey)) || matches(tilePlan(journey, true)))) ||
      matches(fullMap(journey))
    )
  )
    throw Error('Invalid map')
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
