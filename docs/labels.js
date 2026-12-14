import { labelBox, lineLabel, overlaps } from './map/labels.js'

// Use the same screen coordinate system as the overview canvas. Read overlays
// after Leaflet has positioned the markers, so a pin always takes precedence.
function obstacles(map, top, boxes, used) {
  const container = map.getContainer()
  const origin = container.getBoundingClientRect()
  const controls =
    '.leaflet-control, .leaflet-marker-icon:not(.town), .town span, .layers, .key, #guide-banner, #guide-maptools, .guide-credit, #credits'
  for (const el of container.parentElement.querySelectorAll(controls)) {
    const r = el.getBoundingClientRect()
    if (!r.width || !r.height) continue
    boxes.push(
      labelBox(
        r.left - origin.left + r.width / 2,
        r.top - origin.top + r.height / 2,
        r.width + 8,
        r.height + 8,
      ),
    )
    if (el.matches('.town span, .guide-street')) used.add(el.textContent)
  }
  map.eachLayer((layer) => {
    if (layer instanceof L.CircleMarker && !(layer instanceof L.Circle) && !layer.options.metreRing) {
      const { x, y } = map.latLngToContainerPoint(layer.getLatLng())
      const size = layer.getRadius() * 2 + 10
      boxes.push(labelBox(x, y, size, size))
    } else if (layer instanceof L.Polyline && !(layer instanceof L.Polygon) && layer.options.opacity !== 0) {
      // The bundled Leaflet renderer already clipped and simplified these
      // screen segments. Never project an entire long track on each GPS fix.
      for (const part of layer._parts ?? []) {
        for (let i = 1; i < part.length; i++) {
          if (boxes.length >= 800) return
          const a = part[i - 1],
            b = part[i]
          boxes.push(
            labelBox(
              (a.x + b.x) / 2 - top.x,
              (a.y + b.y) / 2 - top.y,
              Math.hypot(a.x - b.x, a.y - b.y) + 8,
              (layer.options.weight || 3) + 6,
              Math.atan2(b.y - a.y, b.x - a.x),
            ),
          )
        }
      }
    }
  })
}

const parks = new Set(['garden', 'park'])
const priority = { locality: 0, shield: 1, station: 2, road: 3, museum: 4, hospital: 4, park: 4, path: 6 }
const font = (kind, zoom) => {
  if (kind === 'shield') return '750 11px Inter, sans-serif'
  if (kind === 'locality') return '700 13px Inter, sans-serif'
  if (kind === 'road' || kind === 'path')
    return zoom >= 16 ? '590 12px Inter, sans-serif' : '560 11px Inter, sans-serif'
  return '620 12px Inter, sans-serif'
}

function paint(ctx, dark, kind, name, box, side) {
  ctx.save()
  ctx.translate(box.x, box.y)
  ctx.rotate(box.angle)
  ctx.lineJoin = 'round'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const shield = kind === 'shield'
  let colour = dark ? '#f9f5e6' : '#35453e',
    halo = dark ? '#182d26' : '#fffef8'
  if (shield) {
    ctx.fillStyle = name.startsWith('M') ? '#205f9e' : '#17654c'
    ctx.strokeStyle = dark ? '#93a59b' : '#fff'
    ctx.lineWidth = 1.6
    ctx.beginPath()
    ctx.roundRect(-box.width / 2 + 3, -9, box.width - 6, 18, 4)
    ctx.fill()
    ctx.stroke()
    colour = name.startsWith('M') ? '#fff' : '#fff3ae'
  } else if (side) {
    if (parks.has(kind)) colour = dark ? '#b0ecb6' : '#277043'
    else if (kind === 'station') colour = dark ? '#a4d9ff' : '#195b95'
    else if (kind === 'hospital') colour = dark ? '#ffb9ac' : '#a43c33'
    else colour = dark ? '#efcbff' : '#74508a'
    const x = -side * (box.width / 2 - 10)
    ctx.beginPath()
    if (kind === 'station') ctx.roundRect(x - 5, -5, 10, 10, 2)
    else ctx.arc(x, 0, 4.7, 0, 2 * Math.PI)
    ctx.fillStyle = colour
    ctx.fill()
    ctx.strokeStyle = halo
    ctx.lineWidth = 2
    ctx.stroke()
    ctx.fillStyle = halo
    if (kind === 'station') ctx.fillRect(x - 2.5, -1.5, 5, 3)
  }
  if (!shield) {
    ctx.strokeStyle = halo
    ctx.lineWidth = 3.2
    ctx.strokeText(name, side * 7, 0)
  }
  ctx.fillStyle = colour
  ctx.fillText(name, side * 7, 0)
  ctx.restore()
}

