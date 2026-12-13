import { permission, nearby, region } from './maps.js'
import { overview } from './overview.js'
import { directionArrow } from './trips.js'
import { prepareGuide } from './guidance.js'
import { readJourney, saveJourney, forgetJourney } from './saved.js'
import { tileAt } from './map/index.js'
import { unwrapLongitude } from './lib/geohash/geodesy.js'

const $ = (id) => document.getElementById(id)
const distance = (m) => (m >= 1000 ? (m / 1000).toFixed(1) + ' km' : Math.round(m) + ' m')
const modes = { walk: 'Walk', drive: 'Drive', cycle: 'Cycle' }
const buttonIds = [
  'guide-start',
  'guide-stop',
  'guide-prev',
  'guide-next',
  'guide-centre',
  'guide-fit',
  'guide-save',
  'guide-close',
]
/** Open or discard a previously saved journey. Never start tracking on restore. */
export function savedJourneys(basemap) {
  const report = (text) => ($('journey-message').textContent = text)
  $('open-journey').onclick = async () => {
    try {
      const journey = await readJourney()
      if (!$('options').open) return
      openJourney(journey, basemap.area())
      $('options').close()
      report('')
    } catch {
      report('No usable journey saved. Open a road journey and choose Save offline.')
    }
  }
  $('forget-journey').onclick = async () => {
    try {
      await forgetJourney()
      report('Deleted the saved journey.')
    } catch {
      report('Could not remove the saved journey. Check browser storage.')
    }
  }
}

// Only a loaded FileSource can supply street detail here. Never pan the group
// map or any networked tile source to the position reported by the device.
function localMap(map, area, signal) {
  const layer = overview(map, region, () => $('desk').classList.contains('night'), 'guide-overview')
  if (!area?.archive || area.header.maxZoom < 15) return
  let key, active
  const paint = async () => {
    if (signal.aborted || map.getZoom() < 14) return
    const { lat, lng } = map.getCenter().wrap()
    const next = tileAt(lat, lng, 15).join('/')
    if (next === key) return
    key = next
    active?.abort()
    active = new AbortController()
    const request = AbortSignal.any([active.signal, signal])
    try {
      const { detail } = await nearby({ lat, lon: lng }, [], area, request)
      if (!request.aborted) layer.replace(detail)
    } catch {
      if (!request.aborted) layer.replace()
    }
  }
  map.on('moveend', paint)
}

// Derive text only from the returned route. Don't request labels for the live viewport.
function streetLabels(map, shape, steps, arrows) {
  const anchors = []
  const labels = L.layerGroup().addTo(map)
  for (let i = 0; i + 1 < steps.length; i++) {
    const { street, index } = steps[i]
    if (!street) continue
    const part = shape.slice(index, steps[i + 1].index + 1)
    if (part.length >= 2) anchors.push({ street, point: L.polyline(part).getBounds().getCenter() })
  }
  const paint = () => {
    labels.clearLayers()
    const size = map.getSize()
    const seen = []
    const arrow = arrows.getLayers()[0]
    if (arrow) {
      const { x, y } = map.latLngToContainerPoint(arrow.getLatLng())
      seen.push({ x, y, w: 15 })
    }
    const top = $('guide-banner').offsetHeight + 32
    for (const { street, point } of anchors) {
      const pt = map.latLngToContainerPoint(point)
      const half = Math.min(94, street.length * 3.75 + 6)
      if (pt.x - half < 5 || pt.x + half > size.x - 5 || seen.some((s) => s.name === street)) continue
      const dy = [-26, 26, -49, 49].find((d) => {
        const y = pt.y + d
        return (
          y > top &&
          y < size.y - 70 &&
          !seen.some((s) => Math.abs(pt.x - s.x) < s.w + half + 8 && Math.abs(y - s.y) < 32)
        )
      })
      if (!dy) continue
      const text = document.createElement('span')
      text.textContent = street
      const icon = L.divIcon({
        className: 'guide-street',
        iconSize: [half * 2, 22],
        iconAnchor: [half, 11 - dy],
        html: text,
      })
      L.marker(point, { icon, interactive: false, keyboard: false, zIndexOffset: -500 }).addTo(labels)
      seen.push({ name: street, x: pt.x, y: pt.y + dy, w: half })
      if (seen.length === 8) break
    }
  }
  map.on('moveend resize', paint)
  return paint
}

