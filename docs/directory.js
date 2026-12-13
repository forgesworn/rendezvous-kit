import { createNameIndex } from './map/names.js'
import { streetSearch } from './map/streets.js'
import { accessPoints } from './entrances.js'
import { withinRadius } from './shortlist.js'
import { distanceFromCoords } from './lib/geohash/geodesy.js'

// Decode once off the UI thread. The same data supports name and radius searches.
export async function openDirectory(buffer, kind = 'venues') {
  const bytes = new Uint8Array(buffer)
  let stream = new Blob([bytes]).stream()
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) stream = stream.pipeThrough(new DecompressionStream('gzip'))
  if (kind === 'streets' || kind === 'numbers') {
    const find = streetSearch(new Uint8Array(await new Response(stream).arrayBuffer()))
    return ({ query, number, centre, metres }) => {
      const rank = centre
        ? (lat, lon) => {
            const distance = distanceFromCoords(centre.lat, centre.lon, lat, lon)
            return metres && distance > metres ? Infinity : distance
          }
        : undefined
      return find(query, { number: kind === 'numbers' ? number : undefined, rank, limit: 24 })
    }
  }
  const rows = await new Response(stream).json()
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
