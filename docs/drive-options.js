import { legAreas, areaNotice, drawAreas } from './detours.js'
import { driveNotice } from './drive.js'
import { liveEngine } from './services.js'
import { routerAvailable } from './recovery.js'
import { endpoint, permission } from './maps.js'
import { localMap } from './journey.js'
import { roadParts, combineParts } from './stops.js'

const $ = (id) => document.getElementById('drive-' + id)
const legs = (trip) => (trip.parts ? trip.parts.map((p) => p.selected) : [trip])
const paths = (trip) => legs(trip).map((leg) => leg.journey.path)
const roadTime = (trip) => legs(trip).reduce((sum, part) => sum + Math.ceil(part.durationMinutes), 0)

// Use the device overview and any open street archive. A driver can review
// the detour without revealing either path through map tile requests.
function draw(current, next, area, signal) {
  const map = L.map('drive-map', {
    zoomSnap: 0.25,
    maxZoom: 19,
    zoomAnimation: false,
    attributionControl: false,
  })
  const size = new ResizeObserver(() => {
    if (!signal.aborted) {
      map.invalidateSize()
      fit()
    }
  })
  signal.addEventListener(
    'abort',
    () => {
      size.disconnect()
      map.remove()
      $('map').replaceChildren()
    },
    { once: true },
  )
  localMap(map, area, signal, 'drive-overview')
  const before = current ? paths(current) : []
  const after = paths(next)
  const bounds = L.latLngBounds([])
  for (const path of [...before, ...after]) bounds.extend(L.latLngBounds(path))
  const fit = () => map.fitBounds(bounds, { animate: false, maxZoom: 16, padding: [23, 18] })
  fit()
  size.observe($('map'))
  const line = (path, color, weight, dashArray) =>
    L.polyline(path, { interactive: false, color, weight, dashArray }).addTo(map)
  for (const path of before) line(path, '#634d82', 5, '7 6')
  for (const path of after) {
    line(path, 'white', 9)
    line(path, '#10664e', 5)
  }
  for (const areas of legAreas(next)) drawAreas(map, areas)
  const markers = [after[0][0], ...after.map((path) => path.at(-1))]
  markers.forEach((point, i) =>
    L.circleMarker(point, {
      radius: 6,
      weight: 2,
      color: 'white',
      fillColor: i === markers.length - 1 ? '#c53f22' : '#19382e',
      fillOpacity: 1,
      interactive: false,
    }).addTo(map),
  )
}

/** Edit a tab's driving preferences. Once routes exist, preview a complete
 * replacement for the drive before touching any selected legs or walks. */
export function drivingOptions({ avoid, current, roads, points, stays, area, duration, distance, apply }) {
  const dialog = $('prefs')
  if (dialog.open) return
  const areas = legAreas(current)
  const inputs = [...dialog.querySelectorAll('input')]
  for (const input of inputs) input.checked = avoid.includes(input.value)
  const chosen = () => inputs.filter((input) => input.checked).map((input) => input.value)
  let job
  const cancel = () => {
    job?.abort()
    job = undefined
  }
  function edit() {
    cancel()
    $('use').onclick = null
    $('edit').hidden = false
    $('preview').hidden = true
    $('back').hidden = $('use').hidden = true
    $('check').hidden = false
    $('check').textContent = roads ? 'Preview drive' : 'Set options'
    $('check').disabled = chosen().join() === avoid.join()
    $('info').textContent = roads
      ? 'Review the drive before changing your route.'
      : 'Applies next time you compare routes. No request yet.'
    for (const input of inputs) input.disabled = false
  }
  function review(parts, selection, signal) {
    const next = parts.length === 1 ? parts[0].selected : combineParts(parts, stays)
    const minutes = roadTime(next)
    const summary = (trip) =>
      duration(roadTime(trip)) + ' · ' + distance(legs(trip).reduce((sum, p) => sum + p.distanceKm, 0))
    const delta = current && minutes - roadTime(current)
    $('selected').textContent = selection.length ? 'Avoid ' + selection.join(', ') : 'Standard routing'
    $('new').textContent = summary(next)
    $('old').hidden = !current
    if (current) $('old').textContent = 'Current · ' + summary(current)
    $('change').textContent = !current
      ? 'New drive'
      : delta === 0
        ? 'Same driving time'
        : duration(Math.abs(delta)) + (delta > 0 ? ' longer' : ' faster')
    $('key').hidden = !current
    const notes = ['Driving only. Excludes traffic, walks and stops.']
    if (next.warnings.includes('Tolls')) notes.push('Includes a toll.')
    if (next.ferry) notes.push('Ferry times vary. Check sailings.')
    if (next.warnings.includes('Rough surface')) notes.push('Rough surface.')
    if (next.hasGap || next.gaps?.some(Boolean)) notes.push('Check access at route ends.')
    if (legs(current ?? next).some((p) => p.journey.firstWalk || p.journey.walk))
      notes.push('Check connecting walks again.')
    $('info').textContent = notes.join(' ')
    $('edit').hidden = $('check').hidden = true
    $('back').hidden = $('use').hidden = $('preview').hidden = false
    draw(current, next, area, signal)
    $('use').onclick = () => {
      if (signal.aborted || !dialog.open || !routerAvailable()) return
      dialog.close()
      apply(selection, parts)
    }
    dialog.scrollTop = 0
    $('back').focus({ preventScroll: true })
  }
  $('back').onclick = () => {
    edit()
    inputs[0].focus()
  }
  $('close').onclick = () => dialog.close()
  $('edit').onchange = edit
  $('check').onclick = async () => {
    if (job || !routerAvailable()) return
    const selection = chosen()
    if (!roads) {
      dialog.close()
      apply(selection)
      return
    }
    job = new AbortController()
    const { signal } = job
    const ready = () => !signal.aborted && dialog.open && routerAvailable()
    $('check').disabled = true
    for (const input of inputs) input.disabled = true
    try {
      const url = endpoint('valhalla')
      const count = points.length - 1
      if (
        !(await permission(
          'Preview this drive?',
          url.host +
            ' on Hetzner will receive each pair of consecutive coordinates, driving mode and your IP in ' +
            (count === 1 ? 'one request.' : 'up to ' + count + ' requests.') +
            driveNotice(selection) +
            areaNotice(areas.flat().filter(Boolean).length) +
            ' Names, stays and arrival time stay here.',
        ))
      ) {
        if (ready()) edit()
        return
      }
      if (!ready()) return
      $('info').textContent = 'Checking the drive…'
      const parts = await roadParts(
        liveEngine(url, null, undefined, selection),
        points,
        'drive',
        signal,
        areas,
      )
      if (!ready()) return
      if (!parts) throw Error('No match')
      review(parts, selection, signal)
    } catch (error) {
      if (!ready()) return
      edit()
      $('info').textContent =
        (['No matching drive found', 'No match'].includes(error.message)
          ? 'No matching drive found. Try fewer options.'
          : 'Could not check this drive. Try again.') + ' Your trip is unchanged.'
    }
  }
  dialog.onclose = () => {
    cancel()
    dialog.onclose = null
    $('use').onclick = $('check').onclick = $('back').onclick = $('edit').onchange = null
  }
  edit()
  dialog.showModal()
}
