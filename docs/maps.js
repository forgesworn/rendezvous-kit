import { distanceFromCoords } from './lib/geohash/geodesy.js'
import { installShell, forgetJourney } from './saved.js'
import { overview, streetDetail } from './overview.js'
import { prepareDirectory, namedPlaces, streetQuery, streetResults } from './lookup.js'
import { regionFor } from './regions.js'
import { savedSearch, regionCentre, regionInfo, installSearchArea, clearRegion } from './search-area.js'
import { foldName } from './map/names.js'
import { home, towns, postcode, fromPack, centreRadius } from './places.js'
import { authHeaders, connected, failure, fillService, hosted, statusKind } from './own.js'
import { mapStyle, createMapper, tileAt } from './map/index.js'
import { openArea, saveArea, savedArea, forgetArea } from './map/archive.js'

const $ = (id) => document.getElementById(id)
// Shown when something needs a service and there is none. Set by the service dialog.
let needService = () => {}
export const onNeedService = (fn) => (needService = fn)
const serviceIds = new Set(['valhalla', 'streets', 'extractor'])
export function permission(action, detail, offerWalks = false, signal) {
  if (signal?.aborted) return Promise.resolve(false)
  const filled = fillService(detail)
  // A disclosure to the service is never asked for until there is a service to disclose to.
  if (filled.uses && !connected()) {
    needService()
    return Promise.resolve(false)
  }
  detail = filled.text
  $('walk-option').hidden = !offerWalks
  $('walk-map').checked = true
  const dialog = $('consent')
  $('action').textContent = action
  $('disclosure').textContent = detail
  dialog.returnValue = 'no'
  return new Promise((resolve) => {
    const cancel = () => dialog.close('no')
    signal?.addEventListener('abort', cancel, { once: true })
    dialog.addEventListener(
      'close',
      () => {
        signal?.removeEventListener('abort', cancel)
        resolve(!signal?.aborted && dialog.returnValue === 'yes')
      },
      { once: true },
    )
    dialog.showModal()
  })
}
export function endpoint(id) {
  let url
  try {
    url = new URL($(id).value.trim())
  } catch {
    if (serviceIds.has(id) && !$(id).value.trim()) {
      needService()
      throw Error(
        hosted()
          ? 'This needs your service. Choose Your service to connect one.'
          : 'This needs a service. Run the planner on your own service to use it.',
      )
    }
    throw Error('Check the URL in Maps & offline.')
  }
  if (
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) ||
    url.username ||
    url.password ||
    url.hash
  )
    throw Error('Use an HTTPS service without credentials.')
  return url
}
export async function read(url, options = {}, timeoutMs = 15000) {
  const res = await fetch(url, {
    credentials: 'omit',
    redirect: 'error',
    ...options,
    signal: options.signal
      ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs),
  })
  if (!res.ok) {
    if (String(url).startsWith(home)) throw failure(statusKind(res.status), { status: res.status })
    throw Error('Service unavailable (' + res.status + ').')
  }
  return res
}
let renderer
function loadRenderer() {
  if (!renderer)
    renderer = new Promise((resolve, reject) => {
      const script = document.createElement('script')
      script.src = './map/maplibre.js'
      script.onload = () => resolve(window.maplibregl)
      script.onerror = () => {
        renderer = null
        reject(Error('Map renderer unavailable.'))
      }
      document.head.append(script)
    })
  return renderer
}
const vectors = () => import('./map/vector.js')
// Serve a compact town list even on static hosts without transfer compression.
async function unpack(res) {
  const bytes = new Uint8Array(await res.arrayBuffer())
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return JSON.parse(new TextDecoder().decode(bytes))
  const stream = new Response(bytes).body.pipeThrough(new DecompressionStream('gzip'))
  return new Response(stream).json()
}
export const region = read('./map/overview.json.gz')
  .then(unpack)
  .catch(() => ({}))
const cities = read('./map/cities.json.gz')
  .then(unpack)
  .catch(() => [])
