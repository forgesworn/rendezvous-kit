import { prepareRoute, prepareTrack } from './map/index.js'
import { localMap } from './journey.js'
import { driveNotice } from './drive.js'
import { endpoint, permission } from './maps.js'
import { routerAvailable } from './recovery.js'
import { liveEngine } from './services.js'
import { journeyChoices } from './choices.js'
import { areaLimit, clearChoices, clearOf, drawAreas, radius } from './detours.js'
import { alertsNear, lifetime, readBulletin, reportChanges } from './traffic-data.js'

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
  const focus = L.layerGroup().addTo(map)
  function inspectReport({ lat, lon }) {
    const point = [lat, lon]
    focus.clearLayers()
    L.circleMarker(point, {
      className: 'traffic-focus',
      interactive: false,
      radius: 14,
      color: '#142b20',
      weight: 3,
      fill: false,
    }).addTo(focus)
    map.setView(point, Math.max(14, map.getZoom()), { animate: false })
  }
  let bounds
  function fit() {
    focus.clearLayers()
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
  function dot(point, fillColor, radius = 6, layer = shapes, className = '') {
    L.circleMarker(point, {
      className,
      fillColor,
      radius,
      fillOpacity: 1,
      color: 'white',
      weight: 2,
      interactive: false,
    }).addTo(layer)
  }
  function drawMap(path, hits, point, preview, frame, areas) {
    focus.clearLayers()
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
      for (const { report, currentOnly } of hits) {
        const centre = [report.lat, report.lon]
        bounds.extend(centre)
        dot(
          centre,
          currentOnly ? '#634d82' : '#c6750b',
          7,
          shapes,
          currentOnly ? 'traffic-pin traffic-current-only' : 'traffic-pin',
        )
      }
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
  return { drawMap, inspectReport }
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
  const legNames = parts.map((_, i) => points[i].name + ' → ' + points[i + 1].name)
  leg.replaceChildren(...legNames.map((name, i) => new Option(name, i)))
  leg.hidden = parts.length === 1
  let part,
    track,
    areas,
    at,
    hit,
    eligible,
    alternatives,
    returnTo,
    matches = new WeakMap(),
    preview,
    request,
    bulletin,
    expiry,
    source,
    hits = [],
    previewPins = []
  const tracks = new WeakMap()
  const trackFor = (trip) => {
    const path = trip.journey.path
    if (!tracks.has(path)) tracks.set(path, prepareTrack(path))
    return tracks.get(path)
  }
  // A preview may wrap an existing path in a new selection with extra restrictions.
  // Match that geometry just once per snapshot, including when switching legs.
  const nearWales = (trip) =>
    trip.journey.path.some(([lat, lon]) => lat >= 50.99 && lat <= 54.01 && lon >= -6.02 && lon <= -1.98)
  function nearby(trip) {
    if (!bulletin) return []
    const path = trip.journey.path
    if (!matches.has(path))
      matches.set(path, nearWales(trip) ? alertsNear(trackFor(trip), bulletin.reports) : [])
    return matches.get(path)
  }
  const count = (n, nearby = false) => n + (nearby ? ' nearby' : '') + ' report' + (n === 1 ? '' : 's')
  function difference(trip) {
    const delta = Math.ceil(trip.durationMinutes) - Math.ceil(part.selected.durationMinutes)
    return delta ? duration(Math.abs(delta)) + (delta > 0 ? ' longer' : ' faster') : 'Same driving time'
  }
  const canAvoid = () => areas.length < areaLimit && hit && Math.min(hit.metres, hit.remainingMetres) > radius
  dialog.showModal()
  const { drawMap, inspectReport } = roadMap(area, signal, (lat, lon) => {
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
      preview ? previewPins : hits,
      hit?.point,
      preview?.selected.journey.path,
      frame,
      areas,
    )
  function commit(replacement) {
    if (!ready() || !replacement) return
    const index = leg.selectedIndex
    dismiss()
    apply(index, replacement)
  }
  function controls() {
    const review = !!preview
    const busy = !!request || !!source
    $('pick').hidden = review
    $('preview').hidden = !review
    $('use').hidden = $('back').hidden = !review
    $('undo').hidden = review || !originals.has(part.selected)
    $('check').hidden = review || !hit
    $('locate').hidden = review || !!hit || areas.length === areaLimit
    $('browse').hidden = review || !!hit || $('wales').hidden
    $('browse').textContent = bulletin
      ? hits.length
        ? 'View reports'
        : 'Report details'
      : 'Check Welsh roads'
    $('browse').disabled = $('locate').disabled = busy
    $('refresh').hidden = !bulletin && !hit
    $('local').hidden = review || !hit || !alternatives.length
    $('local').textContent = alternatives.length > 1 ? 'Compare alternatives' : 'Preview alternative'
    $('clear').hidden = !hit
    $('next-leg').disabled = $('clear').disabled = busy || review
    for (const [i, button] of Array.from($('choices').children).entries()) {
      const available = alternatives.includes(eligible[i])
      button.disabled = busy || review || !available
      button.querySelector('em').textContent = available ? 'Preview →' : 'Move mark'
    }
    leg.disabled = $('undo').disabled = $('local').disabled = busy || review
    for (const button of $('areas').querySelectorAll('button')) button.disabled = busy || review
    $('slider').disabled = busy || review || areas.length === areaLimit
    $('check').disabled = busy || !canAvoid()
    $('refresh').disabled = busy
  }
  function compare() {
    const list = $('choices')
    list.replaceChildren()
    eligible = clearChoices(part, areas, trackFor)
    $('alternatives').hidden = !eligible.length
    for (const choice of eligible) {
      const button = document.createElement('button')
      const name = document.createElement('strong')
      name.textContent = choice.label || 'Alternative'
      const action = document.createElement('em')
      action.textContent = 'Preview →'
      const detail = document.createElement('small')
      detail.textContent = [summary(choice), difference(choice), ...choice.warnings].join(' · ')
      button.append(name, action, detail)
      if (bulletin && nearWales(choice)) {
        const proposed = nearby(choice)
        const changes = reportChanges(hits, proposed)
        const badge = document.createElement('small')
        badge.className = 'traffic-count'
        badge.textContent =
          count(proposed.length, true) +
          (changes.added.length ? ' · ' + changes.added.length + ' new to route' : '')
        button.append(badge)
      }
      button.onclick = () => review(choice, button)
      list.append(button)
    }
    filterChoices()
  }
  // Keep the cards in place while the slider moves, even if none clears the circle.
  function filterChoices() {
    alternatives = !hit
      ? eligible
      : !canAvoid()
        ? []
        : eligible.filter((trip) => clearOf(trackFor(trip), { lat: hit.point[0], lon: hit.point[1] }))
  }
  function clearMark() {
    hit = null
    $('position').textContent = 'Choose a point'
    $('slider').value = 500
    $('slider').removeAttribute('aria-valuetext')
    for (const button of $('results').children) button.setAttribute('aria-pressed', 'false')
    filterChoices()
    controls()
  }
  on('locate', 'click', () => {
    $('slider').focus()
    $('position').scrollIntoView({ block: 'center' })
    info('Tap the drive or move the slider to mark an area.')
  })
  on('browse', 'click', () => {
    if (!bulletin) return $('refresh').click()
    const target = $('results').firstElementChild ?? $('refresh')
    target.focus()
    target.scrollIntoView({ block: 'center' })
  })
  on('clear', 'click', () => {
    clearMark()
    info('Mark cleared. Your trip is unchanged.')
    draw('all')
    $('slider').focus()
  })
  function mark(next, report) {
    if (request || preview || source) return
    if (areas.length === areaLimit) {
      info('Three areas marked. Remove one before adding another.')
      return
    }
    const { metres, remainingMetres, point, index } = next
    hit = { metres, remainingMetres, point, index }
    filterChoices()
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
      info(
        report
          ? 'Marked the nearest point on your drive, ' +
              distance(next.offsetMetres / 1000) +
              ' from the report. Check the road.'
          : alternatives.length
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
    previewPins = []
    if (!bulletin || !preview) return
    const proposed = nearby(preview.selected)
    const { shared, added, removed } = reportChanges(hits, proposed)
    previewPins = [...removed.map(({ report }) => ({ report, currentOnly: true })), ...proposed]
    const title = document.createElement('strong')
    title.textContent = count(proposed.length, true) + ' on proposed drive'
    const credit = document.createElement('p')
    credit.textContent = $('credit').textContent + ' · Partial coverage. Check dates and direction.'
    panel.append(title, credit)
    if (previewPins.length) credit.textContent += ' Choose a report to see it on the map.'
    for (const [label, group] of [
      ['Proposed drive only', added],
      ['Near both drives', shared],
      ['Current drive only', removed],
    ]) {
      for (const { report, metres } of group) {
        const note = document.createElement('button')
        if (group === removed) note.className = 'traffic-former'
        note.onclick = () => {
          if (bulletin && preview) inspectReport(report)
        }
        const heading = document.createElement('small')
        heading.textContent =
          label + ' · ' + distance(metres / 1000) + (group === shared ? ' along proposal' : ' along')
        note.append(heading, report.title, report.times ? ' · ' + report.times : '')
        panel.append(note)
      }
    }
  }
  function reports() {
    hits = nearby(part.selected)
    const counts = parts.map(({ selected }) => nearby(selected).length)
    for (const [i, name] of legNames.entries()) {
      const prefix = counts[i] ? count(counts[i]) + ' · ' : ''
      leg.options[i].textContent = i + 1 + ' · ' + prefix + name
    }
    const next = counts
      .map((_, i) => (leg.selectedIndex + i + 1) % parts.length)
      .find((i) => i !== leg.selectedIndex && counts[i])
    const jump = $('next-leg')
    jump.hidden = next === undefined
    jump.textContent = jump.hidden ? '' : 'Leg ' + (next + 1) + ' · ' + count(counts[next]) + ' →'
    jump.onclick = jump.hidden
      ? null
      : () => {
          leg.selectedIndex = next
          chooseLeg()
          leg.focus()
        }
    const detail = [part.selected.label, ...part.selected.warnings]
    if (bulletin && nearWales(part.selected)) detail.push(count(hits.length, true))
    $('detail').textContent = detail.filter(Boolean).join(' · ')
    compare()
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
    matches = new WeakMap()
    reports()
    $('status').textContent = message
    proposalReports(message)
    info(message)
    controls()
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
      info('Partial coverage. Check dates and direction. Times exclude traffic.')
      reports()
      draw()
      expiry = setTimeout(expire, bulletin.asOf + lifetime - Date.now() + 1)
      $('body').scrollTop = 0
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
        clearMark()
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
    hit = preview = returnTo = null
    $('current').textContent = summary(part.selected)
    $('position').textContent = 'Choose a point'
    $('slider').value = 500
    $('slider').removeAttribute('aria-valuetext')
    $('wales').hidden = !(part.choices ?? [part.selected]).some(nearWales)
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
  function review(choice, trigger, routes = alternatives) {
    if (!choice || !ready() || source || preview || !routes.includes(choice)) return
    returnTo = trigger
    if (hit) {
      if (!canAvoid()) return
      const [lat, lon] = hit.point
      const detours = [...areas, { lat, lon }]
      // Preserve all checked alternatives. Each gets the same restrictions
      // and undo history without mutating the original choices.
      const choices = routes.map((route) => {
        const trip = { ...route, journey: { ...route.journey, detours } }
        originals.set(trip, part)
        return trip
      })
      preview = { selected: choices[routes.indexOf(choice)], choices }
    } else preview = { selected: choice, choices: part.choices }
    const trip = preview.selected
    $('use').textContent = hit ? 'Use detour' : 'Use route'
    $('rules').hidden = !hit && !areas.length
    $('next').textContent = summary(trip)
    $('change').textContent = difference(trip)
    const notes = [trip.label, ...trip.warnings].filter(Boolean)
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
      review(choices[0], $('check'), choices)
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
  on('local', 'click', () => {
    if (alternatives.length === 1) review(alternatives[0], $('local'))
    else $('choices').querySelector('button:enabled')?.focus()
  })
  on('back', 'click', () => {
    preview = null
    controls()
    info('Your trip is unchanged.')
    draw('all')
    if (hit) draw('point')
    const target = returnTo?.isConnected ? returnTo : ($('choices').firstElementChild ?? $('slider'))
    target.focus()
  })
  on('use', 'click', () => commit(preview))
  on('undo', 'click', () => commit(originals.get(part.selected)))
  on('close', 'click', dismiss)
  document.addEventListener('visibilitychange', expire, { signal })
  dialog.addEventListener('cancel', dismiss, { signal })
  dialog.addEventListener(
    'close',
    () => {
      if (!dialog.open) dismiss()
    },
    { signal },
  )
  function dismiss() {
    if (dialog.open) dialog.close()
    request?.abort()
    source?.abort()
    clearTimeout(expiry)
    controller.abort()
    $('next-leg').onclick = null
    $('slider').removeAttribute('aria-valuetext')
    $('slider').value = 500
    for (const key of [
      'areas',
      'leg',
      'current',
      'choices',
      'detail',
      'next-leg',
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
  }
  chooseLeg()
}
