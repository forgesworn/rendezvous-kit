// Rebuild a fixed, view-independent file from a regional Protomaps archive, read from your own service.
import { writeFile, readFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { VectorTile } from '@mapbox/vector-tile'
import { PbfReader } from 'pbf'
import { tileAt } from '../map-kit/index.js'
import { tileNames } from '../docs/cartography.js'
import { pathsFromTile } from '../docs/overview.js'
const keys = new Set()
const add = (z, x, y) => keys.add([z, x, y].join('/'))
const [left, top] = tileAt(61.1, -10.8, 8)
const [right, bottom] = tileAt(49.5, 2.1, 8)
for (let x = left; x <= right; x++) for (let y = top; y <= bottom; y++) add(8, x, y)
for (const [lat, lon] of [
  [51.515, -0.13],
  [53.48, -2.24],
  [51.45, -2.59],
  [55.95, -3.19],
  [52.49, -1.89],
  [53.8, -1.55],
  [55.86, -4.25],
  [53.35, -6.26],
  [51.48, -3.18],
  [54.6, -5.93],
  [53.99, -1.54],
]) {
  // The four tiles nearest the town centre.
  const [x, y] = tileAt(lat, lon, 13).map((i) => Math.floor((i - 1) / 2))
  for (const dx of [0, 1]) for (const dy of [0, 1]) add(12, x + dx, y + dy)
}
const queue = [...keys],
  paths = new Map(),
  names = new Map()
async function build() {
  while (queue.length) {
    const key = queue.shift()
    let bytes
    const cache = process.env.TILE_CACHE && process.env.TILE_CACHE + '/' + key.replaceAll('/', '-') + '.mvt'
    if (cache) bytes = await readFile(cache).catch(() => null)
    if (!bytes) {
      // Your own service: SERVICE_URL such as https://nav.example.org/rendezvous/ and SERVICE_KEY.
      if (!process.env.SERVICE_URL || !process.env.SERVICE_KEY) throw Error('Set SERVICE_URL and SERVICE_KEY, or TILE_CACHE with the tiles')
      const response = await fetch(process.env.SERVICE_URL + 'tiles/islands/' + key + '.mvt', {
        headers: { Authorization: 'Bearer ' + process.env.SERVICE_KEY },
        redirect: 'error',
        signal: AbortSignal.timeout(20000),
      })
      if (!response.ok) throw Error('Tile unavailable ' + key)
      bytes = new Uint8Array(await response.arrayBuffer())
      if (cache) await writeFile(cache, bytes)
    }
    if (!bytes.length) continue
    const { layers } = new VectorTile(new PbfReader(bytes))
    const z = +key.split('/')[0]
    const tile = pathsFromTile(layers, z)
    const labels = tileNames(layers, z)
    if (labels.length) names.set(key, labels)
    if (Object.values(tile).some(Boolean)) paths.set(key, tile)
  }
}
await Promise.all(Array.from({ length: 4 }, build))
// Delta encode tile coordinates as printable pairs by layer.
// The low x bit distinguishes move and line commands. Canvas closes filled rings.
function packPath(d) {
  let x = 0,
    y = 0
  const digits = []
  const number = (n) => {
    n = n < 0 ? -2 * n - 1 : 2 * n
    while (n >= 32) {
      digits.push(String.fromCharCode(63 + 32 + (n % 32)))
      n >>>= 5
    }
    digits.push(String.fromCharCode(63 + n))
  }
  for (const [, op, a, b] of d.matchAll(/([ML])(-?\d+) (-?\d+)/g)) {
    const u = Math.round(+a / 4),
      v = Math.round(+b / 4)
    if (op === 'L' && u === x && v === y) continue
    number((u - x) * 2 + (op === 'M' ? 1 : 0))
    number(v - y)
    x = u
    y = v
  }
  return digits.join('')
}
for (const pathsInTile of paths.values())
  for (const k of Object.keys(pathsInTile)) {
    if (pathsInTile[k]) pathsInTile[k] = packPath(pathsInTile[k])
    else delete pathsInTile[k]
  }
const sorted = [...keys].filter((key) => paths.has(key)).map((key) => [key, paths.get(key)])
// Older clients only look up XYZ keys. Keep their packed geometry intact.
const pack = (entries) => {
  const labels = Object.fromEntries(
    entries.filter(([key]) => names.has(key)).map(([key]) => [key, names.get(key)]),
  )
  return gzipSync(JSON.stringify({ ...Object.fromEntries(entries), labels }), { level: 9 })
}
const file = pack(sorted)
for (const level of ['8', '12']) {
  const part = sorted.filter(([key]) => key.startsWith(level + '/'))
  console.log(level, part.length, pack(part).length, 'bytes')
}
await writeFile('docs/map/overview.json.gz', file)
