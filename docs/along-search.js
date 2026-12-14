import { prepareTrack } from './map/index.js'
import { foldName } from './map/names.js'
import { accessPoints, chooseAccess } from './entrances.js'
import { distanceFromCoords } from './lib/geohash/geodesy.js'

// The venue pack is latitude-sorted. Search small pieces of a leg so a
// long diagonal route never needs a single country-sized bounding box.
// The padding covers any main entrance accepted by accessPoints, even
// when its building pin lies outside the corridor.
function firstAt(rows, lat) {
  let lo = 0,
    hi = rows.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (rows[mid][2] < lat) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** Rank directory rows against the selected road shape in the local worker.
 * Return places in travel order on each page, spreading the first choices
 * across the leg so a dense town centre cannot fill the whole shortlist. */
export function alongRoute(rows, { path, pins, types, metres, query = '', section = 0 }) {
  const wanted = new Set(types),
    nameFilter = foldName(query)
  const matches = new Map()
  const padding = (metres + 1002) / 110000
  let length = 0
  for (let start = 0; start < path.length - 1; start += 128) {
    const part = path.slice(start, start + 129)
    let south = 90,
      north = -90,
      west = 180,
      east = -180
    for (const [lat, lon] of part) {
      south = Math.min(south, lat)
      north = Math.max(north, lat)
      west = Math.min(west, lon)
      east = Math.max(east, lon)
    }
    if (south === north && west === east) continue
    const track = prepareTrack(part)
    // The fixed directory covers latitudes 49–62 north.
    const left = (west - padding * 2.2) * 1e5,
      right = (east + padding * 2.2) * 1e5,
      top = (north + padding) * 1e5
    for (let i = firstAt(rows, (south - padding) * 1e5); i < rows.length && rows[i][2] <= top; i++) {
      const row = rows[i]
      if (row[3] < left || row[3] > right || (wanted.size && !wanted.has(row[1]))) continue
      const [name, venueType, y, x, entries, outline, aliases] = row
      if (
        nameFilter &&
        !foldName(name).includes(nameFilter) &&
        !aliases?.some((a) => foldName(a).includes(nameFilter))
      )
        continue
      const pin = { name, venueType, lat: y / 1e5, lon: x / 1e5 }
      const access = accessPoints(pin, entries)
      const place = access ? chooseAccess({ ...pin, access, outline }) : pin
      const { offsetMetres: offset, metres: at } = track.locate(place.lat, place.lon)
      if (offset > metres || offset >= (matches.get(i)?.offset ?? Infinity)) continue
      if (pins.some((p) => distanceFromCoords(place.lat, place.lon, p.lat, p.lon) < 10)) continue
      matches.set(i, { ...place, offset, along: length + at })
    }
    length += track.lengthMetres
  }
  const zones = [0, 0, 0, 0]
  const used = new Set(),
    order = []
  const byDistance = [...matches.values()].sort((a, b) => a.offset - b.offset || a.along - b.along)
  for (const p of byDistance) {
    const f = p.along / length
    const third = Math.min(2, Math.floor(f * 3))
    if (section && section !== third + 1) continue
    const key = p.lat + ',' + p.lon
    if (used.has(key)) continue
    used.add(key)
    const index = Math.min(3, Math.floor(4 * (section ? f * 3 - third : f)))
    order.push({ place: p, rank: zones[index]++ })
  }
  order.sort((a, b) => a.rank - b.rank || a.place.offset - b.place.offset)
  const results = []
  for (let i = 0; i < Math.min(order.length, 40); i += 4)
    results.push(
      ...order
        .slice(i, i + 4)
        .map((o) => o.place)
        .sort((a, b) => a.along - b.along),
    )
  return results
}

/** Compare both directed approaches to the same direct journey in one
 * matrix. No matrix entry constitutes a checked route or access point. */
export async function detours(engine, [from, to], places, mode, signal) {
  const n = places.length
  const { entries } = await engine.computeRouteMatrix([from, ...places], [...places, to], mode, signal)
  signal.throwIfAborted()
  const times = new Map()
  for (const { originIndex: i, destinationIndex: j, durationMinutes: t } of entries)
    if (Number.isFinite(t) && t >= 0) times.set(i * (n + 1) + j, t)
  const direct = times.get(n)
  return places.map((_, i) => {
    const extra = times.get(i) + times.get((i + 1) * (n + 1) + n) - direct
    return Number.isFinite(extra) ? Math.max(0, Math.round(extra)) : null
  })
}
