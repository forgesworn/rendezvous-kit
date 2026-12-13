import { unpackRegion } from './regions.js'
import { createNameIndex } from './map/names.js'
import { streetKey, streetSearch } from './map/streets.js'
import { accessPoints } from './entrances.js'
import { withinRadius } from './shortlist.js'
import { distanceFromCoords } from './lib/geohash/geodesy.js'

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
  return ({ query, centre, types, metres }) => {
    if (query == null) return withinRadius(rows, centre, types, metres)
    find ??= createNameIndex(rows, (row) => row[0])
    const rank = centre
      ? ([, , y, x]) => {
          const distance = distanceFromCoords(centre.lat, centre.lon, y / 1e5, x / 1e5)
          return metres && distance > metres ? Infinity : distance
        }
      : ([, type]) => (['attraction', 'museum', 'station'].includes(type) ? 0 : 1)
    return find(query, { rank }).map((i) => {
      const [name, venueType, y, x, entries, outline] = rows[i]
      const point = { name, venueType, lat: y / 1e5, lon: x / 1e5 }
      const access = accessPoints(point, entries)
      if (access) {
        point.access = access
        if (outline) point.outline = outline
      }
      return point
    })
  }
}
