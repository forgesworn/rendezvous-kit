// The street map: MapLibre GL over the drawn map, from the paired service's own tiles.
// It draws only with the person's agreement, asks for squares only from the paired
// service with its key, and while following reads only the corridor fetched at Start.
// The library loads when first needed, so launching sends and loads nothing for it.
import { markers, placeholders, styles } from './style.js'

const SETTING = 'navigation-street-map-v1'
export const credit = '© OpenStreetMap contributors'

/** Whether this browser can draw it: WebGL 2 through a canvas never added to the page. */
export function drawable() {
  try {
    return !!document.createElement('canvas').getContext('webgl2')
  } catch {
    return false
  }
}

/** The service the person agreed to a street map for, or null. Never a refusal. */
export function remembered(storage = globalThis.localStorage) {
  try {
    return JSON.parse(storage.getItem(SETTING))?.host ?? null
  } catch {
    return null
  }
}
export function remember(host, storage = globalThis.localStorage) {
  try {
    storage.setItem(SETTING, JSON.stringify({ host }))
  } catch {}
}
export function forgetStreet(storage = globalThis.localStorage) {
  try {
    storage.removeItem(SETTING)
  } catch {}
}

// ---------- The corridor: squares kept in the page's own store, read by the map ----------
const store = { name: 'navigation-street', table: 'corridors' }
function database() {
  return new Promise((done, fail) => {
    const open = indexedDB.open(store.name, 1)
    open.onupgradeneeded = () => open.result.createObjectStore(store.table)
    open.onsuccess = () => done(open.result)
    open.onerror = () => fail(open.error)
  })
}
const wait = (request) => new Promise((done, fail) => ((request.onsuccess = () => done(request.result)), (request.onerror = () => fail(request.error))))
async function inStore(mode, use) {
  const db = await database()
  try {
    const table = db.transaction(store.table, mode)
    const out = await use(table.objectStore(store.table))
    return out
  } finally {
    db.close()
  }
}
/** How far along the route, in metres, the corridor's squares reach at zoom 14: where a capped fetch stopped. */
export async function coveredMetres(path) {
  const keys = new Set(await inStore('readonly', (s) => wait(s.getAllKeys())))
  const n = 2 ** 14
  let metres = 0
  for (let i = 1; i < path.length; i++) {
    const [lat, lon] = path[i]
    const x = Math.floor(((lon + 180) / 360) * n)
    const y = Math.floor(((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n)
    if (!keys.has('14/' + x + '/' + y)) break
    const [la, lo] = path[i - 1]
    metres += Math.hypot((lat - la) * 111320, (lon - lo) * 111320 * Math.cos((lat * Math.PI) / 180))
  }
  return metres
}
export const clearCorridor = () => inStore('readwrite', (s) => wait(s.clear()))
export const hasCorridor = () => inStore('readonly', (s) => wait(s.get('done'))).then((v) => v === true, () => false)

/**
 * Fetch the squares along a route, once, in batches of at most 128, one level after another, and keep
 * them in the store. A failed batch ends it; nothing is retried. `fetchBatch(zoom, tiles)` returns the
 * records as the service writes them, already gunzipped.
 */
export async function fetchCorridor({ squares, fetchBatch, budget = 48 << 20, cancelled = () => false }) {
  await clearCorridor()
  let written = 0
  let stopped = false
  const groups = []
  for (const [z, x, y] of squares) {
    const last = groups.at(-1)
    if (last && last.z === z && last.tiles.length < 128) last.tiles.push([x, y])
    else groups.push({ z, tiles: [[x, y]] })
  }
  for (const { z, tiles } of groups) {
    if (cancelled()) return { failed: true, written }
    if (stopped) break
    let records
    try {
      records = await fetchBatch(z, tiles)
    } catch {
      await clearCorridor()
      return { failed: true, written }
    }
    const view = new DataView(records.buffer, records.byteOffset, records.byteLength)
    const puts = []
    for (let at = 0; at + 8 <= records.length; ) {
      const x = view.getUint16(at)
      const y = view.getUint16(at + 2)
      const size = view.getUint32(at + 4)
      if (at + 8 + size > records.length) {
        await clearCorridor()
        return { failed: true, written }
      }
      if (written + size > budget) {
        stopped = true
        break
      }
      puts.push([z + '/' + x + '/' + y, records.slice(at + 8, at + 8 + size)])
      written += size
      at += 8 + size
    }
    await inStore('readwrite', (s) => Promise.all(puts.map(([k, v]) => wait(s.put(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength), k)))))
  }
  await inStore('readwrite', (s) => wait(s.put(true, 'done')))
  return { failed: false, written, stopped }
}

// ---------- The library ----------
let library
/** Load the map library once, from this origin. */
export function loadLibrary() {
  library ??= new Promise((done, fail) => {
    if (globalThis.maplibregl) return done(globalThis.maplibregl)
    const tag = document.createElement('script')
    tag.src = './map/maplibre.js'
    tag.onload = () => {
      globalThis.maplibregl.addProtocol('corridor', async (params) => {
        const [z, x, y] = new URL(params.url).pathname.replace(/^\/+/, '').split('/').slice(-3)
        const data = await inStore('readonly', (s) => wait(s.get(z + '/' + x + '/' + y)))
        return { data: data ?? new ArrayBuffer(0) }
      })
      done(globalThis.maplibregl)
    }
    tag.onerror = () => fail(Error('The map library did not load.'))
    document.head.append(tag)
  })
  return library
}

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches
const darkMode = () => matchMedia('(prefers-color-scheme: dark)').matches

/** A marker picture from its path on the 24 grid: the shape in its colour, its bar and dot in white. */
function picture(kind, colour) {
  const size = 48
  const canvas = new OffscreenCanvas(size, size)
  const g = canvas.getContext('2d')
  g.scale(size / 24, size / 24)
  const shape = markers[kind]
  g.fillStyle = colour
  g.fill(new Path2D(shape.path))
  g.strokeStyle = '#fff'
  g.lineWidth = 1.5
  g.stroke(new Path2D(shape.path))
  g.fillStyle = '#fff'
  for (const extra of ['bar', 'dot']) if (shape[extra]) g.fill(new Path2D(shape[extra]))
  return g.getImageData(0, 0, size, size)
}

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim()

/** The style for the light or night map, glyphs from this origin and tiles from `tiles`. */
export function styleFor(night, tiles) {
  const glyphs = new URL('./map/glyphs/', location.href).href + '{range}.pbf?face={fontstack}'
  const fill = (node) =>
    node === placeholders.textScale ? 1 : typeof node === 'string' ? node.replace(placeholders.glyphs, glyphs) : Array.isArray(node) ? node.map(fill) : node && typeof node === 'object' ? Object.fromEntries(Object.entries(node).map(([k, v]) => [k, fill(v)])) : node
  const style = fill(styles[night ? 'night' : 'day'])
  style.sources.street.tiles = [tiles]
  return style
}

const geometry = {
  point: (p) => ({ type: 'Point', coordinates: [p.lon, p.lat] }),
  line: (path) => ({ type: 'LineString', coordinates: path.map(([lat, lon]) => [lon, lat]) }),
}
const feature = (geometry, properties) => ({ type: 'Feature', geometry, properties })

/** The route lines and marks of a drawing as the style's two GeoJSON sources. */
export function layersFor({ routes = [], legs = [], stops = [], selected = 0, start, end, startStop, endStop, alerts = [], position }) {
  const lines = [
    ...routes.map((path, i) => feature(geometry.line(path), { role: i === selected ? 'main' : 'alt' })),
    ...legs.map((path) => feature(geometry.line(path), { role: 'main' })),
  ]
  const marks = []
  if (start) marks.push(feature(geometry.point(start), startStop ? { kind: 'stop', number: startStop } : { kind: 'start' }))
  if (end) marks.push(feature(geometry.point(end), endStop ? { kind: 'stop', number: endStop } : { kind: 'end' }))
  stops.forEach((p, i) => p && marks.push(feature(geometry.point(p), { kind: 'stop', number: i + 1 })))
  for (const a of alerts) {
    const [lat, lon] = a.at ?? [a.lat, a.lon]
    marks.push(feature(geometry.point({ lat, lon }), { kind: a.kind === 'works' ? 'works' : 'event', icon: a.kind === 'works' ? 'works' : 'incident' }))
  }
  if (position) marks.push(feature(geometry.point(position), { kind: 'position', away: !!position.away }))
  return { routes: { type: 'FeatureCollection', features: lines }, marks: { type: 'FeatureCollection', features: marks } }
}

/**
 * The street map's view. `parts` names the page's elements: `box` for the map, and the controls over it.
 * `service` is the paired service's base URL; `key()` its key, read when a request is made. `follow` is
 * the core's camera step. `onCaption`, `onKeyRefused` and `onFailure` tell the page what happened.
 */
export function createStreet({ parts, service, key, follow, onCaption, onKeyRefused }) {
  const counts = { refused: 0, failed: 0 }
  let map
  let template = null
  let shownNight
  let seen = false
  let data = {}
  let keyRefused = false
  let framed = null
  let paused = false
  let resumer
  let headingUp = true
  let followState
  let lastPoint
  let lastTime = 0
  let loadingTimer
  const errors = []
  const origin = new URL('./', location.href)
  const tilePath = new URL('tiles/', service).pathname

  const allowed = (url) => {
    const u = new URL(url, location.href)
    if (u.origin === origin.origin && u.pathname.startsWith(origin.pathname + 'map/glyphs/')) return 'glyph'
    if (u.origin === service.origin && u.pathname.startsWith(tilePath)) return 'tile'
    return null
  }
  const transformRequest = (url) => {
    if (url.startsWith('corridor:') || url.startsWith('blob:') || url.startsWith('data:')) return { url }
    const kind = allowed(url)
    if (!kind || keyRefused) {
      if (kind !== 'tile' || !keyRefused) counts.refused++
      return { url: 'about:blank' }
    }
    // The key goes to the service's tiles and nowhere else.
    return kind === 'tile' ? { url, headers: { Authorization: 'Bearer ' + key() }, credentials: 'omit' } : { url, credentials: 'omit' }
  }

  const caption = (text) => {
    parts.caption.textContent = text ?? ''
    parts.caption.hidden = !text
    // The credit is always there; only what changed is announced.
    parts.caption.setAttribute('aria-hidden', text === credit ? 'true' : 'false')
    if (text && text !== credit) onCaption?.(text)
  }

  const roads = () => {
    try {
      return map?.getLayer('service') ? map.queryRenderedFeatures({ layers: ['service', 'minor', 'c', 'b', 'a', 'trunk', 'mway'] }).length : 0
    } catch {
      // The style is being swapped.
      return 0
    }
  }
  const camera = () => (map ? { lat: map.getCenter().lat, lon: map.getCenter().lng, zoom: map.getZoom(), bearing: map.getBearing(), duration: lastDuration } : null)
  let lastDuration = null

  const move = (options) => {
    const duration = reducedMotion() ? 0 : (options.duration ?? 0)
    lastDuration = duration
    if (duration === 0) map.jumpTo(options)
    else map.easeTo({ ...options, duration })
  }

  function push() {
    if (!map?.isStyleLoaded()) return
    const g = layersFor(data)
    map.getSource('routes')?.setData(g.routes)
    map.getSource('marks')?.setData(g.marks)
  }

  function place(force) {
    if (!map) return
    if (data.follow && data.position && !paused) return track()
    const key = JSON.stringify([data.routes, data.legs, data.start, data.end])
    if (key === framed && !force) return
    framed = key
    const points = [...(data.routes ?? []).flat(), ...(data.legs ?? []).flat(), ...[data.start, data.end, data.position].filter(Boolean).map((p) => [p.lat, p.lon])]
    if (!points.length) return
    let [south, north, west, east] = [90, -90, 180, -180]
    for (const [lat, lon] of points) [south, north, west, east] = [Math.min(south, lat), Math.max(north, lat), Math.min(west, lon), Math.max(east, lon)]
    map.setPadding({ top: 0, bottom: 0, left: 0, right: 0 })
    if (north - south < 1e-4 && east - west < 1e-4) return move({ center: [west, south], zoom: 15 })
    map.fitBounds([[west, south], [east, north]], { padding: 40, duration: 0, animate: false })
    lastDuration = 0
  }

  function track() {
    const here = data.position
    const now = data.time || Date.now()
    let speed = 0
    let course = null
    if (lastPoint && lastTime && now > lastTime) {
      const dy = (here.lat - lastPoint.lat) * 111320
      const dx = (here.lon - lastPoint.lon) * 111320 * Math.cos((here.lat * Math.PI) / 180)
      const metres = Math.hypot(dx, dy)
      speed = metres / ((now - lastTime) / 1000)
      if (metres > 2) course = ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360
    }
    if (now !== lastTime) {
      lastPoint = { lat: here.lat, lon: here.lon }
      lastTime = now
    }
    let out
    try {
      out = follow({ now, speed, ...(course !== null && { course }), ...(data.routeBearing != null && { route: data.routeBearing }), mode: data.mode ?? 'drive', reduced: reducedMotion(), ...(followState && { state: followState }) })
    } catch {
      return
    }
    followState = out.state
    const bearing = headingUp ? out.bearing : 0
    parts.orient.hidden = false
    parts.orient.textContent = headingUp ? 'N' : 'Heading up'
    parts.orient.setAttribute('aria-label', headingUp ? 'Heading up. Switch to north up' : 'North up. Switch to heading up')
    // The position sits at 70% of the map's height in heading up and at its centre in north up.
    const h = parts.box.clientHeight || 400
    map.setPadding({ top: headingUp ? Math.round(h * 0.4) : 0, bottom: 0, left: 0, right: 0 })
    move({ center: [here.lon, here.lat], zoom: out.zoom, bearing, pitch: 0, duration: 400 })
  }

  const pause = () => {
    if (!data.follow || paused) return
    paused = true
    parts.recentre.hidden = false
    clearTimeout(resumer)
    resumer = setTimeout(resume, 15000)
  }
  function resume() {
    paused = false
    clearTimeout(resumer)
    parts.recentre.hidden = true
    place(true)
  }
  parts.recentre.addEventListener('click', resume)
  parts.orient.addEventListener('click', () => {
    headingUp = !headingUp
    try {
      localStorage.setItem('navigation-street-heading', headingUp ? 'up' : 'north')
    } catch {}
    resume()
  })
  try {
    headingUp = localStorage.getItem('navigation-street-heading') !== 'north'
  } catch {}
  addEventListener('keydown', (e) => {
    if (!map || e.target.closest?.('input, textarea, select, dialog') || e.ctrlKey || e.metaKey || e.altKey) return
    if (e.key === 'c' || e.key === 'C') resume()
    if ((e.key === 'n' || e.key === 'N') && data.follow) parts.orient.click()
  })

  async function create(wanted) {
    const gl = await loadLibrary()
    if (map) return
    template = wanted
    shownNight = darkMode()
    seen = false
    parts.box.style.opacity = '0'
    map = new gl.Map({
      container: parts.box,
      style: styleFor(shownNight, wanted),
      center: [-3.17, 51.48],
      zoom: 12,
      attributionControl: false,
      dragRotate: false,
      pitchWithRotate: false,
      maxPitch: 0,
      renderWorldCopies: false,
      keyboard: false,
      fadeDuration: reducedMotion() ? 0 : 150,
      transformRequest,
      canvasContextAttributes: { preserveDrawingBuffer: !!navigator.webdriver },
    })
    map.touchZoomRotate.disableRotation()
    map.getCanvas().tabIndex = -1
    map.getCanvasContainer().removeAttribute('tabindex')
    map.on('error', (e) => {
      errors.push(String(e.error?.message ?? e.error))
      if (e.error?.status === 401 || e.error?.status === 403) {
        keyRefused = true
        onKeyRefused?.()
      } else counts.failed++
    })
    map.on('dragstart', pause)
    map.on('zoomstart', (e) => e.originalEvent && pause())
    map.on('rotatestart', (e) => e.originalEvent && pause())
    // The drawn map shows until a road has been drawn; then the street map fades in over it.
    const arrived = () => {
      if (seen || roads() === 0) return
      seen = true
      clearTimeout(loadingTimer)
      caption(credit)
      parts.box.style.opacity = '1'
    }
    map.on('render', arrived)
    map.on('idle', () => {
      arrived()
      if (!seen && counts.failed) caption('Some of the street map did not load.')
    })
    map.on('load', () => {
      map.addImage('works', picture('works', css('--works') || '#9a6a00'))
      map.addImage('incident', picture('incident', css('--event') || '#b3261e'))
      push()
      place(true)
    })
    window.__street = navigator.webdriver ? { roads, camera, counts, errors, map: () => map, seen: () => seen, template: () => template } : undefined
  }

  return {
    /** Show, update or remove the street map: `wanted` is the tile template, or null for the drawn map alone. */
    update(next, wanted) {
      data = next ?? data
      if (!wanted) return this.remove()
      parts.box.hidden = false
      if (!map) {
        create(wanted).catch(() => this.remove())
        clearTimeout(loadingTimer)
        loadingTimer = setTimeout(() => !seen && caption(data.follow ? 'Getting the street map for this route…' : 'Loading the street map…'), 1000)
        return
      }
      if (wanted !== template || darkMode() !== shownNight) {
        template = wanted
        shownNight = darkMode()
        map.setStyle(styleFor(shownNight, wanted))
        map.once('style.load', () => {
          map.addImage('works', picture('works', css('--works') || '#9a6a00'))
          map.addImage('incident', picture('incident', css('--event') || '#b3261e'))
          push()
        })
      } else push()
      place(false)
    },
    /** Drop the map: the drawn map shows alone. */
    remove() {
      clearTimeout(loadingTimer)
      if (map) {
        map.remove()
        map = undefined
      }
      template = null
      seen = false
      framed = null
      paused = false
      parts.box.hidden = true
      parts.box.style.opacity = '0'
      parts.recentre.hidden = true
      parts.orient.hidden = true
    },
    caption,
    /** Let the next place of the key be asked for again. */
    reset() {
      keyRefused = false
      counts.failed = 0
    },
    get headingUp() {
      return headingUp
    },
    resume,
    roads,
    camera,
    counts,
    errors,
    get seen() {
      return seen
    },
  }
}
