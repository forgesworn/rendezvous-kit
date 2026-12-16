// Synthetic street tiles for the checks: vector tiles in the layout of a
// Protomaps v4 basemap (layers earth, water, landuse, buildings, roads, places),
// drawn by hand around the Cardiff Bay fixture journeys. Nothing here comes
// from a map provider. The harness mocks serve these on both tile endpoints,
// so every host is checked against the real wire format and a map that draws
// roads, never against a live service.
//
//   node navigation/scripts/tile-fixtures.mjs --check    decode a tile and print its layers and road names
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { bayDrives } from './fixtures.mjs'

export const zooms = [10, 12, 14, 15]
const extent = 4096
const buffer = 128

/** The area the fixture tiles cover, in degrees. */
export const bounds = { south: 51.43, north: 51.52, west: -3.25, east: -3.1 }
/** What `info.json` says about these tiles. */
export const tilesInfo = {
  date: '2026-12-11',
  maxzoom: 15,
  schema: 'protomaps-v4',
  bounds: [-10.8, 49.5, 2.1, 61.1],
  batch: 128,
}

// ---------- Projection ----------
const world = (lat, lon, z) => {
  const n = 2 ** z
  return [((lon + 180) / 360) * n, ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n]
}
/** The tile holding a point at a zoom. */
export const tileAt = (lat, lon, z) => world(lat, lon, z).map(Math.floor)

// ---------- The fixture world ----------
const { paths } = bayDrives()
const road = (name, kind_detail, points, extra = {}) => ({ name, kind_detail, kind: { motorway: 'highway', trunk: 'highway', primary: 'major_road', secondary: 'major_road', tertiary: 'major_road' }[kind_detail] ?? 'minor_road', points, ...extra })
// The fixture routes' roads, in the order of their manoeuvres, with the names the guidance panel reads out.
const corners = (path, ats) => ats.map((i) => path[i])
const at = (path, from, to) => path.slice(from, to + 1)
const quarter = (path) => [0, Math.floor(path.length * 0.2), Math.floor(path.length * 0.45), Math.floor(path.length * 0.7), Math.floor(path.length * 0.9), path.length - 1]
const [a, b] = paths
const qa = quarter(a)
const qb = quarter(b)
const roads = [
  road('Castle Street', 'primary', at(a, qa[0], qa[1]), { ref: 'A470', shield_text: 'A470', network: 'GB:A' }),
  road('Westgate Street', 'primary', at(a, qa[1], qa[2]), { ref: 'A4119', shield_text: 'A4119', network: 'GB:A' }),
  road('Bute Street', 'primary', at(a, qa[2], qa[3]), { ref: 'A4232', shield_text: 'A4232', network: 'GB:A' }),
  road('Bute Place', 'residential', at(a, qa[3], qa[4])),
  road('Pierhead Street', 'residential', at(a, qa[4], qa[5])),
  road('Queen Street', 'secondary', at(b, qb[1], qb[2]), { ref: 'B4488', shield_text: 'B4488', network: 'GB:B' }),
  road('Lloyd George Avenue', 'residential', at(b, qb[2], qb[3])),
  road('Roald Dahl Plass', 'residential', at(b, qb[3], qb[4])),
  // Cross streets, so a junction has something to turn into.
  road('Wood Street', 'tertiary', [[51.4795, -3.19], [51.4795, -3.17], [51.4795, -3.15]]),
  road('St Mary Street', 'secondary', [[51.4775, -3.19], [51.4775, -3.172], [51.4775, -3.15]], { ref: 'A4161', shield_text: 'A4161', network: 'GB:A' }),
  road('Hunter Street', 'residential', [[51.4736, -3.185], [51.4736, -3.17], [51.4736, -3.155]]),
  road('Adelaide Street', 'residential', [[51.4711, -3.178], [51.4711, -3.168], [51.4711, -3.158]]),
  road('Mount Stuart Square', 'residential', [[51.4682, -3.174], [51.4682, -3.166], [51.4682, -3.157]]),
  road('Harbour Drive', 'residential', [[51.4655, -3.174], [51.4655, -3.168], [51.4655, -3.158]]),
  road('Taffs Mead Road', 'service', [[51.4755, -3.1905], [51.4755, -3.176]]),
  road('Cardiff Barrage Way', 'trunk', [[51.4605, -3.18], [51.4605, -3.15], [51.4575, -3.12]], { ref: 'A4232', shield_text: 'A4232', network: 'GB:A' }),
  road('Taff Trail', 'footway', [[51.481, -3.2], [51.474, -3.192], [51.466, -3.188]], { kind: 'path' }),
]
const rect = (south, west, north, east) => [[south, west], [south, east], [north, east], [north, west], [south, west]]
const polygons = {
  earth: [{ kind: 'earth', ring: rect(bounds.south, bounds.west, bounds.north, bounds.east) }],
  // Cardiff Bay, south and east of the destination.
  water: [{ kind: 'bay', ring: rect(51.452, -3.172, 51.4636, -3.148) }, { kind: 'river', ring: rect(51.4636, -3.1632, 51.4655, -3.1585) }],
  landuse: [
    { kind: 'park', ring: rect(51.4835, -3.205, 51.4895, -3.183) },
    { kind: 'wood', ring: rect(51.4885, -3.2, 51.4925, -3.185) },
    { kind: 'pitch', ring: rect(51.4725, -3.1725, 51.4742, -3.1655) },
    { kind: 'park', ring: rect(51.4646, -3.1638, 51.4652, -3.1618) },
  ],
  buildings: [
    ...[0, 1, 2, 3, 4].map((i) => ({ kind: 'building', ring: rect(51.4792 - i * 0.0011, -3.1855 + i * 0.0012, 51.4795 - i * 0.0011 + 0.0006, -3.1845 + i * 0.0012 + 0.0004) })),
    ...[0, 1, 2].map((i) => ({ kind: 'building', ring: rect(51.4705 - i * 0.0012, -3.1745 + i * 0.001, 51.4709 - i * 0.0012, -3.1735 + i * 0.001) })),
  ],
}
const places = [
  { name: 'Cardiff', kind: 'locality', kind_detail: 'city', population_rank: 11, min_zoom: 6, at: [51.4816, -3.1791] },
  { name: 'Butetown', kind: 'neighbourhood', kind_detail: 'suburb', population_rank: 7, min_zoom: 11, at: [51.4662, -3.1626] },
  { name: 'Grangetown', kind: 'neighbourhood', kind_detail: 'suburb', population_rank: 7, min_zoom: 11, at: [51.4668, -3.1895] },
  { name: 'Cardiff Bay', kind: 'locality', kind_detail: 'hamlet', population_rank: 4, min_zoom: 13, at: [51.4586, -3.165] },
]
export const roadNames = [...new Set(roads.map((r) => r.name))]

