import { permission, nearby, region } from './maps.js'
import { overview } from './overview.js'
import { directionArrow } from './trips.js'
import { GuidanceCues } from './lib/index.js'
import { installVoice, spokenTurn } from './voice.js'
import { recoverySession } from './recovery.js'
import { prepareGuide, roadEnd } from './guidance.js'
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
  return {
    paint,
    remove() {
      map.off('moveend resize', paint)
      labels.remove()
    },
  }
}

/** Preview one journey on a dedicated local map. Position updates are opt-in. */
export function openJourney(journey, area) {
  const original = prepareGuide(journey)
  let guide = original
  const { name, mode } = journey
  const cues = new GuidanceCues(mode)
  let recovery, spoken, path, steps, last, shape, labels
  const dialog = $('guide')
  if (dialog.open) return
  const session = new AbortController()
  const { signal } = session
  const status = (text) => ($('guide-status').textContent = text)
  let includesFerry = false,
    remoteRoute = false
  const serviceLabel = (remote) => {
    remoteRoute = remote
    $('guide-label').textContent =
      modes[mode] +
      (remote ? ' · ForgeSworn' : ' · On this device') +
      (includesFerry ? ' · Check ferry times' : '')
  }
  serviceLabel(false)
  $('guide-name').textContent = name
  $('guide-save').disabled = $('guide-start').disabled = false
  const voice = installVoice($('guide-voice'), $('guide-audio'), () => spoken, signal)
  $('guide-reroute').hidden = $('guide-auto').hidden = true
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
  const line = (points, color, weight) => L.polyline(points, { color, weight, interactive: false }).addTo(map)
  const casing = line([], '#fff', 10)
  const routeLine = line([], '#257965', 6)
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
  const startPin = pin(journey.path[0], '#192e27')
  const endPin = pin(journey.path.at(-1), '#d43620')
  const turn = pin(journey.path[0], '#4437a6')
  const arrows = L.layerGroup().addTo(map)

  const location = L.layerGroup().addTo(map)
  let step = 0,
    watch,
    timeout,
    centred = false,
    here,
    nearest,
    sessionNumber = 0
  function draw(next, prepared) {
    guide = prepared
    guide.reset()
    cues.reset()
    step = 0
    path = next.path
    steps = next.steps
    includesFerry = steps.some((step) => step.ferry === true)
    serviceLabel(remoteRoute)
    last = steps.length - 1
    shape = []
    for (const [lat, lon] of path) shape.push([lat, unwrapLongitude(lon, shape.at(-1)?.[1] ?? lon)])
    casing.setLatLngs(shape)
    routeLine.setLatLngs(shape)
    focus.setLatLngs([])
    arrows.clearLayers()
    startPin.setLatLng(shape[0])
    endPin.setLatLng(shape.at(-1))
    labels?.remove()
    labels = streetLabels(map, shape, steps, arrows)
    $('guide-progress').max = guide.track.lengthMetres
  }
  draw(journey, original)
  function showTurn(index, until, remaining, minutes) {
    const end = steps[index + 1]?.index ?? path.length - 1
    if (index !== step || focus.isEmpty()) {
      const part = shape.slice(steps[index].index, end + 1)
      focus.setLatLngs(part)
      arrows.clearLayers()
      if (part.length > 1) directionArrow(map, arrows, part, '#4437a6', 'turn-arrow guide-arrow')
      turn.setLatLng(shape[steps[index].index]).addTo(map)
      if (Number.isFinite(map.getZoom())) labels.paint()
    }
    step = index
    $('guide-distance').textContent =
      until == null ? 'Step ' + (index + 1) : until > 4 ? 'In ' + distance(until) : 'Now'
    $('guide-index').textContent =
      until == null ? 'of ' + steps.length : 'Step ' + (index + 1) + ' of ' + steps.length
    const short = index === last && (original.endGap || guide.endGap)
    const text = short
      ? guide === original
        ? roadEnd(original.endGap)
        : 'Road route ends near the original stop. Check access to the pin.'
      : index === last && until !== null
        ? until > 4
          ? 'Arrive at ' + name
          : 'Near the end of the route'
        : steps[index].text
    const next = until == null ? null : guide.nextTurn(index)
    const then = next
      ? 'Then ' + (next.metres >= 1 ? 'in ' + distance(next.metres) + ' · ' : '') + next.text
      : ''
    const turnText = $('guide-turn')
    if (turnText.textContent !== text + then) {
      turnText.textContent = text
      if (then) {
        const follow = document.createElement('span')
        follow.textContent = then
        turnText.append(follow)
      }
      $('guide-banner').scrollTop = 0
    }
    spoken = short
      ? spokenTurn(text, until, false)
      : spokenTurn(steps[index].speech || text, until, index === last, next)
    $('guide-left').textContent = distance(remaining) + ' left'
    $('guide-time').textContent = ' · About ' + Math.ceil(minutes) + ' min'
    $('guide-progress').value = guide.track.lengthMetres - remaining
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
    showTurn(index, null, guide.track.lengthMetres - guide.starts[index], guide.times[index])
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
    voice.cancel()
    recovery?.end()
    recovery = undefined
    serviceLabel(false)
    if (guide !== original) draw(journey, original)
    sessionNumber++
    clearTimeout(timeout)
    if (watch !== undefined) navigator.geolocation.clearWatch(watch)
    watch = undefined
    guide.reset()
    cues.reset()
    centred = false
    here = nearest = null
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
    if (nearest) frame([here, nearest])
    else map.setView(here, Math.max(map.getZoom(), 16), { animate: false })
  }
  function detach() {
    centred = false
    $('guide-centre').hidden = !here
  }
  map.on('dragstart', detach)
  $('guide-centre').onclick = centre
  $('guide-fit').onclick = () => {
    detach()
    frame(nearest && here ? [...shape, here] : shape)
  }
  function browse(index) {
    preview(index)
    voice.say(spoken)
  }
  $('guide-prev').onclick = () => browse(step - 1)
  $('guide-next').onclick = () => browse(step + 1)
  $('guide-stop').onclick = pause
  $('guide-start').onclick = async () => {
    if ($('guide-save').disabled) return
    if (!navigator.geolocation) return status('Location unavailable. You can step through the route.')
    if (
      !(await permission(
        'Follow your location?',
        'Use your position on this device while the journey is visible. Your browser may use its own location services. Your position stays in memory on this device unless you separately allow a new route. Automatic rerouting starts off.',
      ))
    )
      return
    if (signal.aborted || !dialog.open || document.hidden) return
    const mine = ++sessionNumber
    const current = () => mine === sessionNumber && dialog.open && !signal.aborted && !document.hidden
    const lost = (text, away = false) => {
      if (!current()) return
      if (!away) {
        recovery.clear()
        guide.reset()
        spoken = 'Waiting for a clearer position.'
        if (cues.update({ state: 'uncertain' }).prompt && watch !== undefined) voice.say(spoken)
      }
      location.clearLayers()
      here = nearest = null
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
        update = guide.fix(lat, lon, accuracy)
      } catch {
        return lost('Waiting for a fresh position.')
      }
      if (update.state === 'uncertain') return lost('Low accuracy. Waiting for a clearer position.')
      const cue = cues.update({ ...update, accuracy }, timestamp)
      if (update.state === 'arrived') {
        const short = original.endGap || guide.endGap
        const rerouted = guide !== original
        stop()
        preview(last)
        if (short) {
          const note = rerouted ? 'Road route ended. Check access to the destination pin.' : roadEnd(short)
          $('guide-turn').textContent = spoken = note
          status('Road route ended. Location stopped.')
          voice.say(note)
        } else {
          status('You have arrived. Location stopped.')
          voice.say('You have arrived.')
        }
        return
      }
      if (update.state === 'away') {
        lost('Off route.', true)
        nearest = [update.point[0], unwrapLongitude(update.point[1], shape[0][1])]
        const bearing = 'Nearest route point · ' + distance(update.offset) + ' ' + update.direction
        $('guide-turn').textContent = bearing
        spoken =
          'Off route. Nearest route point is ' +
          Math.round(update.offset) +
          ' metres ' +
          update.direction +
          ' in a straight line.'
        recovery.away({ lat, lon, accuracy, timestamp }, cue.deviation)
      } else {
        recovery.clear()
        nearest = null
        showTurn(update.step, update.until, update.pos.remainingMetres, update.minutes)
        status((guide === original ? 'Following' : 'New route') + ' · Accuracy ±' + distance(accuracy))
      }
      if (cue.prompt) voice.say(spoken)
      here = [lat, unwrapLongitude(lon, shape[0][1])]
      location.clearLayers()
      if (nearest)
        L.circleMarker(nearest, {
          className: 'guide-nearest',
          radius: 8,
          weight: 3,
          color: 'white',
          fillColor: '#4437a6',
          fillOpacity: 1,
          interactive: false,
        }).addTo(location)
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
    recovery = recoverySession(journey, {
      auto: $('guide-auto'),
      once: $('guide-reroute'),
      current,
      report: status,
      serviceLabel,
      resetCues: () => cues.reset(),
      replace(next, prepared, sample) {
        draw(next, prepared)
        move({
          coords: { latitude: sample.lat, longitude: sample.lon, accuracy: sample.accuracy },
          timestamp: sample.timestamp,
        })
      },
    })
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
      if (!document.hidden) return
      voice.mute()
      if (watch !== undefined) pause()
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
