// Adapted from ForgeSworn Flock's area, basemap and offlineArea modules.
// Shared map maths and style descriptions. No renderer or network required.
const rad = Math.PI / 180
const check = (lat, lon) => {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180)
    throw RangeError('Invalid coordinates')
}
const wrap = (x) => ((x + 540) % 360) - 180
function zoom(z) {
  if (!Number.isInteger(z) || z < 0 || z > 24) throw RangeError('Invalid tile zoom')
}
/** XYZ Web Mercator tile. Longitude +180 uses the last tile. */
export function tileAt(lat, lon, z) {
  check(lat, lon)
  zoom(z)
  const n = 2 ** z
  const index = (x) => Math.min(n - 1, Math.max(0, Math.floor(x * n)))
  return [index((lon + 180) / 360), index((1 - Math.asinh(Math.tan(lat * rad)) / Math.PI) / 2)]
}
/** Initialise the optional Rust projection for repeated lookups. */
export async function createMapper(bytes) {
  const { instance } = await WebAssembly.instantiate(bytes)
  return {
    tileAt(lat, lon, z) {
      check(lat, lon)
      zoom(z)
      const packed = Number(instance.exports.map_tile(lat, lon, z))
      return [Math.floor(packed / 16777216), packed % 16777216]
    },
  }
}
/** Smallest longitude arc, padded in metres. West > east means a wrapped area. */
export function areaBounds(points, metres = 0) {
  if (!points.length || !Number.isFinite(metres) || metres < 0) throw RangeError('Invalid area')
  let south = 90,
    north = -90
  const xs = points
    .map(({ lat, lon }) => {
      check(lat, lon)
      north = Math.max(north, lat)
      south = Math.min(south, lat)
      return lon
    })
    .sort((a, b) => a - b)
  let gap = -1,
    west,
    east
  for (let i = 0; i < xs.length; i++) {
    const next = xs[(i + 1) % xs.length],
      delta = next + (i === xs.length - 1 ? 360 : 0) - xs[i]
    if (delta > gap) {
      west = next
      east = xs[i]
      gap = delta
    }
  }
  const d = metres / 111195
  south = Math.max(-90, south - d)
  north = Math.min(90, north + d)
  const dx = d / Math.cos(Math.max(Math.abs(south), Math.abs(north)) * rad)
  if (2 * dx >= gap || north === 90 || south === -90) return { west: -180, east: 180, south, north }
  return { west: wrap(west - dx), east: wrap(east + dx), south, north }
}
/** Extractor boxes, each in west/south/east/north order. */
export function clipBox({ west, south, east, north }) {
  check(south, west)
  check(north, east)
  if (north < south) throw RangeError('Invalid bounds')
  return west <= east
    ? [[west, south, east, north]]
    : [
        [west, south, 180, north],
        [-180, south, east, north],
      ]
}
/** Fast local distance filter for nearby labels and pins. */
export function near(a, b, metres) {
  return (
    Math.hypot(a.lat - b.lat, wrap(a.lon - b.lon) * Math.cos(((a.lat + b.lat) * rad) / 2)) * 111195 <= metres
  )
}
/** Interpolate a latitude-first, longitude-unwrapped polyline by distance. */
export function routeAt(path, t) {
  if (!path.length || !Number.isFinite(t)) throw RangeError('Invalid track')
  const lengths = path.map(([y, x], i) =>
    i ? Math.hypot(y - path[i - 1][0], (x - path[i - 1][1]) * Math.cos(y * rad)) : 0,
  )
  let remaining = Math.min(1, Math.max(0, t)) * lengths.reduce((a, b) => a + b, 0)
  for (let i = 1; i < path.length; i++) {
    if (lengths[i] && remaining <= lengths[i])
      return path[i - 1].map((x, j) => x + ((path[i][j] - x) * remaining) / lengths[i])
    remaining -= lengths[i]
  }
  return path.at(-1)
}
/** Snapshot an unwrapped latitude-first track once for O(log n) playback seeks. */
export function prepareRoute(path) {
  if (!path.length) throw RangeError('Empty track')
  const lengths = new Float64Array(path.length)
  const xy = new Float64Array(path.length * 2)
  for (let i = 0; i < path.length; i++) {
    const [y, x] = path[i]
    if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(y) > 90) throw RangeError('Invalid track')
    xy[i * 2] = y
    xy[i * 2 + 1] = x
    if (i)
      lengths[i] = lengths[i - 1] + Math.hypot(y - xy[i * 2 - 2], (x - xy[i * 2 - 1]) * Math.cos(y * rad))
  }
  const last = lengths.length - 1
  if (!Number.isFinite(lengths[last])) throw RangeError('Track too long')
  return (t) => {
    if (!Number.isFinite(t)) throw RangeError('Invalid fraction')
    if (t <= 0 || !lengths[last]) return [xy[0], xy[1]]
    if (t >= 1) return [xy[last * 2], xy[last * 2 + 1]]
    const d = t * lengths[last]
    if (!d) return [xy[0], xy[1]]
    let lo = 1,
      hi = last
    while (lo < hi) {
      const mid = lo + Math.floor((hi - lo) / 2)
      if (lengths[mid] < d) lo = mid + 1
      else hi = mid
    }
    const a = 2 * (lo - 1)
    const f = (d - lengths[lo - 1]) / (lengths[lo] - lengths[lo - 1])
    return [xy[a] + (xy[a + 2] - xy[a]) * f, xy[a + 1] + (xy[a + 3] - xy[a + 1]) * f]
  }
}
const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim()
const names = new WeakMap()
/** Search population-ordered [name,country,lat,lon] tuples without a network. */
export function matchCities(rows, query) {
  const q = fold(query)
  if (!q) return []
  if (!names.has(rows))
    names.set(
      rows,
      rows.map(([name]) => fold(name)),
    )
  const index = names.get(rows),
    exact = [],
    prefix = []
  for (let i = 0; i < rows.length; i++) {
    if (index[i] === q || (index[i].startsWith(q) && prefix.length < 6)) {
      const [name, country, lat, lon] = rows[i]
      const item = { name: name + ', ' + country, lat, lon }
      if (index[i] === q) {
        exact.push(item)
        if (exact.length === 6) break
      } else prefix.push(item)
    }
  }
  return exact.concat(prefix).slice(0, 6)
}
/** MapLibre style for Protomaps local archives or OpenMapTiles web sources. */
export function mapStyle(
  source,
  theme = 'day',
  glyphs = './glyphs/{fontstack}/{range}.pbf',
  url = 'https://tiles.openfreemap.org/planet',
) {
  const local = source === 'archive',
    dark = theme === 'night'
  const paint = dark
    ? ['#12161d', '#193427', '#123557', '#283444', '#475261', '#906f46', '#ebe8d9', '#111b28']
    : ['#f4efdf', '#cde2bd', '#a7d4e0', '#e4dbc9', '#fffef9', '#f3bd70', '#293d37', '#fffdf5']
  const [land, green, water, brick, road, major, ink, halo] = paint
  const layer = (id, type, from, paint, other = {}) => ({
    id,
    type,
    source: 'base',
    'source-layer': from,
    paint,
    ...other,
  })
  const street = local ? 'roads' : 'transportation'
  const label = (id, from, minzoom, size, line = false) =>
    layer(
      id,
      'symbol',
      from,
      { 'text-color': ink, 'text-halo-color': halo, 'text-halo-width': 1.4 },
      {
        minzoom,
        layout: {
          'text-field': ['coalesce', ['get', 'name'], ['get', 'name:en'], ''],
          'text-size': size,
          'text-font': ['Noto Sans Regular'],
          'symbol-placement': line ? 'line' : 'point',
          'text-padding': 5,
        },
      },
    )
  return {
    version: 8,
    glyphs,
    sources: { base: { type: 'vector', url: local ? 'pmtiles://local.pmtiles' : url } },
    layers: [
      { id: 'paper', type: 'background', paint: { 'background-color': land } },
      layer(
        'parks',
        'fill',
        local ? 'landuse' : 'landcover',
        { 'fill-color': green },
        {
          filter: [
            'in',
            local ? 'kind' : 'class',
            'park',
            'grass',
            'wood',
            'grassland',
            'forest',
            'garden',
            'nature_reserve',
            'pitch',
            'recreation_ground',
          ],
        },
      ),
      ...(local ? [] : [layer('gardens', 'fill', 'park', { 'fill-color': green })]),
      layer('water', 'fill', 'water', { 'fill-color': water }, { filter: ['==', '$type', 'Polygon'] }),
      layer(
        'rivers',
        'line',
        local ? 'water' : 'waterway',
        { 'line-color': water, 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 0.6, 16, 3] },
        { filter: ['==', '$type', 'LineString'] },
      ),
      layer('blocks', 'fill', local ? 'buildings' : 'building', { 'fill-color': brick }, { minzoom: 13 }),
      layer(
        'streets',
        'line',
        street,
        { 'line-color': road, 'line-width': ['interpolate', ['linear'], ['zoom'], 7, 0.3, 14, 2.4, 18, 11] },
        { filter: ['==', '$type', 'LineString'] },
      ),
      layer(
        'avenues',
        'line',
        street,
        { 'line-color': major, 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 0.8, 14, 4, 18, 15] },
        { filter: ['in', local ? 'kind' : 'class', 'highway', 'motorway', 'trunk', 'primary', 'major_road'] },
      ),
      label('street-names', local ? 'roads' : 'transportation_name', 13, 11, true),
      label('venues', local ? 'pois' : 'poi', 15, 12),
      label('places', local ? 'places' : 'place', 0, 14),
    ],
  }
}