// ---------- Vector tile encoding ----------
const varint = (n) => {
  const out = []
  for (n = Math.floor(n); n > 127; n = Math.floor(n / 128)) out.push((n % 128) | 128)
  out.push(n)
  return out
}
const zig = (n) => (n << 1) ^ (n >> 31)
const key = (field, wire) => varint((field << 3) | wire)
const bytes = (field, data) => [...key(field, 2), ...varint(data.length), ...data]
const text = (field, s) => bytes(field, [...Buffer.from(s)])
const packed = (field, nums) => bytes(field, nums.flatMap(varint))

function encodeGeometry(type, parts, z, tx, ty) {
  const out = []
  let [px, py] = [0, 0]
  const local = ([lat, lon]) => {
    const [x, y] = world(lat, lon, z)
    return [Math.round((x - tx) * extent), Math.round((y - ty) * extent)]
  }
  for (const part of parts) {
    const pts = part.map(local)
    if (type === 1) {
      out.push((1 << 3) | 1, zig(pts[0][0] - px), zig(pts[0][1] - py))
      ;[px, py] = pts[0]
      continue
    }
    const ring = type === 3 ? pts.slice(0, -1) : pts
    out.push((1 << 3) | 1, zig(ring[0][0] - px), zig(ring[0][1] - py))
    ;[px, py] = ring[0]
    out.push(((ring.length - 1) << 3) | 2)
    for (const [x, y] of ring.slice(1)) {
      out.push(zig(x - px), zig(y - py))
      ;[px, py] = [x, y]
    }
    if (type === 3) out.push((1 << 3) | 7)
  }
  return out
}

function layer(name, features, z, tx, ty) {
  const keys = []
  const values = []
  const tag = (k, v) => {
    if (!keys.includes(k)) keys.push(k)
    const vi = values.findIndex((x) => x === v)
    if (vi < 0) values.push(v)
    return [keys.indexOf(k), vi < 0 ? values.length - 1 : vi]
  }
  const encoded = features.map(({ type, parts, props }) => {
    const tags = Object.entries(props).filter(([, v]) => v !== undefined).flatMap(([k, v]) => tag(k, v))
    return bytes(2, [...packed(2, tags), ...key(3, 0), ...varint(type), ...packed(4, encodeGeometry(type, parts, z, tx, ty))])
  })
  const value = (v) => bytes(4, typeof v === 'string' ? text(1, v) : [...key(v % 1 ? 3 : 5, v % 1 ? 1 : 0), ...(v % 1 ? [...Buffer.from(new Float64Array([v]).buffer)] : varint(v))])
  return bytes(3, [...text(1, name), ...encoded.flat(), ...keys.flatMap((k) => text(3, k)), ...values.flatMap(value), ...key(5, 0), ...varint(extent), ...key(15, 0), ...varint(2)])
}