const directories = new Map()
const ready = new Set()
const smaller = { venues: 'landmarks', streets: 'centres' }
const files = {
  venues: 'venues.json.gz',
  streets: 'streets.bin.gz',
  landmarks: 'landmarks.json.gz',
  centres: 'centres.bin.gz',
}
/** Fixed public files, independent of the query and viewport. */
async function searchDirectory(options, kind = 'venues') {
  if (!directories.has(kind)) {
    const url = './map/' + files[kind]
    const loading = read(url, {}, kind === 'streets' ? 120000 : kind === 'venues' ? 90000 : 30000)
      .then((res) => res.arrayBuffer())
      .then((buffer) => prepareDirectory(buffer, kind))
      .then((find) => {
        ready.add(kind)
        // Retire redundant workers once their complete index is available.
        // An interrupted small lookup will continue with the full one below.
        const subset = smaller[kind]
        if (directories.has(subset)) {
          directories.get(subset).then(
            (search) => search.close?.(),
            () => {},
          )
          directories.delete(subset)
        }
        return find
      })
      .catch(() => {
        directories.delete(kind)
        throw Error('Could not load the place list. Try again or use a saved map.')
      })
    directories.set(kind, loading)
  }
  return (await directories.get(kind))(options)
}

// Cache the same public bytes for everyone. No query, point or search history
// is part of the URL, cache key or stored value.
const numbersKey = 'rendezvous-numbers:' + new URL('./', import.meta.url).href
const numbersUrl = home + 'search/20261212/numbers.bin.gz'
let numberIndex, numberJob
async function numberFile(allowDownload) {
  const active = numberJob
  let stored
  try {
    if (await globalThis.caches?.has(numbersKey)) {
      const cache = await caches.open(numbersKey)
      stored = await cache.match(numbersUrl)
    }
  } catch {
    // Some private browsing sessions disable Cache Storage.
  }
  if (!stored && !allowDownload) return null
  const res =
    stored ??
    (await read(
      numbersUrl,
      { cache: 'no-store', referrerPolicy: 'no-referrer', signal: active.signal },
      180000,
    ))
  const bytes = await res.arrayBuffer()
  active.signal.throwIfAborted()
  const copy = !stored ? new Response(bytes) : null
  let index
  try {
    index = await prepareDirectory(bytes, 'numbers')
  } catch (error) {
    if (stored) await caches.delete(numbersKey).catch(() => {})
    throw error
  }
  if (copy && !active.signal.aborted) {
    try {
      const cache = await globalThis.caches?.open(numbersKey)
      await cache?.put(numbersUrl, copy)
    } catch {
      // The open index remains usable in this tab without persistent storage.
    }
  }
  if (active.signal.aborted) {
    index.close?.()
    active.signal.throwIfAborted()
  }
  return index
}
async function numbers(allowDownload) {
  if (!numberIndex) {
    numberJob = new AbortController()
    const job = numberJob
    numberIndex = numberFile(allowDownload).then(
      (value) => {
        if (!value && numberJob === job) numberIndex = null
        return value
      },
      (error) => {
        if (numberJob === job) numberIndex = null
        throw error
      },
    )
  }
  return numberIndex
}
async function forgetNumbers() {
  numberJob?.abort()
  const closing = numberIndex
  numberIndex = null
  numberJob = null
  const index = await closing?.catch(() => null)
  index?.close?.()
  await globalThis.caches?.delete(numbersKey)
}

const sameName = (name, query) => name.localeCompare(query, 'en', { sensitivity: 'base' }) === 0
function combine(venues, streets, options, text) {
  if (!options) return venues
  // A park or landmark can share its full name with a road elsewhere.
  // Keep exact venue hits ahead of unqualified roads and approximate pins.
  const distance = (pin) => distanceFromCoords(options.centre.lat, options.centre.lon, pin.lat, pin.lon)
  const preferred = (venue) => {
    if (options.number || venue.stationMatch || (venue.alias && sameName(venue.alias, options.query)))
      return true
    if (!options.metres) return sameName(venue.name, text)
    // A square may be a mapped pedestrian area rather than a road.
    if (!['square', 'pedestrian_area'].includes(venue.venueType)) return false
    return sameName(venue.name, options.query) && (!streets.length || distance(venue) <= distance(streets[0]))
  }
  return [...venues.filter(preferred), ...streets, ...venues.filter((p) => !preferred(p))]
}

function exactPlaces(rows, text, near) {
  return namedPlaces(
    rows,
    async (args) => {
      const hits = await searchDirectory(args, ready.has('venues') ? 'venues' : 'landmarks')
      const key = foldName(args.query)
      return hits.filter((p) => p.stationMatch || foldName(p.alias ?? p.name) === key)
    },
    text,
    near,
  )
}

