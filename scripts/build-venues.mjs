// Generate the same location-independent venue index for every browser.
// Usage: node scripts/build-venues.mjs islands.pmtiles docs/map/venues.json.gz [--sources]
import { closeSync, openSync, readSync, writeFileSync } from 'node:fs'
import { gunzipSync, gzipSync } from 'node:zlib'
import { Compression, ResolvedValueCache, TileType, tileIdToZxy, zxyToTileId } from 'pmtiles'
import { VectorTile } from '@mapbox/vector-tile'
import { PbfReader } from 'pbf'
const [, , input, output, flag] = process.argv
if (flag && flag !== '--sources') throw Error('Expected --sources')
// Protomaps encodes the OpenStreetMap object type above the low 44 bits.
// Only keep the source in the private intermediate file used for joining.
function sourceId(id) {
  if (!Number.isSafeInteger(id) || id <= 0) return null
  const unit = 2 ** 44
  const kind = [null, 'n', 'w', 'r'][Math.floor(id / unit)]
  return kind && id % unit ? kind + (id % unit) : null
}
if (!input || !output || input === output) throw Error('Supply input archive and output index paths')
const kinds = new Set([
  'cafe',
  'restaurant',
  'pub',
  'bar',
  'park',
  'garden',
  'playground',
  'museum',
  'library',
  'theatre',
  'attraction',
  'cinema',
  'station',
  'bus_station',
  'railway_station',
  'train_station',
  'hotel',
  'picnic_site',
  'community_centre',
  'sports_centre',
  'fast_food',
  'ice_cream',
  'food_court',
  'bakery',
  'viewpoint',
])
const file = openSync(input, 'r')
function bytes(offset, length) {
  const data = Buffer.allocUnsafeSlow(length)
  if (readSync(file, data, 0, length, offset) !== length) throw Error('Short archive read')
  return data
}
const source = {
  getKey: () => input,
  async getBytes(offset, length) {
    return { data: bytes(offset, length).buffer }
  },
}
const cache = new ResolvedValueCache(4)
const header = await cache.getHeader(source)
if (
  header.tileType !== TileType.Mvt ||
  ![Compression.None, Compression.Gzip].includes(header.tileCompression)
)
  throw Error('Expected a plain or gzipped vector archive')
const z = header.maxZoom
const start = zxyToTileId(z, 0, 0)
const rows = new Map()
function scan(entry) {
  const raw = bytes(header.tileDataOffset + entry.offset, entry.length)
  const data = header.tileCompression === Compression.Gzip ? gunzipSync(raw) : raw
  if (!data.includes('pois')) return
  const layer = new VectorTile(new PbfReader(data)).layers.pois
  if (!layer) return
  for (let i = 0; i < layer.length; i++) {
    const f = layer.feature(i)
    const p = f.properties
    const name = p.name || p['name:en']
    const kind = kinds.has(p.kind) ? p.kind : p.kind_detail
    if (f.type !== 1 || !kinds.has(kind) || typeof name !== 'string' || !name.trim()) continue
    const [[point]] = f.loadGeometry()
    if (point.x < 0 || point.y < 0 || point.x >= f.extent || point.y >= f.extent) continue
    for (let id = Math.max(start, entry.tileId); id < entry.tileId + entry.runLength; id++) {
      const [, x, y] = tileIdToZxy(id)
      const [lon, lat] = f.toGeoJSON(x, y, z).geometry.coordinates
      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lon) ||
        lat < header.minLat ||
        lat > header.maxLat ||
        lon < header.minLon ||
        lon > header.maxLon
      )
        continue
      const row = [name.trim().slice(0, 100), kind, Math.round(lat * 1e5), Math.round(lon * 1e5)]
      const key = JSON.stringify(row)
      if (flag === '--sources') {
        const id = sourceId(f.id)
        // Two different objects at the same pin have ambiguous entrances.
        row.push(rows.has(key) && rows.get(key)[4] !== id ? null : id)
      }
      rows.set(key, row)
    }
  }
}
async function walk(offset, length, depth = 0) {
  if (depth > 3) throw Error('Invalid directory depth')
  const entries = await cache.getDirectory(source, offset, length, header)
  for (const [i, entry] of entries.entries()) {
    if (entry.runLength === 0) {
      if (entries[i + 1]?.tileId <= start) continue
      await walk(header.leafDirectoryOffset + entry.offset, entry.length, depth + 1)
    } else if (entry.tileId + entry.runLength > start) scan(entry)
  }
}
try {
  await walk(header.rootDirectoryOffset, header.rootDirectoryLength)
} finally {
  closeSync(file)
}
const records = [...rows.values()].sort((a, b) => a[2] - b[2] || a[3] - b[3])
const compressed = gzipSync(JSON.stringify(records), { level: 9 })
if (!records.length) throw Error('No named venues')
writeFileSync(output, compressed)
console.log(records.length, 'places,', compressed.length, 'bytes')