const boxOf = (points) => ({ south: Math.min(...points.map((p) => p[0])), north: Math.max(...points.map((p) => p[0])), west: Math.min(...points.map((p) => p[1])), east: Math.max(...points.map((p) => p[1])) })
const meets = (box, tile) => box.north >= tile.south && box.south <= tile.north && box.east >= tile.west && box.west <= tile.east
const tileBox = (z, x, y) => {
  const n = 2 ** z
  const lat = (row) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * row) / n))) * 180) / Math.PI
  const pad = buffer / extent
  return { north: lat(y - pad), south: lat(y + 1 + pad), west: ((x - pad) / n) * 360 - 180, east: ((x + 1 + pad) / n) * 360 - 180 }
}

/** The tile at z/x/y as uncompressed Mapbox vector tile bytes, or null where the fixture has nothing (the service answers 204). */
export function tileBytes(z, x, y) {
  if (!zooms.includes(z)) return null
  const box = tileBox(z, x, y)
  if (!meets(bounds, box)) return null
  const keep = (list, get) => list.filter((f) => meets(boxOf(get(f)), box))
  const layers = []
  const area = (name, list) => {
    const feats = keep(list, (f) => f.ring).map((f) => ({ type: 3, parts: [f.ring], props: { kind: f.kind } }))
    if (feats.length) layers.push(layer(name, feats, z, x, y))
  }
  area('earth', polygons.earth)
  area('water', polygons.water)
  area('landuse', polygons.landuse)
  if (z >= 14) area('buildings', polygons.buildings)
  const minZoom = { motorway: 6, trunk: 6, primary: 8, secondary: 10, tertiary: 11, residential: 13, service: 14, footway: 15 }
  const rows = keep(roads, (r) => r.points).filter((r) => z >= (minZoom[r.kind_detail] ?? 13) - 1)
  if (rows.length)
    layers.push(layer('roads', rows.map((r) => ({ type: 2, parts: [r.points], props: { name: r.name, kind: r.kind, kind_detail: r.kind_detail, ref: r.ref, shield_text: r.shield_text, network: r.network, min_zoom: minZoom[r.kind_detail] ?? 13, sort_rank: 400 } })), z, x, y))
  const named = keep(places, (p) => [p.at]).filter((p) => z >= p.min_zoom - 1)
  if (named.length) layers.push(layer('places', named.map((p) => ({ type: 1, parts: [[p.at]], props: { name: p.name, kind: p.kind, kind_detail: p.kind_detail, population_rank: p.population_rank, min_zoom: p.min_zoom } })), z, x, y))
  return Buffer.from(layers.flat())
}

/** Every [x, y] with data at a zoom. */
export function tilesAt(z) {
  const [x0, y1] = tileAt(bounds.south, bounds.west, z)
  const [x1, y0] = tileAt(bounds.north, bounds.east, z)
  const out = []
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) if (tileBytes(z, x, y)) out.push([x, y])
  return out
}

/** Mean bytes per tile at each zoom, for `features.tiles.mean`. */
export const mean = Object.fromEntries(zooms.map((z) => [z, Math.round(tilesAt(z).reduce((s, [x, y]) => s + tileBytes(z, x, y).length, 0) / Math.max(1, tilesAt(z).length))]))

// ---------- Reading, for the checks ----------
function readMessage(buf, start, end, handler) {
  let i = start
  const next = () => {
    let n = 0
    for (let shift = 0; ; shift += 7) {
      const b = buf[i++]
      n += (b & 127) * 2 ** shift
      if (b < 128) return n
    }
  }
  while (i < end) {
    const tag = next()
    const [field, wire] = [tag >> 3, tag & 7]
    if (wire === 0) handler(field, next())
    else if (wire === 2) {
      const len = next()
      handler(field, buf.subarray(i, i + len))
      i += len
    } else if (wire === 1) (handler(field, buf.subarray(i, i + 8)), (i += 8))
    else throw Error('Unsupported wire type ' + wire)
  }
}

