import { prepareRoute, prepareTrack } from './map/index.js'
import { localMap } from './journey.js'
import { driveNotice } from './drive.js'
import { endpoint, permission } from './maps.js'
import { routerAvailable } from './recovery.js'
import { liveEngine } from './services.js'
import { journeyChoices } from './choices.js'
import { areaLimit, clearOf, drawAreas, radius } from './detours.js'
import { alertsNear, lifetime, readBulletin } from './traffic-data.js'

const $ = (id) => document.getElementById('traffic' + (id ? '-' + id : ''))
const originals = new WeakMap()
const clock = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Europe/London',
  timeZoneName: 'short',
})

// No network tiles, even when Streets is on in the main view.
function roadMap(area, signal, mark) {
  const map = L.map('traffic-map', {
    zoomAnimation: false,
    zoomSnap: 0.25,
    maxZoom: 19,
    attributionControl: false,
  })
  localMap(map, area, signal, 'traffic-overview')
  const shapes = L.layerGroup().addTo(map)
  const pin = L.layerGroup().addTo(map)
  let bounds
  function fit() {
    map.fitBounds(bounds, { animate: false, maxZoom: 16, padding: [32, 25] })
  }
  const observer = new ResizeObserver(() => {
    if (signal.aborted) return
    map.invalidateSize()
    fit()
  })
  observer.observe($('map'))
  signal.addEventListener(
    'abort',
    () => {
      observer.disconnect()
      map.remove()
      $('map').replaceChildren()
    },
    { once: true },
  )
  $('fit').addEventListener('click', fit, { signal })
  map.on('click', ({ latlng }) => mark(latlng.lat, latlng.lng))
  function line(path, color, weight, dashArray) {
    L.polyline(path, { color, weight, dashArray, interactive: false, smoothFactor: 0.3 }).addTo(shapes)
  }
  function dot(point, fillColor, radius = 6, layer = shapes) {
    L.circleMarker(point, {
      fillColor,
      radius,
      fillOpacity: 1,
      color: 'white',
      weight: 2,
      interactive: false,
    }).addTo(layer)
  }
  return (path, hits, point, preview, frame, areas) => {
    if (frame !== 'point' && frame !== 'inspect') {
      shapes.clearLayers()
      bounds = L.latLngBounds(path)
      if (preview) {
        bounds.extend(L.latLngBounds(preview))
        line(path, '#634d82', 5, '7 6')
      }
      line(preview ?? path, 'white', 9)
      line(preview ?? path, preview ? '#11664c' : '#844020', 5)
      dot(path[0], '#134931')
      dot(path.at(-1), '#923226')
      drawAreas(shapes, areas)
      for (const p of areas) bounds.extend([p.lat, p.lon])
      for (const { report } of hits) dot([report.lat, report.lon], '#c6750b', 7)
    }
    pin.clearLayers()
    if (point && frame !== 'inspect') {
      L.circle(point, { radius, interactive: false, color: '#b63c21', weight: 2, fillOpacity: 0.18 }).addTo(
        pin,
      )
      dot(point, '#b63c21', 7, pin)
    }
    if (frame === 'all') fit()
    if (frame === 'point' || frame === 'inspect')
      map.setView(point, Math.max(14, map.getZoom()), { animate: false })
  }
}

