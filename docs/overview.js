import { tileNames, pathNames } from './cartography.js'
import { drawNames } from './labels.js'

// Decode a visible street square shared by local archives and fixed downloads.
export function streetDetail(layers, z) {
  const paths = pathsFromTile(layers, z)
  return {
    ...Object.fromEntries(Object.entries(paths).map(([k, d]) => [k, new Path2D(d)])),
    labels: tileNames(layers, z),
  }
}

// Geometry only. Both the build and the browser read the same Protomaps layers.
const green = new Set([
  'forest',
  'wood',
  'park',
  'pitch',
  'garden',
  'recreation_ground',
  'grass',
  'nature_reserve',
])
/** Reduce a Protomaps tile to paths in its own square coordinate system. */
export function pathsFromTile(layers, z) {
  const paths = { major: '', street: '', river: '', water: '', park: '', block: '', rail: '' }
  for (const name of ['water', 'landuse', 'buildings', 'roads']) {
    const layer = layers[name]
    if (!layer || (z < 12 && name === 'landuse') || (z < 14 && name === 'buildings')) continue
    for (let i = 0; i < layer.length; i++) {
      const f = layer.feature(i)
      if (f.type < 2) continue
      const { kind } = f.properties
      let key
      if (name === 'water') key = f.type === 2 ? 'river' : 'water'
      else if (name === 'landuse' && green.has(kind)) key = 'park'
      else if (name === 'buildings') key = 'block'
      else if (name === 'roads' && f.type === 2) {
        if (kind === 'highway' || kind === 'major_road') key = 'major'
        if (kind === 'minor_road' || (z >= 14 && kind === 'path')) key = 'street'
        if (kind === 'rail') key = 'rail'
      }
      if (!key) continue
      const scale = 4096 / f.extent
      for (const ring of f.loadGeometry()) {
        if (ring.length < 2) continue
        paths[key] +=
          'M' +
          ring.map(({ x, y }) => Math.round(x * scale) + ' ' + Math.round(y * scale)).join('L') +
          (f.type === 3 ? 'Z' : '')
      }
    }
  }
  return paths
}

/** Visit delta-encoded points. The low x bit starts a new sub-path. */
export function visitPath(text, visit) {
  let i = 0,
    x = 0,
    y = 0
  const number = () => {
    let n = 0,
      shift = 0
    for (;;) {
      const code = text.charCodeAt(i++) - 63
      if (!(code >= 0 && code <= 63) || shift > 25) throw Error('Invalid overview')
      n |= (code & 31) << shift
      if (code < 32) return (n >>> 1) ^ -(n & 1)
      shift += 5
    }
  }
  while (i < text.length) {
    const dx = number()
    x += dx >> 1
    y += number()
    visit(x, y, dx & 1)
  }
}

/** Restore one SVG path in overview tile units. */
export function unpackPath(text) {
  let path = ''
  visitPath(text, (x, y, start) => {
    path += (start ? 'M' : 'L') + 4 * x + ' ' + 4 * y
  })
  return path
}

