import { OfflineEngine } from './lib/index.js'
import { distanceFromCoords, unwrapLongitude } from './lib/geohash/geodesy.js'
import { placeField } from './controls.js'
import { endpoint, permission } from './maps.js'
import { liveEngine } from './services.js'
import { journeyFor, prepareGuide } from './guidance.js'
import { openJourney } from './journey.js'
import { directionArrow } from './trips.js'

const $ = (id) => document.getElementById(id)
const modes = ['walk', 'cycle', 'drive']
const colours = { walk: '#177456', cycle: '#5040b5', drive: '#aa411f' }
const duration = (minutes) => {
  const n = Math.ceil(minutes)
  return n < 60 ? n + ' min' : Math.floor(n / 60) + ' h' + (n % 60 ? ' ' + (n % 60) + ' min' : '')
}
const distance = (km) => (km >= 1 ? km.toFixed(1) + ' km' : Math.round(km * 1000) + ' m')
const clock = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
})

function checkedJourney(route, from, to, mode) {
  if (
    !Number.isFinite(route.distanceKm) ||
    route.distanceKm <= 0 ||
    !Number.isFinite(route.durationMinutes) ||
    route.durationMinutes <= 0
  )
    throw Error('Invalid route')
  const journey = journeyFor(route, to.name, mode)
  prepareGuide(journey)
  const gaps = [
    distanceFromCoords(from.lat, from.lon, ...journey.path[0]),
    distanceFromCoords(to.lat, to.lon, ...journey.path.at(-1)),
  ]
  if (Math.max(...gaps) > 500) throw Error('Route too far from an endpoint')
  return {
    journey,
    gaps,
    ferry: route.legs.some((leg) => leg.ferry),
    durationMinutes: route.durationMinutes,
    distanceKm: route.distanceKm,
  }
}

/** A personal trip owns only its two endpoints, route comparisons and map layers.
 * No solo field, coordinate or route enters a group session or URL.
 */