/** Preview one journey on a dedicated local map. Position updates are opt-in. */
export function openJourney(journey, area) {
  const { track, starts, times, fix, reset } = prepareGuide(journey)
  const { name, mode, path, steps } = journey
  const dialog = $('guide')
  if (dialog.open) return
  const session = new AbortController()
  const { signal } = session
  const last = steps.length - 1
  const status = (text) => ($('guide-status').textContent = text)
  $('guide-label').textContent = modes[mode] + ' · On this device'
  $('guide-name').textContent = name
  $('guide-save').disabled = $('guide-start').disabled = false
  $('guide-progress').max = track.lengthMetres
  $('guide-centre').hidden = true
  dialog.showModal()
  const map = L.map('guide-map', {
    minZoom: 1,
    maxZoom: 19,
    zoomSnap: 0.25,
    zoomAnimation: false,
    zoomControl: false,
    attributionControl: false,
  })
  L.control.zoom({ position: 'bottomright' }).addTo(map)
  localMap(map, area, signal)
  const shape = []
  for (const [lat, lon] of path) shape.push([lat, unwrapLongitude(lon, shape.at(-1)?.[1] ?? lon)])
  const line = (points, color, weight) => L.polyline(points, { color, weight, interactive: false }).addTo(map)
  line(shape, '#fff', 10)
  line(shape, '#257965', 6)
  const focus = line([], '#4437a6', 7)
  const pin = (point, color) =>
    L.circleMarker(point, {
      color: '#fff',
      weight: 3,
      fillColor: color,
      radius: 8,
      fillOpacity: 1,
      interactive: false,
    }).addTo(map)
  pin(shape[0], '#192e27')
  pin(shape.at(-1), '#d43620')
  const turn = pin(shape[0], '#4437a6')
  const arrows = L.layerGroup().addTo(map)
  const refreshLabels = streetLabels(map, shape, steps, arrows)
  const location = L.layerGroup().addTo(map)
  let step = 0,
    watch,
    timeout,
    centred = false,
    here,
    sessionNumber = 0
  function showTurn(index, until, remaining, minutes) {
    const end = steps[index + 1]?.index ?? path.length - 1
    if (index !== step || focus.isEmpty()) {
      const part = shape.slice(steps[index].index, end + 1)
      focus.setLatLngs(part)
      arrows.clearLayers()
      if (part.length > 1) directionArrow(map, arrows, part, '#4437a6', 'turn-arrow guide-arrow')
      turn.setLatLng(shape[steps[index].index]).addTo(map)
      if (Number.isFinite(map.getZoom())) refreshLabels()
    }
    step = index
    $('guide-distance').textContent =
      until == null ? 'Step ' + (index + 1) : until > 4 ? 'In ' + distance(until) : 'Now'
    $('guide-index').textContent =
      until == null ? 'of ' + steps.length : 'Step ' + (index + 1) + ' of ' + steps.length
    const text =
      index === last && until !== null
        ? until > 4
          ? 'Arrive at ' + name
          : 'Near the end of the route'
        : steps[index].text
    if ($('guide-turn').textContent !== text) $('guide-turn').textContent = text
    $('guide-left').textContent = distance(remaining) + ' left'
    $('guide-time').textContent = ' · About ' + Math.ceil(minutes) + ' min'
    $('guide-progress').value = track.lengthMetres - remaining
    $('guide-next').disabled = index === last
    $('guide-prev').disabled = index === 0
  }
  function frame(points) {
    const height = map.getSize().y
    map.fitBounds(points, {
      animate: false,
      maxZoom: 18,
      paddingTopLeft: [40, Math.min(height * 0.4, $('guide-banner').offsetHeight + 28)],
      paddingBottomRight: [48, Math.min(78, height * 0.3)],
    })
  }
  function preview(index, whole = false) {
    showTurn(index, null, track.lengthMetres - starts[index], times[index])
    frame(whole ? shape : shape.slice(steps[index].index, (steps[index + 1]?.index ?? path.length - 1) + 1))
    status('Preview · Use the arrows to check each step.')
  }
  function controls(live) {
    $('guide-start').hidden = live
    $('guide-stop').hidden = !live
    $('guide-prev').hidden = $('guide-next').hidden = live
    $('guide-save').hidden = live
    $('guide-centre').hidden = true
  }
  function stop() {
    sessionNumber++
    clearTimeout(timeout)
    if (watch !== undefined) navigator.geolocation.clearWatch(watch)
    watch = undefined
    reset()
    centred = false
    here = null
    location.clearLayers()
    controls(false)
  }
  function pause() {
    stop()
    preview(step)
    status('Location stopped. Browse the route or restart when ready.')
  }
  function centre() {
    if (!here) return
    centred = true
    $('guide-centre').hidden = true
    map.setView(here, Math.max(map.getZoom(), 16), { animate: false })
  }
  function detach() {
    centred = false
    $('guide-centre').hidden = !here
  }
  map.on('dragstart', detach)
  $('guide-centre').onclick = centre
  $('guide-fit').onclick = () => {
    detach()
    frame(shape)
  }
  $('guide-prev').onclick = () => preview(step - 1)
  $('guide-next').onclick = () => preview(step + 1)
  $('guide-stop').onclick = pause
  $('guide-start').onclick = async () => {
    if ($('guide-save').disabled) return
    if (!navigator.geolocation) return status('Location unavailable. You can step through the route.')
    if (
      !(await permission(
        'Follow your location?',
        'Use your position on this device while the journey is visible. Your browser may use its own location services. The planner does not save or share these updates. No automatic rerouting.',
      ))
    )
      return
    if (signal.aborted || document.hidden) return
    const mine = ++sessionNumber
    const current = () => mine === sessionNumber && dialog.open && !signal.aborted
    const lost = (text) => {
      if (!current()) return
      location.clearLayers()
      here = null
      $('guide-centre').hidden = true
      focus.setLatLngs([])
      turn.remove()
      arrows.clearLayers()
      $('guide-distance').textContent = 'Paused'
      $('guide-time').textContent = $('guide-left').textContent = $('guide-index').textContent = ''
      status(text)
      $('guide-turn').textContent = 'Check the route before continuing.'
    }
    const waitForFix = () => {
      clearTimeout(timeout)
      timeout = setTimeout(() => lost('Waiting for a fresh position.'), 20000)
    }
    const error = ({ code }) => {
      if (!current()) return
      if (code === 1) {
        pause()
        status('Location permission denied. You can still browse directions.')
      } else lost('Waiting for a fresh position.')
    }
    const move = ({ coords, timestamp }) => {
      if (!current()) return
      const { latitude: lat, longitude: lon, accuracy } = coords
      if (!Number.isFinite(timestamp) || Math.abs(Date.now() - timestamp) > 20000)
        return lost('Waiting for a fresh position.')
      waitForFix()
      let update
      try {
        update = fix(lat, lon, accuracy)
      } catch {
        return lost('Waiting for a fresh position.')
      }
      if (update.state === 'uncertain') return lost('Low accuracy. Waiting for a clearer position.')
      if (update.state === 'arrived') {
        stop()
        preview(last)
        status('You have arrived. Location stopped.')
        return
      }
      if (update.state === 'away')
        lost('Off route by about ' + distance(update.offset) + '. Check your position.')
      else {
        showTurn(update.step, update.until, update.pos.remainingMetres, update.minutes)
        status('Following · Accuracy ±' + distance(accuracy) + ' · No automatic rerouting')
      }
      here = [lat, unwrapLongitude(lon, shape[0][1])]
      location.clearLayers()
      L.circle(here, {
        radius: accuracy,
        color: '#3355c7',
        fillOpacity: 0.13,
        weight: 1,
        interactive: false,
      }).addTo(location)
      L.circleMarker(here, {
        className: 'my-position',
        radius: 9,
        color: 'white',
        weight: 3,
        fillColor: '#275bea',
        fillOpacity: 1,
        interactive: false,
      }).addTo(location)
      if (centred) centre()
      else $('guide-centre').hidden = false
    }
    controls(true)
    centred = true
    lost('Waiting for a fresh position.')
    waitForFix()
    try {
      watch = navigator.geolocation.watchPosition(move, error, {
        enableHighAccuracy: true,
        maximumAge: 0,
        timeout: 15000,
      })
    } catch {
      error({ code: 1 })
    }
  }
  $('guide-save').onclick = async () => {
    if (
      !(await permission(
        'Save this journey offline?',
        'This browser will keep the planner and one route, including its start and destination. It replaces any saved journey. Other pages on this origin may read it. Remove it under Maps & offline.',
      ))
    )
      return
    if (signal.aborted) return
    $('guide-save').disabled = $('guide-start').disabled = true
    status('Saving the planner and this journey…')
    try {
      await saveJourney(journey)
      if (!signal.aborted) status('Saved. Open it from Maps & offline, even without a connection.')
    } catch {
      if (!signal.aborted) status('Could not save. Check available browser storage.')
    } finally {
      if (!signal.aborted) $('guide-save').disabled = $('guide-start').disabled = false
    }
  }
  $('guide-close').onclick = () => dialog.close()
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.hidden && watch !== undefined) pause()
    },
    { signal },
  )
  window.addEventListener(
    'pagehide',
    () => {
      stop()
      dialog.close()
    },
    { signal },
  )
  dialog.addEventListener(
    'close',
    () => {
      session.abort()
      stop()
      map.remove()
      $('guide-map').replaceChildren()
      for (const id of buttonIds) $(id).onclick = null
      for (const id of ['name', 'turn', 'status', 'label', 'distance', 'index', 'left', 'time'])
        $('guide-' + id).textContent = ''
    },
    { once: true },
  )
  controls(false)
  preview(0, true)
}