/** Decode a tile into { layer: [{ type, props, geometry }] }. */
export function decodeTile(buf) {
  const out = {}
  readMessage(buf, 0, buf.length, (field, data) => {
    if (field !== 3) return
    let name = ''
    const keys = []
    const values = []
    const feats = []
    readMessage(data, 0, data.length, (f, d) => {
      if (f === 1) name = d.toString()
      if (f === 3) keys.push(d.toString())
      if (f === 4) readMessage(d, 0, d.length, (vf, vd) => values.push(vf === 1 ? vd.toString() : vf === 3 ? vd.readDoubleLE() : vd))
      if (f === 2) {
        const feat = { tags: [], type: 0, geometry: [] }
        readMessage(d, 0, d.length, (ff, fd) => {
          if (ff === 3) feat.type = fd
          if (ff === 2 || ff === 4) {
            const list = []
            let j = 0
            while (j < fd.length) {
              let n = 0
              for (let shift = 0; ; shift += 7) {
                const bb = fd[j++]
                n += (bb & 127) * 2 ** shift
                if (bb < 128) break
              }
              list.push(n)
            }
            if (ff === 2) feat.tags = list
            else feat.geometry = list
          }
        })
        feats.push(feat)
      }
    })
    out[name] = feats.map((ft) => ({ type: ft.type, props: Object.fromEntries(ft.tags.reduce((acc, t, i, all) => (i % 2 ? acc : [...acc, [keys[t], values[all[i + 1]]]]), [])), geometry: ft.geometry }))
  })
  return out
}

/** The records `POST api/tiles` answers with: x:u16, y:u16, length:u32, bytes for each tile, gzipped whole. A tile with no data is a record of length 0. */
export function batch(zoom, tiles) {
  const parts = []
  for (const [x, y] of tiles) {
    const data = tileBytes(zoom, x, y) ?? Buffer.alloc(0)
    const head = Buffer.alloc(8)
    head.writeUInt16BE(x)
    head.writeUInt16BE(y, 2)
    head.writeUInt32BE(data.length, 4)
    parts.push(head, data)
  }
  return gzipSync(Buffer.concat(parts), { level: 1 })
}

/**
 * Answer a tile request the way the service does, for a harness mock: the path
 * is what follows `/rendezvous/`. Returns null for any other path, else
 * { status, type, body }.
 */
export function answerTile(path, method, body) {
  const get = path.match(/^tiles\/islands\/(\d+)\/(\d+)\/(\d+)\.mvt$/)
  if (get && method === 'GET') {
    const data = tileBytes(Number(get[1]), Number(get[2]), Number(get[3]))
    return data ? { status: 200, type: 'application/vnd.mapbox-vector-tile', body: data } : { status: 204, type: 'application/vnd.mapbox-vector-tile', body: Buffer.alloc(0) }
  }
  if (path === 'api/tiles' && method === 'POST') {
    const sent = JSON.parse(body || '{}')
    const zoom = sent.zoom ?? 15
    if (!Number.isInteger(zoom) || zoom < 10 || zoom > 15 || !Array.isArray(sent.tiles) || !sent.tiles.length || sent.tiles.length > tilesInfo.batch) return { status: 400, type: 'application/json', body: Buffer.from('{}') }
    return { status: 200, type: 'application/octet-stream', body: batch(zoom, sent.tiles) }
  }
  return null
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]) && process.argv.includes('--check')) {
  const [x, y] = tileAt(51.4643, -3.1631, 15)
  const tile = decodeTile(tileBytes(15, x, y))
  const layers = Object.keys(tile)
  for (const name of ['earth', 'water', 'landuse', 'roads', 'places']) assert.ok(layers.includes(name), 'the tile at the destination holds layer ' + name)
  const found = new Map()
  for (const z of zooms) for (const [tx, ty] of tilesAt(z)) for (const f of decodeTile(tileBytes(z, tx, ty)).roads ?? []) found.set(f.props.name, f.props.kind_detail)
  for (const name of ['Bute Place', 'Lloyd George Avenue']) assert.ok(found.has(name), name + ' is named in the roads')
  assert.ok([...found.values()].includes('primary') && [...found.values()].includes('residential'), 'primary and residential roads')
  for (const z of zooms) assert.ok(tilesAt(z).length > 0, 'tiles at zoom ' + z)
  console.log('Tile fixture: layers at ' + layers.length + ' (' + layers.join(', ') + ') in tile 15/' + x + '/' + y)
  console.log('Roads: ' + [...found].map(([n, k]) => n + ' (' + k + ')').join(', '))
  console.log('Tiles per zoom: ' + zooms.map((z) => z + ': ' + tilesAt(z).length).join(', ') + '; mean bytes ' + JSON.stringify(mean))
}