// Suppress names from a coarser tile when a more detailed square covers the anchor.
function covered(tiles, z, box) {
  return tiles.some(
    (t) => t.z > z && box.x >= t.x && box.x < t.x + t.span && box.y >= t.y && box.y < t.y + t.span,
  )
}

/** Label visible streets, road numbers and landmarks without any network or storage access. */
export function drawNames(ctx, map, top, tiles, zoom, dark, mark) {
  if (zoom < 7 || !tiles.length) return
  const { x: w, y: h } = map.getSize()
  const guide = map.getContainer().id === 'guide-map'
  const rotation = map.options.crs.rotation
  const boxes = [],
    used = new Set(),
    queue = []
  for (const { z, rows, x, y, span } of tiles) {
    if (!rows || (z === 8 && zoom > 12) || (z === 12 && zoom < 12) || (z === 15 && zoom < 14)) continue
    const s = span / 4096
    for (const [kind, name, ax, ay, bx, by] of rows) {
      if (kind === 'locality' && !guide) continue
      if (kind === 'path' && zoom < 16) continue
      let u = x + ax * s,
        v = y + ay * s
      const line = bx !== undefined
      let a = line ? x + bx * s : u,
        b = line ? y + by * s : v
      if (rotation) {
        const start = rotation.screen(u, v)
        const end = line ? rotation.screen(a, b) : start
        u = start.x
        v = start.y
        a = end.x
        b = end.y
      }
      if (Math.max(a, u) < 0 || Math.max(b, v) < 0 || Math.min(a, u) > w || Math.min(b, v) > h) continue
      const length = line ? Math.hypot(a - u, b - v) : 0
      if (line && length < name.length * 4) continue
      queue.push({ z, kind, name, u, v, a, b, length, order: priority[kind] ?? 5 })
    }
  }
  if (!queue.length) return
  obstacles(map, top, boxes, used)
  queue.sort((a, b) => a.order - b.order || b.z - a.z || b.length - a.length)
  const limit = Math.min(90, Math.max(5, Math.round((w * h) / 6700)))
  let count = 0
  ctx.save()
  for (const { z, kind, name, u, v, a, b, length } of queue) {
    if (used.has(name)) continue
    ctx.font = font(kind, zoom)
    const width = Math.ceil(ctx.measureText(name).width)
    const marker = !length && kind !== 'shield' && kind !== 'locality'
    for (const side of marker ? [1, -1] : [0]) {
      const box = length
        ? lineLabel(u, v, a, b, w, h, width + 12, 20)
        : marker
          ? labelBox(u + side * (width / 2 + 4), v, width + 28, 28)
          : labelBox(u, v, width + 16, 24)
      if (!box || box.x - box.dx < 0 || box.x + box.dx > w || box.y - box.dy < 0 || box.y + box.dy > h)
        continue
      const anchor = rotation ? rotation.world(box.x, box.y) : box
      if (covered(tiles, z, anchor) || boxes.some((other) => overlaps(box, other))) continue
      paint(ctx, dark, kind, name, box, side)
      if (marker && !guide) mark(box, name, u, v)
      boxes.push(box)
      used.add(name)
      count++
      break
    }
    if (count >= limit) break
  }
  ctx.restore()
}
