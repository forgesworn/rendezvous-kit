import { visitPath } from './overview.js'
import { distanceFromCoords, initialBearing } from './lib/geohash/geodesy.js'

const directions = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']
const kinds = new Map([
  ['main', 'Main entrance'],
  ['entrance', 'Entrance'],
  ['gate', 'Gate'],
])

/** Expand only visible search hits, leaving the full directory in its compact form. */
export function accessPoints(place, entries) {
  if (!Array.isArray(entries) || entries.length > 8) return
  const points = [{ lat: place.lat, lon: place.lon, label: 'Place pin' }]
  const counts = new Map()
  for (const entry of entries) {
    if (!Array.isArray(entry)) continue
    const [y, x, kind] = entry
    if (!Number.isInteger(y) || !Number.isInteger(x) || !kinds.has(kind)) continue
    if (y < 4950000 || y > 6110000 || x < -1080000 || x > 210000) continue
    const lat = y / 1e5,
      lon = x / 1e5
    if (points.some((p) => p.lat === lat && p.lon === lon)) continue
    const metres = Math.round(distanceFromCoords(place.lat, place.lon, lat, lon))
    if (metres > 1001) continue
    const angle = initialBearing([place.lon, place.lat], [lon, lat])
    const direction = directions[Math.round(angle / 45) % 8]
    const title = kinds.get(kind)
    const offset = metres + ' m ' + direction
    points.push({ lat, lon, kind, title, offset, label: title + ' · ' + offset })
    counts.set(kind, (counts.get(kind) ?? 0) + 1)
  }
  if (points.length < 2) return
  for (const [i, p] of points.entries()) {
    if (i && counts.get(p.kind) > 1) p.title += ' ' + i
  }
  return points
}

/** Only an unambiguous tagged main entrance is selected automatically. */
export function chooseAccess(place, index) {
  const points = place.access
  if (!points) return place
  if (index === undefined) {
    const main = points.filter((p) => p.kind === 'main')
    index = main.length === 1 ? points.indexOf(main[0]) : 0
  }
  const { lat, lon } = points[index]
  return { ...place, lat, lon, entry: index }
}

/** Only the selected coordinates and label belong in the journey or meeting. */
export function selectedPoint(place) {
  const { lat, lon } = place
  // Pin numbers are local to this map. Give other travellers a direction
  // instead of suggesting that the building has officially numbered gates.
  const door = place.access?.[place.entry]
  const suffix = door?.offset && door.title !== 'Main entrance' ? door.label + ' of pin' : door?.title
  const extra = suffix ? ' · ' + suffix : ''
  // Meeting invitations have room for 100 characters, including the entrance.
  const name = extra ? place.name.slice(0, 100 - extra.length).trimEnd() + extra : place.name
  return { name, lat, lon }
}

/** The local outline always uses the original venue pin as its reference. */
export function venueOutline(place) {
  const pin = place.access?.[0]
  const text = place.outline
  if (!pin || typeof text !== 'string' || text.length > 4096) return []
  const parts = []
  const y = Math.round(pin.lat * 1e5)
  const x = Math.round(pin.lon * 1e5)
  let count = 0
  try {
    visitPath(text, (dx, dy, start) => {
      if (++count > 512 || Math.abs(dx) > 5000 || Math.abs(dy) > 5000) throw Error('Invalid venue outline')
      if (start) parts.push([])
      parts.at(-1).push([(y + dy) / 1e5, (x + dx) / 1e5])
    })
  } catch {
    return []
  }
  return parts.filter((part) => part.length > 1)
}

/** Separate overlapping tap targets while keeping leaders at the mapped points. */
export function spreadMarkers(map, markers, leaders, along = false) {
  leaders.clearLayers()
  if (!markers.length) return
  const seen = []
  const anchors = markers.map((marker) => map.latLngToContainerPoint(marker.getLatLng()))
  const { x: width, y: height } = map.getSize()
  const obscured = (p) =>
    along
      ? p.x < 22 ||
        p.x > width - 22 ||
        p.y < 22 ||
        p.y > height - 22 ||
        (p.x > width - 68 && p.y < 102) ||
        (p.x < 122 && p.y > height - 90)
      : p.x < 22 || p.y < 62 || p.x > width - 22 || p.y > height - 70
  for (const [i, marker] of markers.entries()) {
    const el = marker.getElement()
    if (!el) continue
    const origin = anchors[i]
    let target = origin
    if (
      (along &&
        obscured(origin) &&
        origin.x >= 0 &&
        origin.x <= width &&
        origin.y >= 0 &&
        origin.y <= height) ||
      seen.some((p) => p.distanceTo(origin) < 40)
    ) {
      search: for (let radius = 42; radius <= 126; radius += 42) {
        for (let n = 0; n < 16; n++) {
          const angle = (n * Math.PI) / 8
          const p = origin.add([Math.round(radius * Math.cos(angle)), Math.round(radius * Math.sin(angle))])
          if (obscured(p)) continue
          if (
            seen.some((other) => other.distanceTo(p) < 40) ||
            anchors.some((other) => other.distanceTo(p) < 36)
          )
            continue
          target = p
          break search
        }
      }
    }
    seen.push(target)
    const { x, y } = target.subtract(origin)
    el.style.translate = x + 'px ' + y + 'px'
    if (x || y) {
      const from = marker.getLatLng()
      const colour = '#185b40'
      L.polyline([from, map.containerPointToLatLng(target)], {
        weight: 2,
        color: colour,
        interactive: false,
      }).addTo(leaders)
      L.circleMarker(from, {
        radius: 3,
        fillColor: colour,
        fillOpacity: 1,
        weight: 1,
        color: 'white',
        interactive: false,
      }).addTo(leaders)
    }
  }
}
