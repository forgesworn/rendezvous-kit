import { distanceFromCoords, initialBearing, unwrapLongitude } from './lib/geohash/geodesy.js'

const rad = Math.PI / 180
const views = {
  drive: { sample: 18, near: 145, far: 650, max: 17.25 },
  cycle: { sample: 9, near: 90, far: 340, max: 17.5 },
  walk: { sample: 5, near: 55, far: 190, max: 18 },
}

// Keep the rotation local to the journey. Leaflet projects the interactive
// layers and unprojects gestures. The tile canvas uses the same rotation.
function projection(angle) {
  const base = L.CRS.EPSG3857
  if (!angle) return base
  const c = Math.cos(angle),
    s = Math.sin(angle)
  const rotation = {
    angle,
    screen(x, y) {
      return L.point(c * x + s * y, c * y - s * x)
    },
    world(x, y) {
      return L.point(c * x - s * y, c * y + s * x)
    },
  }
  return {
    ...base,
    rotation,
    latLngToPoint(point, zoom) {
      const { x, y } = base.latLngToPoint(point, zoom)
      return rotation.screen(x, y)
    },
    pointToLatLng({ x, y }, zoom) {
      return base.pointToLatLng(rotation.world(x, y), zoom)
    },
  }
}

// A normal Leaflet circle measures radius along the screen x-axis. That
// collapses at a quarter turn. Web Mercator has equal local scale on both axes.
const scale = (lat) =>
  (2 * Math.PI * L.CRS.Earth.R * Math.cos(Math.min(85.051129, Math.abs(lat)) * rad)) / 256

/** Draw a small distance ring on the journey map at any rotation. */
export function metreRing(map, point, { radius, ...style }) {
  const ring = L.circleMarker(point, { ...style, metreRing: true })
  const resize = () => ring.setRadius((radius * 2 ** map.getZoom()) / scale(point[0]))
  return ring.on('add', () => {
    resize()
    map.on('zoomend', resize)
    ring.once('remove', () => map.off('zoomend', resize))
  })
}

/** Divide the route at confirmed progress. A crossing still shows the road
 * ahead on top. Only rebuild the two long pieces at block boundaries. */
export function progressLine(map) {
  const stroke = (past) =>
    L.polyline([], {
      color: past ? '#8698a2' : '#257965',
      className: past ? 'guide-past' : '',
      weight: 6,
      interactive: false,
    }).addTo(map)
  const prefix = stroke(true)
  const behind = stroke(true)
  const ahead = stroke(false)
  const suffix = stroke(false)
  let path, block
  function reset() {
    if (block === undefined) return
    prefix.setLatLngs([])
    behind.setLatLngs([])
    ahead.setLatLngs([])
    suffix.setLatLngs(path)
    block = undefined
  }
  return {
    draw(points, onward = false) {
      path = points
      if (block === undefined) suffix.setLatLngs(path)
      else reset()
      suffix.getElement()?.classList.toggle('guide-onward', onward)
    },
    reset,
    advance(match) {
      if (!match) return reset()
      const { index, point } = match
      const first = index - (index % 256)
      const end = first + 256
      if (block !== first) {
        block = first
        prefix.setLatLngs(path.slice(0, first + 1))
        suffix.setLatLngs(path.slice(end))
      }
      const onRoad = [point[0], unwrapLongitude(point[1], path[index][1])]
      behind.setLatLngs([...path.slice(first, index + 1), onRoad])
      ahead.setLatLngs([onRoad, ...path.slice(index + 1, end + 1)])
    },
  }
}

// Use accepted distance, never the direction between noisy location fixes.
// Sample both sides of the current point, staying on the approach before a turn.
function bearing(track, progress, until, span) {
  const a = track.pointAt(progress - span)
  const b = track.pointAt(progress + (until > 0 ? Math.min(span, until) : span))
  if (distanceFromCoords(...a, ...b) < 0.5) return null
  return initialBearing([a[1], a[0]], [b[1], b[0]]) * rad
}

/** Frame the road ahead without collecting a device heading or a fix history. */
export function journeyCamera(map, button) {
  const dial = button.querySelector('svg')
  const label = button.querySelector('span')
  let routeUp = true,
    course,
    view,
    horizon,
    angle = 0
  function rotate(next) {
    if (next === angle) return false
    angle = next
    map.options.crs = projection(angle)
    map.getContainer().style.setProperty('--guide-rotation', -angle + 'rad')
    dial.style.transform = 'rotate(' + -angle + 'rad)'
    return true
  }
  function north() {
    button.hidden = true
    if (!angle) return
    const centre = map.getCenter()
    rotate(0)
    map.setView(centre, map.getZoom(), { reset: true, animate: false })
  }
  return {
    north,
    clear() {
      north()
      course = undefined
    },
    toggle() {
      routeUp = !routeUp
    },
    sample(guide, update, mode, accuracy) {
      view = views[mode]
      const { track, starts } = guide
      const d = track.lengthMetres - update.remaining
      const distance = update.until || (starts[update.step + 1] ?? track.lengthMetres) - d
      const next =
        accuracy <= 25 && update.pos.offsetMetres <= 20 ? bearing(track, d, update.until, view.sample) : null
      // Dead band across north. Keep minor shape noise from swinging the view.
      if (next == null || course == null || Math.cos(next - course) < Math.cos(4 * rad)) course = next
      // Stay close while crossing the junction, then open the view gradually.
      const previous = update.until ? update.step - 1 : update.step
      const since = previous > 0 ? Math.max(0, d - starts[previous]) : Infinity
      const decision = Math.min(distance, update.lane?.until ?? Infinity)
      horizon = Math.min(view.far, view.near + since * 2, Math.max(view.near, decision + view.near * 0.4))
    },
    follow(here) {
      const active = routeUp && course != null
      button.hidden = course == null
      button.setAttribute('aria-pressed', String(active))
      button.title = active ? 'Switch to north up' : 'Switch to route up'
      label.textContent = active ? 'Route up' : 'North up'
      const reset = rotate(active ? course : 0)
      const height = map.getSize().y
      const top = document.getElementById('guide-banner').offsetHeight + 30
      const bottom = height - 84
      const y = bottom > top ? top + (bottom - top) * (active ? 0.72 : 0.5) : height / 2
      const ideal = Math.log2((scale(here[0]) * Math.max(60, y - top)) / horizon)
      const rounded = Math.abs(ideal - map.getZoom()) < 0.2 ? map.getZoom() : Math.round(ideal * 4) / 4
      const zoom = Math.min(view.max, Math.max(14.5, rounded))
      const point = map.project(here, zoom).add([0, height / 2 - y])
      map.setView(map.unproject(point, zoom), zoom, { reset, animate: false })
    },
  }
}