// Attach walking detail to its itinerary. Leaflet removes it with the route.
// Reuse the overview canvas and label placement even with street tiles off.
function walkingDetail(map, ctx, visible, zoom, dark) {
  if (zoom < 15) return 0
  const bounds = map.getBounds().pad(0.2)
  const west = bounds.getWest() * 1e5,
    east = bounds.getEast() * 1e5,
    south = bounds.getSouth() * 1e5,
    north = bounds.getNorth() * 1e5
  const lines = new Path2D(),
    named = []
  const origin = map.getPixelOrigin().add(map.containerPointToLayerPoint([0, 0]))
  let count = 0
  map.eachLayer((layer) => {
    const detail = layer.options?.footpaths
    if (!detail || !layer.getBounds().intersects(bounds)) return
    const { segments: s, names } = detail
    for (let i = 0; i < s.length; i += 5) {
      if (
        Math.max(s[i], s[i + 2]) < west ||
        Math.min(s[i], s[i + 2]) > east ||
        Math.max(s[i + 1], s[i + 3]) < south ||
        Math.min(s[i + 1], s[i + 3]) > north
      )
        continue
      const a = map.project([s[i + 1] / 1e5, s[i] / 1e5]).subtract(origin)
      const b = map.project([s[i + 3] / 1e5, s[i + 2] / 1e5]).subtract(origin)
      lines.moveTo(a.x, a.y)
      lines.lineTo(b.x, b.y)
      const name = names[s[i + 4]]
      if (name && zoom >= 16) named.push([name, a, b])
      count++
    }
  })
  if (count) {
    ctx.save()
    ctx.lineCap = 'round'
    ctx.lineWidth = Math.min(5, Math.max(1.6, zoom - 13))
    ctx.strokeStyle = dark ? '#24332d' : '#d5c9b5'
    ctx.stroke(lines)
    ctx.lineWidth -= 1
    ctx.strokeStyle = dark ? '#799287' : '#fffdf6'
    ctx.stroke(lines)
    ctx.restore()
    visible.push({ z: 12, x: 0, y: 0, span: 4096, rows: pathNames(named) })
  }
  return count
}

