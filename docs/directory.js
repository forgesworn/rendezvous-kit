import { alongRoute } from './along-search.js'
import { unpackRegion } from './regions.js'
import { createNameIndex, foldName } from './map/names.js'
import { streetKey, streetSearch } from './map/streets.js'
import { accessPoints } from './entrances.js'
import { withinRadius } from './shortlist.js'
import { distanceFromCoords } from './lib/geohash/geodesy.js'

// Map data often uses a bare locality as the station name. Look up that
// exact name in the existing index, filtering by type before the result cap.
const rail = new Set(['station', 'railway_station', 'train_station'])
function stationMatches(find, query, rank) {
  if (!/station[.\s]*$/i.test(query)) return []
  const words = foldName(query).split(' ')
  if (words.pop() !== 'station') return []
  const mode = words.at(-1)
  const bus = mode === 'bus' || mode === 'coach'
  if (bus || mode === 'train' || mode === 'railway' || mode === 'rail') words.pop()
  const base = words.join(' ')
  if (base.length < 2) return []
  return find(base, {
    rank(row) {
      if (bus ? row[1] !== 'bus_station' : !rail.has(row[1])) return Infinity
      return foldName(row[0]) === base ? rank(row) : Infinity
    },
  })
}

// Decode once off the UI thread. The same data supports name and radius searches.
export async function openDirectory(buffer, kind = 'venues') {
  if (kind.region) {
    const files = await unpackRegion(kind.region, buffer, kind.entry)
    const find = Object.create(null)
    for (const [section, data] of Object.entries(files)) find[section] = await openDirectory(data, section)
    return ({ section, ...args }) => find[section](args)
  }
  const bytes = new Uint8Array(buffer)
  // Regional sections are already decompressed. Keep the original bytes
  // for binary search and avoid creating temporary blobs in workers.
  const compressed = bytes[0] === 0x1f && bytes[1] === 0x8b
  const raw = compressed
    ? new Uint8Array(
        await new Response(
          new Response(bytes).body.pipeThrough(new DecompressionStream('gzip')),
        ).arrayBuffer(),
      )
    : bytes
  if (kind === 'streets' || kind === 'centres' || kind === 'numbers') {
    const find = streetSearch(raw)
    return ({ query, number, centre, metres, exactOnly }) => {
      const rank = centre
        ? (lat, lon) => {
            const distance = distanceFromCoords(centre.lat, centre.lon, lat, lon)
            return metres && distance > metres ? Infinity : distance
          }
        : undefined
      const options = { number: kind === 'numbers' ? number : undefined, rank, limit: 24 }
      let pins = find(query, options)
      // Preserve the printed name on every result. A nearby alternative
      // spelling can outrank an identically spelt road in a different town.
      const key = streetKey(query)
      if (kind === 'centres' || exactOnly) pins = pins.filter((p) => streetKey(p.name) === key)
      let other
      if (key.startsWith('st ')) other = 'saint ' + key.slice(3)
      else if (key.startsWith('saint ')) other = 'st ' + key.slice(6)
      else if (kind !== 'numbers' && metres && key.startsWith('the ')) other = key.slice(4)
      if (!other) return pins
      const extra = find(other, options).filter((p) => streetKey(p.name) === other)
      if (!extra.length) return pins
      const score = (p) => (rank ? rank(p.lat, p.lon) : 0)
      const exact = pins.filter((p) => streetKey(p.name) === key).concat(extra)
      exact.sort((a, b) => score(a) - score(b))
      return exact.concat(pins.filter((p) => streetKey(p.name) !== key)).slice(0, options.limit)
    }
  }
  const rows = JSON.parse(new TextDecoder().decode(raw))
  let find
  return (options) => {
    if (options.path) return alongRoute(rows, options)
    const { query, centre, types, metres } = options
    if (query == null) return withinRadius(rows, centre, types, metres)
    find ??= createNameIndex(
      rows,
      (row) => row[0],
      (row) => row[6],
    )
    const rank = centre
      ? ([, , y, x]) => {
          const distance = distanceFromCoords(centre.lat, centre.lon, y / 1e5, x / 1e5)
          return metres && distance > metres ? Infinity : distance
        }
      : ([, type]) => (['attraction', 'museum', 'station'].includes(type) ? 0 : 1)
    const results = find.matches(query, { rank })
    const stations = stationMatches(find, query, rank)
    // A partial alias can already contain this station. Promote it once,
    // below literal matches but above partial bus or coach station names.
    const hits = results.filter((r) => !stations.includes(r.index) || r.exact).map((r) => r.index)
    if (stations.length) {
      const exact = results.filter((r) => r.exact).length
      hits.splice(exact, 0, ...stations.filter((i) => !hits.includes(i)))
    }
    return hits.slice(0, 6).map((i) => {
      const [name, venueType, y, x, entries, outline] = rows[i]
      const point = { name, venueType, lat: y / 1e5, lon: x / 1e5 }
      if (stations.includes(i)) point.stationMatch = true
      const match = results.find((r) => r.index === i)
      if (match && match.name !== name && (match.exact || !point.stationMatch)) point.alias = match.name
      const access = accessPoints(point, entries)
      if (access) {
        point.access = access
        if (outline) point.outline = outline
      }
      return point
    })
  }
}