// A smaller file can prove an exact match, never the absence of one. For
// roads, only consider the radius with complete coverage around a named town.
async function firstMatches(rows, text, near, options, hasLocality, current) {
  const venuesReady = ready.has('venues')
  const streetReady = ready.has('streets')
  if (venuesReady && (streetReady || !options?.metres)) return []
  const places = exactPlaces(rows, text, near)
  const radius = options?.metres && centreRadius(rows, options.centre)
  const roads = async () => {
    const pins = await searchDirectory(
      { ...options, metres: radius, exactOnly: true },
      ready.has('streets') ? 'streets' : 'centres',
    )
    return streetResults(rows, options, pins)
  }
  if (options?.likely) {
    if (!radius) return places
    const [venues, streets] = await Promise.all([places, roads()])
    if (
      !streets.length &&
      !venues.some(
        (v) =>
          ['square', 'pedestrian_area'].includes(v.venueType) &&
          distanceFromCoords(options.centre.lat, options.centre.lon, v.lat, v.lon) <= radius,
      )
    )
      return []
    return combine(venues, streets, options, text)
  }
  const venues = await places
  if (!radius || hasLocality || !current()) return venues
  // A shortened venue name can also be the exact street name. Keep the
  // street choice consistent with the full directory and saved areas.
  if (
    /^the\s+/i.test(options.query) &&
    venues.length &&
    sameName(venues[0].name, options.query.replace(/^the\s+/i, ''))
  ) {
    return combine(venues, await roads().catch(() => []), options, text)
  }
  if (venues.length) return venues
  return roads()
}

// The saved area covers a whole 25 km search around every town inside it.
// Unqualified input can also offer street prefixes as the user types.
async function inRegion(area, rows, text, near, options) {
  if (!options && text.includes(',')) return
  const centre = options?.centre ?? near
  if (centre && regionFor(centre) !== area.id) return
  const hasTown = !!options?.metres
  const ranked = options && !centre ? { ...options, centre: regionCentre(rows, area.id) } : options
  const search = async (args) => {
    if (args.metres && regionFor(args.centre) !== area.id) throw Error('Outside saved area')
    return area.venues(args)
  }
  const numbered = options?.number ? streetResults(rows, options, await area.numbers(ranked)) : []
  const [venues, pins] = numbered.length
    ? [[], []]
    : await Promise.all([namedPlaces(rows, search, text, near), options ? area.streets(ranked) : []])
  const roads = pins.length ? streetResults(rows, options, pins) : []
  const items = numbered.length ? numbered : combine(venues, roads, options, text)
  return { items, missing: !!options?.number && !numbered.length, regional: true, more: !hasTown }
}

