// A tile-free route map drawn as SVG. It needs no map server, so drawing it
// reveals nothing. Street detail is a separate, optional download.
const svgNs = 'http://www.w3.org/2000/svg'
const uk = { south: 49.8, north: 59.5, west: -8.6, east: 2.1 }

function node(tag, attrs = {}) {
  const el = document.createElementNS(svgNs, tag)
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
  return el
}

/** Keep at most `limit` vertices, always including both ends. */
function thin(path, limit = 1500) {
  if (path.length <= limit) return path
  const step = (path.length - 1) / (limit - 1)
  return Array.from({ length: limit }, (_, i) => path[Math.round(i * step)])
}

/**
 * Draw routes, endpoints, reports and the current position. A trip passes
 * `legs` (each leg's chosen route, all drawn as the route) and numbered
 * `stops`; a leg's own view may show a stop's marker at either end with
 * `startStop` and `endStop`. Points are latitude first. Nothing drawn here
 * leaves the device.
 */
export function drawMap(svg, { land, routes = [], legs = [], stops = [], selected = 0, start, end, startStop, endStop, alerts = [], position, follow } = {}) {
  const width = Math.max(1, svg.clientWidth || 360)
  const height = Math.max(1, svg.clientHeight || 360)
  svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height)
  let box
  const extend = (lat, lon) => {
    box ??= { south: lat, north: lat, west: lon, east: lon }
    box.south = Math.min(box.south, lat)
    box.north = Math.max(box.north, lat)
    box.west = Math.min(box.west, lon)
    box.east = Math.max(box.east, lon)
  }
  if (follow && position) {
    // About 700 m across, centred on the position.
    const dLat = 0.0032
    const dLon = dLat / Math.cos((position.lat * Math.PI) / 180)
    extend(position.lat - dLat, position.lon - dLon)
    extend(position.lat + dLat, position.lon + dLon)
  } else {
    for (const path of [...routes, ...legs]) for (const [lat, lon] of path) extend(lat, lon)
    for (const p of [start, end, ...stops]) if (p) extend(p.lat, p.lon)
    if (box && box.north - box.south < 0.01 && box.east - box.west < 0.01) {
      extend(box.south - 0.005, box.west - 0.008)
      extend(box.north + 0.005, box.east + 0.008)
    }
  }
  box ??= { ...uk }
  const midLat = (box.south + box.north) / 2
  const scaleX = Math.cos((midLat * Math.PI) / 180)
  const pad = 28
  const spanX = Math.max(1e-6, (box.east - box.west) * scaleX)
  const spanY = Math.max(1e-6, box.north - box.south)
  const k = Math.min((width - 2 * pad) / spanX, (height - 2 * pad) / spanY)
  const cx = (box.west + box.east) / 2
  const cy = midLat
  const x = (lon) => width / 2 + (lon - cx) * scaleX * k
  const y = (lat) => height / 2 - (lat - cy) * k
  const line = (path) => thin(path).map(([lat, lon]) => x(lon).toFixed(1) + ',' + y(lat).toFixed(1)).join(' ')

  const layers = []
  if (land && !routes.length && !legs.length) {
    for (const feature of land.features ?? []) {
      const polygons = feature.geometry.type === 'Polygon' ? [feature.geometry.coordinates] : feature.geometry.coordinates
      for (const rings of polygons) {
        const [west, south, east, north] = feature.bbox ?? [-180, -90, 180, 90]
        if (east < box.west - 5 || west > box.east + 5 || north < box.south - 5 || south > box.north + 5) continue
        const d = rings.map((ring) => 'M' + ring.map(([lon, lat]) => x(lon).toFixed(1) + ',' + y(lat).toFixed(1)).join('L') + 'Z').join('')
        layers.push(node('path', { d, class: 'land' }))
      }
    }
  }
  routes.forEach((path, i) => {
    if (i !== selected) layers.push(node('polyline', { points: line(path), class: 'route-alt' }))
  })
  if (routes[selected]) {
    layers.push(node('polyline', { points: line(routes[selected]), class: 'route-casing' }))
    layers.push(node('polyline', { points: line(routes[selected]), class: 'route-main' }))
  }
  for (const path of legs) {
    layers.push(node('polyline', { points: line(path), class: 'route-casing' }))
    layers.push(node('polyline', { points: line(path), class: 'route-main' }))
  }
  for (const a of alerts) {
    // Pin where the report meets the route, not at the middle of long works.
    const [lat, lon] = a.at ?? [a.lat, a.lon]
    const [px, py] = [x(lon), y(lat)]
    layers.push(node('path', { d: `M${px},${py - 11}L${px + 10},${py + 7}L${px - 10},${py + 7}Z`, class: 'alert-mark ' + a.kind }))
  }
  // A stop is an accent disc with its number, ringed in the map's own colour.
  const marker = (p, n) => {
    layers.push(node('circle', { cx: x(p.lon), cy: y(p.lat), r: 11, class: 'stop-mark' }))
    const text = node('text', { x: x(p.lon), y: y(p.lat), class: 'stop-num' })
    text.textContent = String(n)
    layers.push(text)
  }
  if (start) startStop ? marker(start, startStop) : layers.push(node('circle', { cx: x(start.lon), cy: y(start.lat), r: 7, class: 'start-mark' }))
  if (end) endStop ? marker(end, endStop) : layers.push(node('circle', { cx: x(end.lon), cy: y(end.lat), r: 9, class: 'end-mark' }))
  stops.forEach((p, i) => p && marker(p, i + 1))
  if (position) {
    layers.push(node('circle', { cx: x(position.lon), cy: y(position.lat), r: 16, class: 'position-halo' }))
    layers.push(node('circle', { cx: x(position.lon), cy: y(position.lat), r: 8, class: 'position' + (position.away ? ' away' : '') }))
  }
  svg.replaceChildren(...layers)
}