/** Inspect one leg at a time. Only an accepted preview can replace that leg. */
export function roadAlerts({ parts, avoid, points, area, duration, distance, apply }) {
  const dialog = $()
  if (dialog.open) return
  const controller = new AbortController()
  const { signal } = controller
  const on = (id, type, fn) => $(id).addEventListener(type, fn, { signal })
  const ready = () => dialog.open && !signal.aborted && routerAvailable()
  const summary = (trip) => duration(trip.durationMinutes) + ' · ' + distance(trip.distanceKm)
  const info = (text) => ($('info').textContent = text)
  const leg = $('leg')
  leg.replaceChildren(
    ...parts.map((_, i) => new Option(i + 1 + ' · ' + points[i].name + ' → ' + points[i + 1].name, i)),
  )
  leg.hidden = parts.length === 1
  let part,
    track,
    areas,
    at,
    hit,
    local,
    preview,
    request,
    bulletin,
    expiry,
    source,
    hits = [],
    proposedHits = []
  const tracks = new WeakMap()
  const trackFor = (trip) => {
    if (!tracks.has(trip)) tracks.set(trip, prepareTrack(trip.journey.path))
    return tracks.get(trip)
  }
  const canAvoid = () => areas.length < areaLimit && hit && Math.min(hit.metres, hit.remainingMetres) > radius
  dialog.showModal()
  const drawMap = roadMap(area, signal, (lat, lon) => {
    if (preview || request || source) return
    const next = track.locate(lat, lon)
    if (next.offsetMetres > 500) {
      info('Tap closer to the route, or use the slider.')
      return
    }
    mark(next)
  })
  const draw = (frame) =>
    drawMap(
      part.selected.journey.path,
      preview ? proposedHits : hits,
      hit?.point,
      preview?.selected.journey.path,
      frame,
      areas,
    )
  function commit(replacement) {
    if (!ready() || !replacement) return
    dialog.close()
    apply(leg.selectedIndex, replacement)
  }
  function controls() {
    const review = !!preview
    const busy = !!request || !!source
    $('pick').hidden = review
    $('preview').hidden = !review
    $('use').hidden = $('back').hidden = !review
    $('undo').hidden = review || !originals.has(part.selected)
    $('check').hidden = review
    $('local').hidden = review || !local
    leg.disabled = $('undo').disabled = $('local').disabled = busy || review
    for (const button of $('areas').querySelectorAll('button')) button.disabled = busy || review
    $('slider').disabled = busy || review || areas.length === areaLimit
    $('check').disabled = busy || !canAvoid()
    $('refresh').disabled = busy
  }
  function mark(next, report) {
    if (request || preview || source) return
    if (areas.length === areaLimit) {
      info('Three areas marked. Remove one before adding another.')
      return
    }
    const { metres, remainingMetres, point, index } = next
    hit = { metres, remainingMetres, point, index }
    local = null
    const street = part.selected.journey.steps.findLast((step) => step.index <= index)?.street
    $('slider').value = Math.round((1000 * metres) / track.lengthMetres)
    const label = distance(metres / 1000) + ' along' + (street ? ' · ' + street : '')
    $('position').textContent = label
    $('slider').setAttribute('aria-valuetext', label)
    for (const [i, button] of Array.from($('results').children).entries())
      button.setAttribute('aria-pressed', String(!!report && hits[i].report === report))
    if (!canAvoid()) {
      info('Choose a point further from the start or end.')
    } else {
      const [lat, lon] = point
      const choice = part.choices?.find((p) => p !== part.selected && clearOf(trackFor(p), { lat, lon }))
      if (choice) local = choice
      info(
        report
          ? 'Marked the nearest point on your drive, ' +
              distance(next.offsetMetres / 1000) +
              ' from the report. Check the road.'
          : local
            ? 'An existing alternative clears the circle. Preview it on this device.'
            : 'Only the marked area will be avoided. Driving times exclude traffic.',
      )
    }
    controls()
    draw('point')
  }
  function proposalReports(message = '') {
    const panel = $('proposal')
    panel.textContent = message
    proposedHits = []
    if (!bulletin || !preview) return
    proposedHits = alertsNear(trackFor(preview.selected), bulletin.reports)
    const n = proposedHits.length
    const title = document.createElement('strong')
    title.textContent = n
      ? n + ' nearby report' + (n === 1 ? '' : 's') + ' on proposed drive'
      : 'No nearby reports in this snapshot'
    const credit = document.createElement('p')
    credit.textContent = $('credit').textContent + ' · Partial coverage. Check dates and direction.'
    panel.append(title, credit)
    for (const { report } of proposedHits) {
      const note = document.createElement('p')
      note.textContent = report.title + (report.times ? ' · ' + report.times : '')
      panel.append(note)
    }
  }
  function reports() {
    hits = bulletin ? alertsNear(track, bulletin.reports) : []
    $('results').replaceChildren()
    $('credit').textContent = ''
    $('status').textContent = ''
    $('refresh').textContent = bulletin ? 'Refresh reports' : 'Check Welsh roads'
    if (!bulletin) return
    $('credit').textContent = 'Adapted from ' + bulletin.credit + ' · ' + clock.format(bulletin.asOf)
    $('status').textContent = hits.length
      ? 'Select a report to mark the nearest point on this drive.'
      : 'No nearby reports in this snapshot. Other disruptions may apply.'
    for (const match of hits) {
      const { report, metres } = match
      const button = document.createElement('button')
      const header = document.createElement('small')
      header.textContent =
        (report.kind === 'works' ? 'Roadworks' : 'Incident or event') +
        ' · ' +
        distance(metres / 1000) +
        ' along'
      button.append(header, report.title)
      if (report.times) {
        const times = document.createElement('small')
        times.textContent = 'Reported window · ' + report.times
        button.append(times)
      }
      button.onclick = () => mark(match, report)
      $('results').append(button)
    }
  }
  function clearBulletin(message) {
    clearTimeout(expiry)
    bulletin = null
    reports()
    $('status').textContent = message
    proposalReports(message)
    if (!preview && hit) info('Check the marked area before requesting a detour.')
    draw()
  }
  function expire() {
    if (bulletin && Date.now() - bulletin.asOf >= lifetime)
      clearBulletin('Reports expired. Check again before travelling.')
  }
  on('refresh', 'click', async () => {
    if (source || request) return
    source = new AbortController()
    const job = source
    controls()
    try {
      if (
        !(await permission(
          'Check Welsh roads?',
          'dl.forgesworn.dev on Hetzner will receive your IP and one request for the whole of Wales. Your device checks the route. No pins, times or search text are sent. Reports do not change journey times.',
        ))
      )
        return
      if (!ready() || job.signal.aborted) return
      clearBulletin('Checking Welsh roads…')
      const data = await readBulletin(job.signal)
      if (!ready() || job.signal.aborted) return
      bulletin = data
      reports()
      draw()
      expiry = setTimeout(expire, bulletin.asOf + lifetime - Date.now() + 1)
      $('status').scrollIntoView({ block: 'start' })
    } catch {
      if (ready() && !job.signal.aborted)
        clearBulletin('Current reports unavailable. Check conditions before travelling.')
    } finally {
      if (ready() && job === source) {
        source = null
        controls()
      }
    }
  })
  function markedAreas() {
    const list = $('areas')
    list.replaceChildren()
    $('marked').hidden = !areas.length
    areas.forEach(({ lat, lon }, i) => {
      const entry = document.createElement('div')
      const locate = document.createElement('button')
      const remove = document.createElement('button')
      const name = 'Area ' + (i + 1)
      locate.textContent = name + ' · Show on map'
      locate.onclick = () => {
        hit = local = null
        $('position').textContent = 'Choose a point'
        $('slider').value = 500
        $('slider').removeAttribute('aria-valuetext')
        for (const button of $('results').children) button.setAttribute('aria-pressed', 'false')
        controls()
        info('Showing area ' + (i + 1) + ' · 150 m radius.')
        drawMap(part.selected.journey.path, hits, [lat, lon], undefined, 'inspect', areas)
      }
      remove.id = 'traffic-remove-' + (i + 1)
      remove.textContent = 'Remove'
      remove.setAttribute('aria-label', 'Stop avoiding area ' + (i + 1))
      remove.onclick = () => {
        const remaining = areas.filter((_, n) => n !== i)
        const choices = (part.choices ?? [part.selected]).map((trip) => {
          const journey = { ...trip.journey }
          if (remaining.length) journey.detours = remaining
          else delete journey.detours
          return { ...trip, journey }
        })
        commit({ selected: choices[part.choices?.indexOf(part.selected) ?? 0], choices })
      }
      entry.append(locate, remove)
      list.append(entry)
    })
  }
  function chooseLeg() {
    part = parts[leg.selectedIndex]
    const path = part.selected.journey.path
    areas = part.selected.journey.detours ?? []
    markedAreas()
    track = trackFor(part.selected)
    at = prepareRoute(path)
    hit = local = preview = null
    $('current').textContent = summary(part.selected)
    $('position').textContent = 'Choose a point'
    $('slider').value = 500
    $('slider').removeAttribute('aria-valuetext')
    $('wales').hidden = !path.some(
      ([lat, lon]) => lat >= 50.99 && lat <= 54.01 && lon >= -6.02 && lon <= -1.98,
    )
    reports()
    info(
      areas.length === areaLimit
        ? 'Three areas marked. Remove one before adding another.'
        : 'Driving times exclude traffic.',
    )
    controls()
    draw('all')
    $('body').scrollTop = 0
  }
  function review(choice) {
    const [lat, lon] = hit.point
    const trip = { ...choice, journey: { ...choice.journey, detours: [...areas, { lat, lon }] } }
    // A loaded alternative can share its object with the old route list.
    // Keep the new rule and the undo history on a fresh selection only.
    originals.set(trip, part)
    preview = { selected: trip, choices: [trip] }
    $('next').textContent = summary(trip)
    const delta = Math.ceil(trip.durationMinutes) - Math.ceil(part.selected.durationMinutes)
    $('change').textContent = delta
      ? duration(Math.abs(delta)) + (delta > 0 ? ' longer' : ' faster')
      : 'Same driving time'
    const notes = [...trip.warnings]
    if (trip.gaps.some(Boolean)) notes.push('Check access at route ends')
    proposalReports()
    $('notes').textContent = notes.join(' · ')
    info('Driving times exclude traffic, walks and stops.')
    controls()
    draw('all')
    $('body').scrollTop = 0
    $('back').focus({ preventScroll: true })
  }
  on('check', 'click', async () => {
    if (source || request || !canAvoid() || !ready()) return
    const index = leg.selectedIndex
    const [lat, lon] = hit.point
    const detours = [...areas, { lat, lon }]
    request = new AbortController()
    const job = request
    controls()
    try {
      const url = endpoint('valhalla')
      if (
        !(await permission(
          'Find a detour?',
          url.host +
            ' on Hetzner will receive the two ends of this leg, the point to avoid, driving mode and your IP in one request. Names, times and reports stay here.' +
            (areas.length ? ' This includes the centres of previously marked areas on this leg.' : '') +
            driveNotice(avoid),
        ))
      )
        return
      if (!ready() || job.signal.aborted) return
      info('Looking for a detour…')
      const service = liveEngine(url, null, undefined, avoid)
      const routes = await service.computeRoutes(
        points[index],
        points[index + 1],
        'drive',
        job.signal,
        detours,
      )
      if (!ready() || job.signal.aborted) return
      const choices = journeyChoices(routes, points[index + 1].name, 'drive')
      if (!choices.length) throw Error('No detour')
      review(choices[0])
    } catch {
      if (ready() && !job.signal.aborted)
        info('No detour confirmed. Your trip is unchanged. Try another point.')
    } finally {
      if (ready() && request === job) {
        request = null
        controls()
      }
    }
  })
  on('leg', 'change', chooseLeg)
  on('slider', 'input', () => mark(track.locate(...at(Number($('slider').value) / 1000))))
  on('local', 'click', () => review(local))
  on('back', 'click', () => {
    preview = null
    controls()
    info('Your trip is unchanged.')
    draw()
    draw('point')
    $('check').focus({ preventScroll: true })
  })
  on('use', 'click', () => commit(preview))
  on('undo', 'click', () => commit(originals.get(part.selected)))
  on('close', 'click', () => dialog.close())
  document.addEventListener('visibilitychange', expire, { signal })
  dialog.addEventListener(
    'close',
    () => {
      request?.abort()
      source?.abort()
      clearTimeout(expiry)
      controller.abort()
      $('slider').removeAttribute('aria-valuetext')
      $('slider').value = 500
      for (const key of [
        'areas',
        'leg',
        'current',
        'position',
        'results',
        'status',
        'credit',
        'info',
        'next',
        'notes',
        'change',
        'proposal',
      ])
        $(key).replaceChildren()
    },
    { once: true },
  )
  chooseLeg()
}