/** Merge venue and street results without sending text to a geocoder. */
export async function localMatches(
  text,
  near,
  hasLocality,
  allowDownload = false,
  { all = false, current = () => true } = {},
) {
  const rows = await cities
  const options = streetQuery(rows, text, near)
  if (!all && !allowDownload) {
    const area = await savedSearch()
    if (!current()) return { items: [] }
    if (area) {
      const result = await inRegion(area, rows, text, near, options).catch(() => null)
      if (result) return result
    }
  }
  const index = options?.number ? await numbers(allowDownload) : null
  const numbered = index ? streetResults(rows, options, await index(options)) : []
  const offer = !!options?.number && !index
  const missing = !!index && !numbered.length
  if (!current()) return { items: [] }
  let streetUnavailable = false
  if (!all) {
    if (offer || numbered.length)
      return {
        items: numbered,
        offer,
        more: true,
        region: offer && options.metres ? regionInfo(rows, options.centre) : null,
      }
    const items = await firstMatches(rows, text, near, options, hasLocality, current).catch(() => [])
    if (items.length) return { items, missing, more: true }
    // Let a subsequent keystroke cancel a cold full-directory lookup.
    if ((!ready.has('venues') || (options?.likely && !ready.has('streets'))) && current())
      await new Promise((resolve) => setTimeout(resolve, 400))
    if (!current()) return { items: [] }
    // Outside the smaller radius, an exact road can still be shown before
    // loading every venue. The landmark list includes all named squares.
    if (options?.metres && options.likely && ready.has('landmarks') && !ready.has('venues')) {
      const pins = await searchDirectory({ ...options, exactOnly: true }, 'streets').catch(() => null)
      if (!current()) return { items: [] }
      streetUnavailable = !pins
      if (pins?.length && !ready.has('venues')) {
        const venues = await exactPlaces(rows, text, near).catch(() => null)
        if (venues)
          return {
            items: combine(venues, streetResults(rows, options, pins), options, text),
            missing,
            more: true,
          }
      }
    }
  }
  const places = localNames(text, near).catch(() => null)
  const useStreet =
    options &&
    (options.likely ||
      (!hasLocality &&
        (options.metres
          ? !(await places)?.some(
              (venue) => venue.stationMatch || sameName(venue.alias ?? venue.name, options.query),
            )
          : directories.has('streets') && !(await places)?.length)))
  if (!useStreet || !current()) {
    const venues = await places
    return { items: venues ?? [], unavailable: !venues }
  }
  const [pins, venues] = await Promise.all([
    streetUnavailable ? null : searchDirectory(options, 'streets').catch(() => null),
    places,
  ])
  const streets = streetResults(rows, options, pins ?? [])
  return {
    items: [...numbered, ...combine(venues ?? [], streets, options, text)],
    offer,
    missing,
    unavailable: all ? !pins || !venues : !pins && !numbered.length && !venues?.length,
  }
}
export async function localVenues(centre, types, metres, signal) {
  signal.throwIfAborted()
  const area = await savedSearch()
  signal.throwIfAborted()
  const find = area && metres <= 25000 && regionFor(centre) === area.id ? area.venues : searchDirectory
  const found = await find({ centre, types, metres })
  signal.throwIfAborted()
  return found
}
// A route can cross saved area boundaries. Use the fixed nationwide file.
/** Find stops along a selected leg without sending its shape or filters. */
export const placesAlong = (options) => searchDirectory(options)
export async function localNames(query, near) {
  return namedPlaces(await cities, searchDirectory, query, near)
}
export async function localSearch(query) {
  return towns(await cities, query)
}
export async function address(query, signal) {
  if (!$('photon').value.trim()) {
    const area = postcode(query)
    if (!area) return []
    const rows = await unpack(await read(home + 'postal/' + area + '.json.gz', { signal }))
    return fromPack(rows, query)
  }
  const url = endpoint('photon')
  url.searchParams.set('q', query)
  url.searchParams.set('limit', '6')
  const data = await (await read(url, { signal })).json()
  return data.features.slice(0, 6).flatMap((f) => {
    const [lon, lat] = f.geometry?.coordinates || []
    const { name, housenumber, street, city, postcode, country, state, county } = f.properties || {}
    const label = [
      ...new Set(
        [
          name,
          [housenumber, street].filter(Boolean).join(' '),
          city,
          county,
          state,
          postcode,
          country,
        ].filter(Boolean),
      ),
    ].join(', ')
    return Number.isFinite(lat) &&
      Number.isFinite(lon) &&
      Math.abs(lat) <= 90 &&
      Math.abs(lon) <= 180 &&
      label
      ? [{ lat, lon, name: label }]
      : []
  })
}
const mapper = read('./map/tiles.wasm')
  .then((res) => res.arrayBuffer())
  .then(createMapper)
  .catch(() => ({ tileAt }))