/** Draw only visible paths from the fixed overview and the last approved venue tiles. */
export function overview(map, file, night, id = 'overview') {
  const pane = map.createPane('overview')
  pane.style.zIndex = '160'
  pane.style.pointerEvents = 'none'
  const canvas = document.createElement('canvas')
  canvas.id = id
  const pins = document.createElement('div')
  const places = new WeakMap()
  pane.append(canvas, pins)
  const cache = new Map()
  let tiles = {},
    neighbourhood = {},
    route,
    enabled = true
  const paths = (key, packed) => {
    if (!cache.has(key)) {
      if (cache.size >= 32) cache.delete(cache.keys().next().value)
      cache.set(
        key,
        Object.fromEntries(Object.entries(packed).map(([k, d]) => [k, new Path2D(unpackPath(d))])),
      )
    }
    return cache.get(key)
  }
  function draw() {
    const zoom = map.getZoom()
    pins.replaceChildren()
    canvas.hidden = !enabled || zoom < 5
    if (canvas.hidden) return
    const size = map.getSize(),
      ratio = Math.min(devicePixelRatio, 2)
    const top = map.containerPointToLayerPoint([0, 0])
    L.DomUtil.setPosition(canvas, top)
    canvas.width = size.x * ratio
    canvas.height = size.y * ratio
    canvas.style.width = size.x + 'px'
    canvas.style.height = size.y + 'px'
    const ctx = canvas.getContext('2d')
    ctx.scale(ratio, ratio)
    // Inverse-project all four corners to find the visible tile range.
    // Rotate only the paths. Names are placed upright in screen coordinates.
    const rotation = map.options.crs.rotation
    const pixel = map.getPixelOrigin().add(top)
    const origin = rotation ? rotation.world(pixel.x, pixel.y) : pixel
    const bounds = L.bounds([0, 0], [0, 0])
    if (rotation) {
      const width = rotation.world(size.x, 0)
      const height = rotation.world(0, size.y)
      bounds.extend(width).extend(height).extend(width.add(height))
      ctx.save()
      ctx.rotate(-rotation.angle)
    } else bounds.extend(size)
    const min = origin.add(bounds.min)
    const max = origin.add(bounds.max)
    const dark = night()
    const [paper, water, park, block, road, edge, main] = dark
      ? ['#203828', '#123557', '#27573a', '#354a46', '#587168', '#1a3126', '#c69251']
      : ['#f4f0e4', '#98cfdf', '#bbdcac', '#e6dfd1', '#ffffff', '#d8cfbf', '#ffcd78']
    const visible = []
    let detail = 0
    for (const z of [8, 12, 13, 14, 15]) {
      const local = z === 15 && Object.keys(neighbourhood).length
      const along = route?.zooms.has(z) && zoom >= z - 1
      if (zoom < z - 2 || (z > 12 && !local && !along)) continue
      const world = 2 ** z,
        span = 256 * 2 ** (zoom - z)
      for (let i = Math.floor(min.x / span); i * span < max.x; i++) {
        for (let j = Math.floor(min.y / span); j * span < max.y; j++) {
          const key = [z, ((i % world) + world) % world, j].join('/')
          const square = (local && neighbourhood[key]) || (along && route.get(key))
          const tile = square || tiles[key]
          if (!tile) continue
          detail = z
          const data = square || paths(key, tile)
          visible.push({
            z,
            x: i * span - origin.x,
            y: j * span - origin.y,
            span,
            rows: square ? square.labels : tiles.labels?.[key],
          })
          ctx.save()
          ctx.translate(i * span - origin.x, j * span - origin.y)
          ctx.scale(span / 4096, span / 4096)
          ctx.beginPath()
          ctx.rect(0, 0, 4096, 4096)
          ctx.clip()
          if (z > 8) {
            ctx.fillStyle = paper
            ctx.fillRect(0, 0, 4096, 4096)
          }
          for (const [name, colour] of [
            ['park', park],
            ['water', water],
            ['block', block],
          ])
            if (data[name]) {
              ctx.fillStyle = colour
              ctx.fill(data[name])
            }
          ctx.lineJoin = 'round'
          ctx.lineCap = 'round'
          const w = Math.max(0.6, Math.min(1.7, 2 ** ((zoom - 13) * 0.4)))
          for (const [key, colour, width] of [
            ['river', water, 2],
            ['rail', edge, 1.5],
            ['street', edge, 2.8],
            ['major', edge, z === 8 ? 2 : 5],
            ['street', road, 1.8],
            ['major', main, z === 8 ? 1.35 : 3.7],
          ])
            if (data[key]) {
              ctx.lineWidth = (width * w * 4096) / span
              ctx.strokeStyle = colour
              ctx.stroke(data[key])
            }
          ctx.restore()
        }
      }
    }
    if (rotation) ctx.restore()
    if (id === 'overview') canvas.dataset.footpaths = String(walkingDetail(map, ctx, visible, zoom, dark))
    drawNames(ctx, map, top, visible, zoom, dark, (box, name, x, y) => {
      const pin = document.createElement('button')
      pin.type = 'button'
      pin.className = 'landmark-pin'
      pin.setAttribute('aria-label', 'Pin ' + name)
      pin.title = 'Pin ' + name
      pin.style.width = box.width + 'px'
      pin.style.height = box.height + 'px'
      L.DomUtil.setPosition(pin, top.add([box.x - box.dx, box.y - box.dy]))
      places.set(pin, { name, point: map.containerPointToLatLng([x, y]).wrap() })
      pins.append(pin)
    })
    canvas.dataset.detail = String(detail)
  }
  let scheduled = false
  function redraw() {
    if (scheduled) return
    scheduled = true
    requestAnimationFrame(() => {
      scheduled = false
      if (pane.isConnected) draw()
    })
  }
  file.then((data) => {
    tiles = data
    redraw()
  })
  map.on('moveend resize', redraw)
  // Pins and routes can change without the planner moving its viewport.
  if (id === 'overview')
    map.on('layeradd layerremove', ({ layer }) => {
      if (layer instanceof L.Marker || (layer instanceof L.Polyline && !(layer instanceof L.Polygon)))
        redraw()
    })
  return {
    // Resolve the mapped point, independent of which side the label was placed on.
    placeFor(target) {
      return enabled && pins.contains(target) ? places.get(target) : undefined
    },
    show(on) {
      enabled = on
      redraw()
    },
    routeMap(layer) {
      route = layer
      redraw()
    },
    replace(area = {}) {
      neighbourhood = area
      redraw()
    },
  }
}