export function directTrips(map, basemap, { enter, leave, canMeet, meet }) {
  const offline = new OfflineEngine()
  const layers = L.featureGroup()
  const fields = [$('from'), $('to')]
  const status = $('solo-status')
  const ends = [null, null]
  let active = false,
    target = 0,
    mode = 'walk',
    trips = {},
    roads = false,
    request,
    revision = 0,
    loading = false
  const boxes = fields.map((field, i) =>
    placeField(field, $(field.id + '-list'), status, {
      hint: 'Search a place or tap the map.',
      near: () =>
        ends[1 - i] ||
        (map.getZoom() >= 9 ? { lat: map.getCenter().lat, lon: map.getCenter().wrap().lng } : null),
      select: (point) => choose(i, point),
      change() {
        target = i
        boxes[1 - i].cancel()
        ends[i] = null
        invalidate()
        paint(false)
      },
    }),
  )
  fields.forEach((field, i) => {
    field.onfocus = () => {
      target = i
      boxes[1 - i].cancel()
      field.select()
    }
  })
  function invalidate() {
    revision++
    request?.abort()
    request = undefined
    trips = {}
    roads = loading = false
  }
  function choose(i, point) {
    if (!active) return
    boxes.forEach((box) => box.cancel())
    invalidate()
    ends[i] = point
    fields[i].value = point.name
    target = 1 - i
    paint()
    if (!ends[target]) fields[target].focus({ preventScroll: true })
    else $('sheet').scrollTop = 0
  }
  function pin(lat, lon, i = target) {
    choose(i, { name: lat.toFixed(5) + ', ' + lon.toFixed(5), lat, lon })
  }
  function arrive() {
    const trip = trips[mode],
      date = new Date($('solo-time').value)
    $('leave-time').textContent =
      trip && !trip.ferry && Number.isFinite(date.getTime())
        ? (roads ? 'Leave by ' : 'Approx. departure ') +
          clock.format(date.getTime() - Math.ceil(trip.durationMinutes) * 60000)
        : ''
  }
  $('solo-time').onchange = arrive
  function coords(lat, lon) {
    return [lat, unwrapLongitude(lon, ends[0]?.lon ?? lon)]
  }
  function fit() {
    const bounds = layers.getBounds()
    if (bounds?.isValid()) {
      const h = map.getSize().y
      map.fitBounds(bounds, {
        animate: false,
        maxZoom: ends.every(Boolean) ? 17 : 14,
        paddingTopLeft: [36, Math.min(76, h * 0.3)],
        paddingBottomRight: [36, Math.min(88, h * 0.32)],
      })
    } else
      map.fitBounds(
        [
          [49.6, -10.8],
          [59.4, 2],
        ],
        { animate: false, padding: [15, 16] },
      )
  }
  function draw(trip) {
    layers.clearLayers()
    const points = ends.map((p) => p && coords(p.lat, p.lon))
    if (trip) {
      const path = trip.journey ? trip.journey.path.map(([lat, lon]) => coords(lat, lon)) : points
      const colour = colours[mode]
      if (trip.journey) {
        L.polyline(path, { color: 'white', weight: 10, opacity: 0.95, interactive: false }).addTo(layers)
        for (const i of [0, 1]) {
          const snap = path[i ? path.length - 1 : 0]
          if (trip.gaps[i] > 15)
            L.polyline([points[i], snap], {
              color: colour,
              dashArray: '3 6',
              weight: 3,
              interactive: false,
            }).addTo(layers)
        }
      }
      L.polyline(path, {
        className: trip.journey ? 'solo-road' : 'solo-estimate',
        interactive: false,
        color: colour,
        weight: trip.journey ? 6 : 4,
        dashArray: trip.journey ? null : '6 8',
      }).addTo(layers)
      if (trip.journey)
        directionArrow(map, layers, path.slice(Math.floor((path.length - 2) / 2)), colour, 'turn-arrow')
    }
    points.forEach((p, i) => {
      if (!p) return
      const icon = L.divIcon({ className: 'solo-pin', iconSize: [32, 32], html: i ? 'B' : 'A' })
      const pinMarker = L.marker(p, {
        icon,
        draggable: true,
        title: ends[i].name,
        alt: i ? 'Destination' : 'Start',
      }).addTo(layers)
      pinMarker.getElement()?.classList.toggle('finish', !!i)
      pinMarker.on('dragend', () => {
        const ll = pinMarker.getLatLng().wrap()
        pin(ll.lat, ll.lng, i)
      })
      const name = document.createElement('span')
      name.textContent = ends[i].name
      pinMarker.bindTooltip(name)
    })
  }
  function paint(refit = true) {
    const ready = ends.every(Boolean)
    if (ready && !roads) for (const m of modes) trips[m] = offline.measure(...ends, m)
    const trip = trips[mode]
    const same = ready && !roads && trip.distanceKm < 0.01
    const title = mode[0].toUpperCase() + mode.slice(1)
    const note = trip ? duration(trip.durationMinutes) + ' · ' + distance(trip.distanceKm) : ''
    for (const m of modes) {
      const button = $('by-' + m)
      button.setAttribute('aria-pressed', String(m === mode))
      button.querySelector('strong').textContent = trips[m]
        ? duration(trips[m].durationMinutes)
        : roads
          ? 'Unavailable'
          : '—'
    }
    $('get-routes').hidden = !!trip?.journey
    $('get-routes').disabled = !ready || same || loading
    $('get-routes').textContent = loading
      ? 'Checking routes…'
      : roads
        ? 'Try routes again'
        : 'Compare road routes'
    $('start-trip').hidden = !trip?.journey
    $('solo-arrival').hidden = !ready || !trip || trip.ferry || same
    $('use-place').hidden = !ends[1] || !!ends[1].personal || !canMeet()
    if (!basemap.live())
      $('mode-label').textContent = loading
        ? 'Checking routes…'
        : roads
          ? 'Road routes loaded'
          : basemap.area()
            ? 'Offline streets'
            : 'On this device'
    $('solo-key').textContent = !ready
      ? target
        ? 'Choose a destination'
        : 'Choose a starting point'
      : !trip
        ? title + ' unavailable'
        : (roads ? title : 'Direct estimate') + ' · ' + note
    status.textContent = !ready
      ? 'Choose two places or tap the map.'
      : same
        ? 'Choose two different points.'
        : !roads
          ? 'Straight-line estimates · Roads and barriers excluded.'
          : !trip
            ? 'No route for this mode. Choose another or try again.'
            : 'Road route · ' + distance(trip.distanceKm) + ' · No live traffic.'
    if (trip?.ferry) status.textContent += ' Includes a ferry. Check sailings and fares.'
    if (trip?.gaps?.some((d) => d > 15))
      status.textContent += ' Dotted gaps to the road are unrouted. Check access.'
    arrive()
    draw(trip)
    if (refit) fit()
  }
  for (const m of modes)
    $('by-' + m).onclick = () => {
      mode = m
      paint()
    }
  $('reverse').onclick = () => {
    boxes.forEach((b) => b.cancel())
    invalidate()
    ends.reverse()
    const values = fields.map((f) => f.value).reverse()
    fields.forEach((f, i) => (f.value = values[i]))
    target = ends[0] ? 1 : 0
    paint()
  }
  function reset() {
    invalidate()
    boxes.forEach((b) => b.reset())
    ends.fill(null)
    target = 0
    mode = 'walk'
    $('solo-time').value = ''
    $('leave-time').textContent = ''
    layers.clearLayers()
  }
  $('solo-clear').onclick = () => {
    reset()
    paint()
    fields[0].focus({ preventScroll: true })
  }
  $('solo-here').onclick = async () => {
    if (!navigator.geolocation) {
      status.textContent = 'Location unavailable. Choose a place.'
      return
    }
    if (loading) return
    boxes.forEach((box) => box.cancel())
    const ticket = ++revision
    if (
      !(await permission(
        'Use your location?',
        'Your browser may use positioning services. We turn off live streets first. Your position stays in this tab unless you choose to share it for routes or map detail.',
      ))
    )
      return
    if (!active || ticket !== revision) return
    basemap.localOnly()
    status.textContent = 'Getting your location…'
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        if (!active || ticket !== revision) return
        basemap.localOnly()
        choose(0, { name: 'My location', lat: coords.latitude, lon: coords.longitude, personal: true })
      },
      () => {
        if (active && ticket === revision) status.textContent = 'Location unavailable. Choose a place.'
      },
      { timeout: 10000 },
    )
  }
  $('get-routes').onclick = async () => {
    if (!ends.every(Boolean) || loading) return
    let token = revision
    try {
      const url = endpoint('valhalla')
      if (
        !(await permission(
          'Compare road routes?',
          url.host +
            ' will receive both coordinates and your IP to calculate walking, cycling and driving routes. Three requests. No search text or group details.',
        ))
      )
        return
      if (!active || token !== revision) return
      const service = liveEngine(url, null)
      request = new AbortController()
      const { signal } = request
      revision++
      token = revision
      loading = true
      paint(false)
      status.textContent = 'Comparing road routes…'
      const [from, to] = ends
      const answers = await Promise.all(
        modes.map(async (m) => {
          try {
            const route = await service.computeRoute(from, to, m, signal)
            signal.throwIfAborted()
            return [m, checkedJourney(route, from, to, m)]
          } catch {
            return null
          }
        }),
      )
      if (!active || token !== revision || signal.aborted) return
      loading = false
      const found = answers.filter(Boolean)
      if (!found.length) {
        paint(false)
        status.textContent = roads
          ? 'Could not refresh routes. Choose a previously checked mode.'
          : 'Road routes unavailable. Times are straight-line estimates. ForgeSworn routing covers the UK.'
        return
      }
      trips = Object.fromEntries(found)
      roads = true
      if (!trips[mode]) mode = found[0][0]
      paint()
    } catch (error) {
      if (token !== revision) return
      loading = false
      paint(false)
      status.textContent = error.message
    }
  }
  $('start-trip').onclick = () => {
    if (trips[mode]?.journey) openJourney(trips[mode].journey, basemap.area())
  }
  $('use-place').onclick = () => {
    const point = ends[1]
    if (!point || point.personal || !canMeet()) return
    close()
    meet(point)
  }
  function open() {
    if (active) return
    active = true
    basemap.localOnly()
    enter()
    layers.addTo(map)
    $('solo').hidden = $('solo-key').hidden = false
    $('sheet').scrollTop = 0
    paint()
  }
  function close() {
    if (!active) return
    active = false
    reset()
    layers.remove()
    $('mode-label').textContent = basemap.area() ? 'Offline streets' : 'On this device'
    basemap.localOnly()
    $('solo').hidden = $('solo-key').hidden = true
    leave()
  }
  return {
    open,
    close,
    pin,
    fit,
    active: () => active,
    local() {
      invalidate()
      paint(false)
    },
  }
}