// Reuse a single bounded neighbourhood for venue searches. No remote fallback
// for an offline archive. Tiles are decoded in memory and never prefetched.
export async function nearby(point, types, area, signal) {
  // Pin the selected source before any asynchronous work.
  const source = area ? null : endpoint('streets')
  const owned = source?.href === home + 'map.json'
  const options = { signal, referrerPolicy: 'no-referrer', cache: 'no-store' }
  const { Pbf, VectorTile } = await vectors()
  let template
  if (source) {
    const { tiles } = await (await read(source, options)).json()
    template = tiles[0]
    if (new URL(template).origin !== source.origin) throw Error('Use a same-origin tile source.')
  }
  const z = area ? Math.min(15, area.header.maxZoom) : owned ? 15 : 14,
    n = 2 ** z
  const [cx, cy] = (await mapper).tileAt(point.lat, point.lon, z)
  const places = new Map()
  const detail = {}
  let loaded = 0
  const offsets = [
    [0, 0],
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
    [1, 1],
    [-1, -1],
    [-1, 1],
    [1, -1],
  ]
  // Preserve the scan order even when tile downloads finish out of order.
  async function fetchTile([dx, dy]) {
    signal.throwIfAborted()
    const x = (cx + dx + n) % n,
      y = cy + dy
    if (y < 0 || y >= n) return
    let bytes
    if (area) bytes = (await area.archive.getZxy(z, x, y, signal))?.data
    else {
      const url = template.replace('{z}', z).replace('{x}', x).replace('{y}', y)
      try {
        if (new URL(url).origin !== source.origin) throw Error('Tile source changed')
        bytes = await (await read(url, options)).arrayBuffer()
      } catch {
        signal.throwIfAborted()
        return
      }
    }
    if (bytes?.byteLength) return { x, y, bytes }
  }
  const batch = owned ? 3 : 1
  for (let start = 0; start < offsets.length; start += batch) {
    const chunk = await Promise.all(offsets.slice(start, start + batch).map(fetchTile))
    for (const entry of chunk) {
      signal.throwIfAborted()
      if (!entry) continue
      const { x, y, bytes } = entry
      loaded++
      const { layers } = new VectorTile(new Pbf(new Uint8Array(bytes)))
      if (owned || (area && !types.length && z === 15)) {
        detail[[z, x, y].join('/')] = streetDetail(layers, z)
      }
      if (!types.length) continue
      const layer = layers.pois || layers.poi
      if (!layer) continue
      for (let i = 0; i < layer.length; i++) {
        const f = layer.feature(i),
          p = f.properties
        const name = p.name || p['name:en']
        const type = [p.kind, p.kind_detail, p.subclass, p.class].find((t) => types.includes(t))
        if (f.type !== 1 || !type || typeof name !== 'string') continue
        const [lon, lat] = f.toGeoJSON(x, y, z).geometry.coordinates
        if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180)
          continue
        places.set(name + lon.toFixed(4) + ',' + lat.toFixed(4), {
          name: name.slice(0, 100),
          venueType: type,
          lat,
          lon,
        })
      }
    }
  }
  if (!loaded)
    throw Error(
      area
        ? 'Outside this archive. Load a map for the meeting area.'
        : 'Map tiles unavailable. Try again later or pin a place.',
    )
  return { places: [...places.values()], detail }
}
export function installMap(map) {
  let background,
    archive,
    file,
    gl,
    serial = 0,
    night = false,
    online = false
  const backdrop = overview(map, region, () => night)
  const labels = L.layerGroup()
  map.createPane('localities').style.zIndex = '170'
  map.getPane('localities').style.pointerEvents = 'none'
  L.control.scale({ position: 'bottomright', imperial: false, maxWidth: 80 }).addTo(map)
  const frame = $('basemap')
  const message = (text) => ($('stored').textContent = text)
  const streets = (enabled) => $('tiles').setAttribute('aria-pressed', String(enabled))
  const note = (text) => ($('map-note').textContent = text)
  map.createPane('land').style.zIndex = '150'
  map.getPane('land').style.pointerEvents = 'none'
  const landStyle = () => ({
    color: night ? '#486353' : '#adc5a9',
    weight: 1,
    fillColor: night ? '#203828' : '#f6edd7',
    fillOpacity: 1,
  })
  const land = read('./map/land.json')
    .then((res) => res.json())
    .catch(() => null)
  const redraw = async () => {
    const rows = await cities
    labels.clearLayers()
    if (gl) return
    const bounds = map.getBounds(),
      taken = []
    // Reserve room for the traveller and venue pins on the same map.
    const pins = []
    map.eachLayer((layer) => {
      if (!(layer instanceof L.Marker) || !layer.options.interactive || layer.getElement()?.hidden) return
      pins.push(map.latLngToContainerPoint(layer.getLatLng()))
    })
    const middle = map.getCenter().lng
    for (const [name, , lat, longitude] of rows) {
      if (lat < bounds.getSouth() || lat > bounds.getNorth()) continue
      const lon = longitude + 360 * Math.round((middle - longitude) / 360)
      if (lon < bounds.getWest() || lon > bounds.getEast()) continue
      const p = map.latLngToContainerPoint([lat, lon])
      const right = p.x + 18 + name.length * 7.5
      if (right > map.getSize().x || p.y < 48 || p.y > map.getSize().y - 60) continue
      if (pins.some((q) => q.x > p.x - 23 && q.x < right + 20 && Math.abs(q.y - p.y - 8) < 30)) continue
      if (
        taken.some(
          (q) =>
            (q.x < right && p.x < q.right && Math.abs(q.y - p.y) < 36) ||
            (q.name === name && Math.hypot(p.x - q.x, p.y - q.y) < 360),
        )
      )
        continue
      const tag = document.createElement('span')
      tag.textContent = name
      const icon = L.divIcon({ className: 'town', iconSize: [1, 1], html: tag })
      L.marker([lat, lon], { icon, interactive: false, pane: 'localities', keyboard: false }).addTo(labels)
      taken.push({ x: p.x, y: p.y, right, name })
      if (taken.length >= 38) break
    }
  }
  function world() {
    backdrop.show(true)
    labels.addTo(map)
    if (background) background.setStyle(landStyle()).addTo(map)
    redraw()
  }
  land.then((data) => {
    if (!data) return
    background = L.geoJSON(data, { interactive: false, style: landStyle, pane: 'land' })
    if (!gl) world()
  })
  function sync() {
    if (!gl) return
    const { lat, lng } = map.getCenter()
    gl.jumpTo({ center: [lng, lat], zoom: Math.max(0, map.getZoom() - 1) })
  }
  map
    .on('move', sync)
    .on('moveend', redraw)
    .on('resize', () => {
      gl?.resize()
      sync()
    })
  function close() {
    serial++
    delete frame.dataset.ready
    gl?.remove()
    gl = null
    file = null
    if (archive) $('radius').value = '2000'
    archive = null
    $('radius').dispatchEvent(new Event('input'))
    online = false
    streets(false)
    $('mode-label').textContent = 'On this device'
    $('desk').classList.remove('has-vector')
    backdrop.replace()
    $('provider-credit').hidden = true
    world()
    note('Local map · Towns worldwide and selected roads in Britain and Ireland.')
  }
  async function show(blob, focus = true) {
    close()
    const mine = serial
    const [lib, tools] = await Promise.all([loadRenderer(), vectors()])
    if (mine !== serial) return
    const source = blob ? await openArea(blob, tools) : null
    if (mine !== serial) return
    if (source) {
      lib.removeProtocol('pmtiles')
      const protocol = new tools.Protocol()
      protocol.add(source.archive)
      lib.addProtocol('pmtiles', protocol.tile)
      archive = source
      $('radius').value = '0'
      $('radius').dispatchEvent(new Event('input'))
      file = blob
      const h = source.header
      if (focus)
        map.fitBounds(
          [
            [h.minLat, h.minLon],
            [h.maxLat, h.maxLon],
          ],
          { animate: false, maxZoom: 15 },
        )
    }
    const url = source ? '' : endpoint('streets').href
    const owned = url === home + 'map.json'
    const style = mapStyle(
      source || owned ? 'archive' : 'web',
      night ? 'night' : 'day',
      new URL('map/glyphs/', location.href).href + '{fontstack}/{range}.pbf',
      url,
    )
    if (owned) style.sources.base.url = url
    const { lng, lat } = map.getCenter()
    const view = new lib.Map({
      container: frame,
      interactive: false,
      style,
      center: [lng, lat],
      zoom: Math.max(0, map.getZoom() - 1),
      attributionControl: false,
      fadeDuration: 0,
      renderWorldCopies: true,
      transformRequest: (resource) => {
        if (resource.startsWith('pmtiles://local.pmtiles')) return { url: resource }
        if (resource.startsWith(new URL('map/glyphs/', location.href).href))
          return { url: resource.replace(/Noto(?:%20| )Sans(?:%20| )Regular\//, '') }
        if (!source && new URL(resource).origin === new URL(url).origin)
          return { url: resource, credentials: 'omit', headers: authHeaders(resource) }
        throw Error('Unexpected map origin')
      },
    })
    gl = view
    online = !source
    backdrop.show(false)
    labels.remove()
    background?.remove()
    $('desk').classList.add('has-vector')
    $('mode-label').textContent = source ? 'Offline streets' : 'Live streets'
    $('credits').hidden = false
    $('provider-credit').hidden = !!source || owned
    streets(true)
    sync()
    note(
      source
        ? 'Local vector archive · Street and place coverage is limited to the saved area.'
        : owned
          ? 'Your service streets · Great Britain and Ireland · Turn Streets off to stop sharing the view.'
          : 'Street tiles from ' + new URL(url).host + ' · Turn Streets off to stop sharing the view.',
    )
    view.on('error', (e) => {
      if (view !== gl || String(e.error).includes('glyph')) return
      note('Some street details are unavailable. You can still use the pins.')
    })
    view.on('idle', () => {
      if (view === gl) frame.dataset.ready = String(mine)
    })
    return true
  }
  installSearchArea(cities, permission)
  $('settings').onclick = () => $('options').showModal()
  $('private').onclick = () => {
    close()
    $('options').close()
  }
  $('tiles').onclick = async () => {
    if (gl) {
      close()
      return
    }
    try {
      const host = endpoint('streets').host
      if (
        !(await permission(
          'Show live streets?',
          host +
            ' will see your IP and the areas you view, including when you move people. Turn Streets off to stop. Use Maps & offline for saved areas.',
        ))
      )
        return
      await show()
    } catch {
      close()
      note('Unable to load streets. Check the service and WebGL support.')
    }
  }
  $('night').onclick = async () => {
    night = !night
    $('desk').classList.toggle('night', night)
    $('night').setAttribute('aria-pressed', String(night))
    if (gl) {
      try {
        await show(file, false)
      } catch {
        close()
      }
    } else world()
  }
  async function showFile(blob) {
    if (!blob) throw Error('No saved map yet.')
    let loaded
    try {
      loaded = await show(blob)
    } catch (e) {
      close()
      throw e
    }
    if (loaded) {
      message('Loaded ' + (blob.size / 1e6).toFixed(1) + ' MB. Choose Save offline to keep it.')
      $('options').close()
    }
  }
  const run = (fn) => async () => {
    try {
      message('Working…')
      await fn()
    } catch (e) {
      message(e.message || 'Map unavailable. Try another file.')
    }
  }
  $('town').onclick = run(async () => showFile(await (await read('map/harrogate.pmtiles')).blob()))
  $('archive').onchange = run(async () => {
    const blob = $('archive').files[0]
    $('archive').value = ''
    await showFile(blob)
  })
  $('save').onclick = run(async () => {
    if (!file) throw Error('First load a local map or the Harrogate archive.')
    const blob = file
    await installShell()
    await saveArea(blob)
    message('Saved the planner and map. Reopen this address and choose Open saved.')
  })
  $('load').onclick = run(async () => showFile(await savedArea()))
  $('forget-numbers').onclick = run(async () => {
    await Promise.all([forgetNumbers(), clearRegion()])
    message('Deleted the house number file and search area.')
  })
  $('forget').onclick = run(async () => {
    const scope = new URL('./', location.href).href
    const reg = await navigator.serviceWorker?.getRegistration(scope)
    if (reg?.scope === scope) await reg.unregister()
    for (const key of await caches.keys()) if (key.startsWith('rendezvous-shell:')) await caches.delete(key)
    await forgetJourney()
    await Promise.all([forgetNumbers(), clearRegion()])
    if (file) close()
    try {
      await forgetArea()
    } catch {
      message(
        'Deleted offline planner and saved journey. Could not verify map deletion. Check browser storage.',
      )
      return
    }
    message('Deleted offline planner, saved journey and map.')
  })
  $('extract').onclick = run(async () => {
    const b = map.getBounds()
    if (
      Math.abs(b.getEast() - b.getWest()) > 0.5 ||
      Math.abs(b.getNorth() - b.getSouth()) > 0.5 ||
      b.getWest() < -180 ||
      b.getEast() > 180
    )
      throw Error('Zoom into a smaller area on one side of the date line.')
    const url = endpoint('extractor')
    if (
      !(await permission(
        'Download this area?',
        url.host +
          ' will receive the visible map bounds and your IP. The map can then be saved for use offline.',
      ))
    )
      return message('Download cancelled.')
    const res = await read(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bbox: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()], maxzoom: 15 }),
    })
    await showFile(await res.blob())
  })
  return {
    close,
    backdrop,
    area: () => archive,
    live: () => online,
    localOnly() {
      // Cancel pending tile activation before a private map move, too.
      if (online) close()
      else serial++
    },
  }
}
