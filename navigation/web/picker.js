// Choosing a point on the tile-free map. The map is the land outline and the
// bundled town names, drawn on the device, so moving it sends nothing.
const svgNs = 'http://www.w3.org/2000/svg'
const metresPerDegree = 111320
/** The pin can be used once the view is this narrow: a pixel is then a few metres. */
export const usableAcross = 4000
/** Great Britain and Ireland: the widest view fits these in both directions. */
const isles = { south: 49.8, north: 60.9, west: -10.6, east: 1.8 }
const narrowest = 150

function node(tag, attrs = {}, text) {
  const el = document.createElementNS(svgNs, tag)
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
  if (text) el.textContent = text
  return el
}

/**
 * An explicit view: the centre, and `k` pixels per degree of latitude. The
 * same plain projection as map.js, with its exact inverse.
 */
export function projection({ lat, lon, k }, width, height) {
  const scaleX = Math.cos((lat * Math.PI) / 180)
  return {
    x: (lon2) => width / 2 + (lon2 - lon) * scaleX * k,
    y: (lat2) => height / 2 - (lat2 - lat) * k,
    lon: (x) => lon + (x - width / 2) / (scaleX * k),
    lat: (y) => lat - (y - height / 2) / k,
  }
}

/** Metres across a view `width` pixels wide. */
export const across = (k, width) => (width * metresPerDegree) / k

/** Pixels per degree of latitude that fit the isles in a `width` by `height` view. */
/** The named places nearest the pin, in words: "Near Butetown and Atlantic Wharf". */
export const nearWords = (names) => (names.length ? 'Near ' + names.slice(0, 2).join(' and ') : '')

export function fitIsles(width, height) {
  const scaleX = Math.cos((((isles.south + isles.north) / 2) * Math.PI) / 180)
  return Math.min(width / ((isles.east - isles.west) * scaleX), height / (isles.north - isles.south))
}

/**
 * Open the picker over `dialog`. `land` is the GeoJSON outline, `towns` the
 * bundled rows ([name, country, lat, lon], largest first), `marks` points
 * already chosen. Resolves to {lat, lon} or null.
 */
export function pickPoint(dialog, { land, towns, marks = [], centre }) {
  const svg = dialog.querySelector('svg')
  const surface = dialog.querySelector('.picker-map')
  const readout = dialog.querySelector('.picker-readout')
  const use = dialog.querySelector('[data-pick=use]')
  const local = towns.filter((r) => r[1] === 'GB' || r[1] === 'IE')
  const size = () => [Math.max(1, surface.clientWidth), Math.max(1, surface.clientHeight)]
  const view = centre ? { lat: centre.lat, lon: centre.lon, k: 0, across: 6000 } : { lat: (isles.south + isles.north) / 2, lon: (isles.west + isles.east) / 2, k: 0 }
  let announce = 0

  function clamp() {
    const [width, height] = size()
    // Sized once the dialog is open: the whole isles, or a few kilometres around a point.
    if (!view.k) view.k = view.across ? (width * metresPerDegree) / view.across : fitIsles(width, height)
    view.k = Math.min(Math.max(view.k, fitIsles(width, height)), (width * metresPerDegree) / narrowest)
    view.lat = Math.min(Math.max(view.lat, isles.south), isles.north)
    view.lon = Math.min(Math.max(view.lon, isles.west), isles.east)
  }

  function draw() {
    clamp()
    const [width, height] = size()
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`)
    const p = projection(view, width, height)
    const box = { south: p.lat(height), north: p.lat(0), west: p.lon(0), east: p.lon(width) }
    const layers = []
    for (const feature of land?.features ?? []) {
      const [west, south, east, north] = feature.bbox ?? [-180, -90, 180, 90]
      if (east < box.west || west > box.east || north < box.south || south > box.north) continue
      const polygons = feature.geometry.type === 'Polygon' ? [feature.geometry.coordinates] : feature.geometry.coordinates
      for (const rings of polygons) {
        const d = rings.map((ring) => 'M' + ring.map(([lon, lat]) => p.x(lon).toFixed(1) + ',' + p.y(lat).toFixed(1)).join('L') + 'Z').join('')
        layers.push(node('path', { d, class: 'land' }))
      }
    }
    // Larger towns first, fewer the wider the view; a name that would overlap one
    // already drawn, the pin or the zoom buttons, or run off the edge, is left out.
    const cx = width / 2
    const cy = height / 2
    const taken = [
      [cx - 14, cy - 36, cx + 14, cy + 4],
      [width - 72, 0, width, 124],
    ]
    const ranks = Math.min(local.length, Math.round(300 * (view.k / fitIsles(width, height)) ** 2))
    let labels = 0
    // Some places share a name; the larger one, listed first, is the one named.
    const named = new Set()
    // The names drawn, by distance from the pin, so the readout can say what is near it.
    const drawn = []
    for (let i = 0; i < ranks && labels < 40; i++) {
      const [name, , lat, lon] = local[i]
      if (named.has(name)) continue
      if (lat < box.south || lat > box.north || lon < box.west || lon > box.east) continue
      const x = p.x(lon)
      const y = p.y(lat)
      const w = name.length * 7.5 + 12
      // A name goes above its point, or else below it; a town under the pin is
      // named just below the pin: the place aimed at.
      const under = rectsMeet([x - 3, y - 3, x + 3, y + 3], taken[0])
      const spots = under ? [cy + 22] : [y - 8, y + 20]
      const fits = (base) => {
        const rect = [x - w / 2, base - 16, x + w / 2, base + 6]
        const inside = rect[0] >= 2 && rect[2] <= width - 2 && rect[1] >= 2 && rect[3] <= height - 2
        return inside && !taken.some((r) => rectsMeet(rect, r)) && rect
      }
      const base = spots.find(fits)
      if (base === undefined) continue
      taken.push(fits(base))
      named.add(name)
      drawn.push([name, (x - cx) ** 2 + (y - cy) ** 2])
      labels++
      layers.push(node('circle', { cx: x, cy: y, r: 3, class: 'town-dot' }))
      layers.push(node('text', { x, y: base, class: 'town-name', 'text-anchor': 'middle', 'data-at': x + ',' + y }, name))
    }
    for (const m of marks) layers.push(node('circle', { cx: p.x(m.lon), cy: p.y(m.lat), r: 8, class: m.kind + '-mark' }))
    // The pin: its point is the middle of the view, which is the point chosen.
    layers.push(node('path', { class: 'pin', d: `M${cx},${cy}L${cx - 9.53},${cy - 16.5}A11,11 0 1 1 ${cx + 9.53},${cy - 16.5}Z` }))
    layers.push(node('circle', { class: 'pin-head', cx, cy: cy - 22, r: 4.2 }))
    layers.push(node('circle', { class: 'town-dot', cx, cy, r: 2 }))
    svg.replaceChildren(...layers)
    const near = nearWords(drawn.sort((a, b) => a[1] - b[1]).map(([name]) => name))
    const ready = across(view.k, width) <= usableAcross
    use.disabled = !ready
    clearTimeout(announce)
    // Spoken once the map settles, not on every frame of a drag.
    announce = setTimeout(() => {
      readout.textContent =
        view.lat.toFixed(5) + ', ' + view.lon.toFixed(5) + (near ? '. ' + near : '') + (ready ? '' : '. Zoom in to place the pin. The view is ' + distance(across(view.k, width)) + ' across.')
    }, 250)
  }

  /** Zoom by `factor`, keeping the point under (x, y) where it is. */
  function zoom(factor, x, y) {
    const [width, height] = size()
    const before = projection(view, width, height)
    const lat = before.lat(y ?? height / 2)
    const lon = before.lon(x ?? width / 2)
    view.k *= factor
    clamp()
    const after = projection(view, width, height)
    view.lat += lat - after.lat(y ?? height / 2)
    view.lon += lon - after.lon(x ?? width / 2)
    draw()
  }

  function pan(dx, dy) {
    const [width, height] = size()
    const p = projection(view, width, height)
    const lat = p.lat(height / 2 - dy)
    const lon = p.lon(width / 2 - dx)
    view.lat = lat
    view.lon = lon
    draw()
  }

  // Drag with one pointer, pinch with two.
  const pointers = new Map()
  let pinch = null
  const where = (e) => {
    const r = surface.getBoundingClientRect()
    return [e.clientX - r.left, e.clientY - r.top]
  }
  const down = (e) => {
    // The zoom buttons sit on the map; capturing their pointer would take their click.
    if (e.target.closest('button')) return
    surface.setPointerCapture(e.pointerId)
    pointers.set(e.pointerId, where(e))
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()]
      pinch = { distance: Math.hypot(a[0] - b[0], a[1] - b[1]), middle: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] }
    }
  }
  const move = (e) => {
    if (!pointers.has(e.pointerId)) return
    const was = pointers.get(e.pointerId)
    const now = where(e)
    pointers.set(e.pointerId, now)
    if (pointers.size === 1) return pan(now[0] - was[0], now[1] - was[1])
    if (pointers.size === 2 && pinch) {
      const [a, b] = [...pointers.values()]
      const distance = Math.hypot(a[0] - b[0], a[1] - b[1])
      const middle = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
      if (pinch.distance > 0) zoom(distance / pinch.distance, middle[0], middle[1])
      pan(middle[0] - pinch.middle[0], middle[1] - pinch.middle[1])
      pinch = { distance, middle }
    }
  }
  const up = (e) => {
    pointers.delete(e.pointerId)
    if (pointers.size < 2) pinch = null
  }
  const wheel = (e) => {
    e.preventDefault()
    const [x, y] = where(e)
    zoom(Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015)), x, y)
  }
  const twice = (e) => {
    if (e.target.closest('button')) return
    const [x, y] = where(e)
    zoom(2, x, y)
  }
  const keys = (e) => {
    const [width, height] = size()
    const step = { ArrowLeft: [width / 8, 0], ArrowRight: [-width / 8, 0], ArrowUp: [0, height / 8], ArrowDown: [0, -height / 8] }[e.key]
    if (step) pan(...step)
    else if (e.key === '+' || e.key === '=') zoom(2)
    else if (e.key === '-' || e.key === '_') zoom(0.5)
    else return
    e.preventDefault()
  }
  const zoomIn = () => zoom(2)
  const zoomOut = () => zoom(0.5)
  // Redrawn whenever the map's own size changes, not only the window's: the readout
  // below it wraps to more or fewer lines as it changes, which moves the map's edge.
  const resized = new ResizeObserver(() => draw())

  surface.addEventListener('pointerdown', down)
  surface.addEventListener('pointermove', move)
  surface.addEventListener('pointerup', up)
  surface.addEventListener('pointercancel', up)
  surface.addEventListener('wheel', wheel, { passive: false })
  surface.addEventListener('dblclick', twice)
  surface.addEventListener('keydown', keys)
  dialog.querySelector('[data-pick=in]').addEventListener('click', zoomIn)
  dialog.querySelector('[data-pick=out]').addEventListener('click', zoomOut)
  resized.observe(surface)

  dialog.returnValue = 'no'
  dialog.showModal()
  draw()
  return new Promise((resolve) => {
    dialog.addEventListener(
      'close',
      () => {
        clearTimeout(announce)
        surface.removeEventListener('pointerdown', down)
        surface.removeEventListener('pointermove', move)
        surface.removeEventListener('pointerup', up)
        surface.removeEventListener('pointercancel', up)
        surface.removeEventListener('wheel', wheel)
        surface.removeEventListener('dblclick', twice)
        surface.removeEventListener('keydown', keys)
        dialog.querySelector('[data-pick=in]').removeEventListener('click', zoomIn)
        dialog.querySelector('[data-pick=out]').removeEventListener('click', zoomOut)
        resized.disconnect()
        readout.textContent = ''
        resolve(dialog.returnValue === 'use' ? { lat: view.lat, lon: view.lon } : null)
      },
      { once: true },
    )
  })
}

const rectsMeet = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1]

function distance(metres) {
  return metres >= 10000 ? Math.round(metres / 1000) + ' km' : metres >= 1000 ? (metres / 1000).toFixed(1) + ' km' : Math.round(metres) + ' m'
}
