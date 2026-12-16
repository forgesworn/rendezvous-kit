import { drawAreas } from './detours.js'
import { driveNotice } from './drive.js'
import { routerAvailable } from './recovery.js'
import { endpoint, permission, placesAlong } from './maps.js'
import { liveEngine } from './services.js'
import { combineParts, legTimes, roadParts } from './stops.js'
import { selectedPoint, spreadMarkers } from './entrances.js'
import { localMap } from './journey.js'
import { detours } from './along-search.js'
import { unwrapLongitude } from './lib/geohash/geodesy.js'

const $ = (id) => document.getElementById('along-' + id)
const labels = { walk: 'Walk', cycle: 'Cycle', drive: 'Drive' }
const coordinate = ({ lat, lon }) => [lat, lon]
const clock = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
})

// Keep this map independent of live group tiles. Selecting or inspecting
// a place must never reveal it through a map movement.
function placeMap(signal, area, select) {
  const map = L.map('along-map', {
    minZoom: 1,
    maxZoom: 19,
    zoomSnap: 0.25,
    zoomAnimation: false,
    zoomControl: false,
    attributionControl: false,
  })
  L.control.zoom({ position: 'topright' }).addTo(map)
  localMap(map, area, signal, 'along-overview')
  const shapes = L.layerGroup().addTo(map)
  const leaders = L.layerGroup().addTo(map),
    markers = []
  const spread = () => spreadMarkers(map, markers, leaders, true)
  map.on('moveend resize', spread)
  let frame, previousLeg, previousRoute, bounds
  const fit = () => {
    if (frame)
      map.fitBounds(frame, {
        animate: false,
        maxZoom: 16,
        paddingTopLeft: [26, 24],
        paddingBottomRight: [60, 35],
      })
  }
  const size = new ResizeObserver(() => {
    if (!signal.aborted) {
      map.invalidateSize()
      fit()
    }
  })
  size.observe($('map'))
  $('fit').addEventListener('click', fit, { signal })
  signal.addEventListener(
    'abort',
    () => {
      size.disconnect()
      map.remove()
      $('map').replaceChildren()
    },
    { once: true },
  )
  return (leg, places, index, preview, zoom = false) => {
    for (const marker of markers) marker.remove()
    markers.length = 0
    const ref = leg.journey.path[0][1]
    const path = (points) => points.map(([lat, lon]) => [lat, unwrapLongitude(lon, ref)])
    function line(points, original = false) {
      const latlngs = path(points)
      L.polyline(latlngs, { weight: 8, color: 'white', interactive: false, opacity: 0.9 }).addTo(shapes)
      L.polyline(latlngs, {
        color: original ? '#766d64' : '#137356',
        weight: original ? 3 : 5,
        dashArray: original ? '5 7' : null,
        interactive: false,
      }).addTo(shapes)
      return latlngs
    }
    // A long leg can have 100,000 points. Reuse its two map strokes and
    // bounds while paging, filtering and selecting nearby places.
    if (leg !== previousLeg || (preview ?? null) !== previousRoute) {
      shapes.clearLayers()
      previousLeg = leg
      previousRoute = preview ?? null
      const road = line(leg.journey.path, !!preview)
      bounds = L.latLngBounds(road)
      if (preview)
        for (const [i, p] of preview.entries()) {
          const coords = line(p.selected.journey.path)
          bounds.extend(L.latLngBounds(coords))
          // Highlight any unrouted approach to the proposed stop.
          if (p.selected.gaps[1 - i]) {
            L.polyline([coords.at(i === 0 ? -1 : 0), coordinate(places[index])], {
              color: '#843e21',
              weight: 3,
              dashArray: '2 5',
              interactive: false,
            }).addTo(shapes)
          }
        }
      drawAreas(shapes, leg.journey.detours)
      for (const [point, color] of [
        [road[0], '#19382e'],
        [road.at(-1), '#c53f22'],
      ])
        L.circleMarker(point, {
          radius: 6,
          fillColor: color,
          fillOpacity: 1,
          color: 'white',
          weight: 2,
          interactive: false,
        }).addTo(shapes)
    }
    frame = L.latLngBounds(bounds.getSouthWest(), bounds.getNorthEast())
    const locations = path(places.map(coordinate))
    places.forEach((place, i) => {
      if (preview && index !== i) return
      const active = index === i
      const marker = L.marker(locations[i], {
        icon: L.divIcon({
          className: 'along-dot' + (active ? ' chosen' : ''),
          html: String(i + 1),
          iconSize: [30, 30],
        }),
        title: place.name,
        zIndexOffset: active ? 2000 : 0,
        keyboard: !preview,
        interactive: !preview,
      })
      marker.on('click', () => select(i)).addTo(map)
      markers.push(marker)
      marker.getElement().setAttribute('aria-label', place.name)
      frame.extend(locations[i])
    })
    if (zoom) map.setView(locations[index], Math.max(16, map.getZoom()), { animate: false })
    else fit()
    spread()
  }
}

/** Search one selected route. All changes are provisional until Add stop. */
export function alongJourney({
  avoid,
  areas = [],
  parts,
  points,
  stays,
  mode,
  modes,
  area,
  arriveBy,
  duration,
  distance,
  apply,
}) {
  const dialog = document.getElementById('along')
  if (dialog.open) return
  const session = new AbortController()
  const { signal } = session
  let results = [],
    places = [],
    index = 0,
    start = 0,
    leg = 0,
    search = 0,
    timer,
    job,
    preview,
    checked
  const comparisons = new Map()
  let cachedPlace, cachedRoutes
  const on = (id, fn, event = 'click') => $(id).addEventListener(event, fn, { signal })
  const info = (text) => ($('info').textContent = text)
  const selected = () => parts[leg].selected
  const ends = () => points.slice(leg, leg + 2)
  const body = dialog.querySelector('.along-body')
  const title = labels[mode]
  $('mode').textContent = title + ' · Stop finder'
  $('leg').replaceChildren(
    ...parts.map(
      (_, i) => new Option('Leg ' + (i + 1) + ' · ' + points[i].name + ' → ' + points[i + 1].name, String(i)),
    ),
  )
  $('leg').hidden = parts.length === 1
  $('query').value = ''
  $('section').selectedIndex = $('type').selectedIndex = 0
  $('radius').value = { walk: '300', cycle: '750', drive: '2000' }[mode]
  $('stay').replaceChildren(
    ...Array.from(document.getElementById('stay-1').options, (o) => o.cloneNode(true)),
  )
  dialog.showModal()
  const draw = placeMap(signal, area, select)
  function cancel() {
    job?.abort()
    job = undefined
    controls()
  }
  function controls() {
    $('browse').hidden = !!preview
    $('review').hidden = !preview
    $('apply').hidden = $('back').hidden = !preview
    $('compare').hidden = $('route').hidden = !!preview || !!job
    $('compare').disabled = !places.length || !!checked
    $('compare').textContent = checked ? 'Times checked' : 'Compare times'
    $('cancel').hidden = !job
    $('route').disabled = !places.length
    $('route').textContent = places.length ? 'Route via ' + (index + 1) + ' →' : 'Route via stop'
    $('browse').inert = !!job
  }
  function select(i) {
    if (job || !places[i] || preview) return
    index = i
    highlight()
    draw(selected(), places, index, null, true)
    $('hit-' + i).scrollIntoView({ block: 'nearest' })
  }
  function highlight() {
    controls()
    places.forEach((_, i) => $('hit-' + i).setAttribute('aria-pressed', String(index === i)))
  }
  function list() {
    const nodes = places.map((place, i) => {
      const button = document.createElement('button')
      button.id = 'along-hit-' + i
      const number = document.createElement('span')
      number.textContent = i + 1
      const name = document.createElement('strong')
      name.textContent = place.name
      const note = document.createElement('small')
      note.textContent =
        distance(place.along / 1000) +
        ' in · ' +
        distance(place.offset / 1000) +
        ' off route' +
        (place.entry ? ' · Main entrance' : '')
      const time = document.createElement('b')
      time.textContent = checked
        ? checked[i] === null
          ? 'Unknown'
          : checked[i]
            ? '≈ +' + checked[i] + ' min'
            : '≈ +0 min'
        : place.venueType === 'cafe'
          ? 'Café'
          : place.venueType.replaceAll('_', ' ')
      button.append(number, name, note, time)
      button.onclick = () => select(i)
      return button
    })
    $('results').replaceChildren(...nodes)
    $('pages').hidden = results.length <= 4
    $('count').textContent =
      start +
      1 +
      '–' +
      (start + places.length) +
      ' of ' +
      results.length +
      (results.length === 40 ? ' shortlisted' : '')
    $('prev').disabled = start === 0
    $('next').disabled = start + 4 >= results.length
    highlight()
    draw(selected(), places, index)
  }
  const compared =
    'Extra time vs a direct trip, excluding stays, access and traffic. Check the route before adding.'
  function page(at) {
    start = at
    index = 0
    checked = comparisons.get(at)
    places = results.slice(start, start + 4)
    list()
    info(
      checked
        ? compared
        : places.length
          ? 'Distance from route is straight-line. Tap a place to zoom.'
          : 'No places here. Try a wider distance or another filter.',
    )
    body.scrollTop = 0
  }
  function find(delay = 0) {
    cancel()
    clearTimeout(timer)
    const token = ++search
    leg = Number($('leg').value)
    results = places = []
    checked = undefined
    comparisons.clear()
    cachedPlace = cachedRoutes = undefined
    list()
    info('Searching the local directory…')
    timer = setTimeout(async () => {
      try {
        const found = await placesAlong({
          path: selected().journey.path,
          pins: points,
          types: $('type').value.split(',').filter(Boolean),
          metres: Number($('radius').value),
          query: $('query').value.trim(),
          section: Number($('section').value),
        })
        if (signal.aborted || token !== search) return
        results = found
        page(0)
      } catch {
        if (!signal.aborted && token === search)
          info('Place directory unavailable. Try another filter to retry.')
      }
    }, delay)
  }
  function retime() {
    const addition = preview[mode],
      after = [...parts],
      delays = [...stays]
    const pause = Number($('stay').value)
    after.splice(leg, 1, ...addition)
    delays.splice(leg, 0, pause)
    const old = combineParts(parts, stays)
    const trip = combineParts(after, delays)
    const timed = Number.isFinite(arriveBy) && !trip.ferry
    const { legs, fmt } = legTimes(trip, delays, arriveBy)
    const [start, arrive] = legs[leg],
      [leave, end] = legs[leg + 1]
    $('in-label').textContent = timed ? 'Arrive at stop' : 'To stop'
    $('out-label').textContent = timed ? 'Leave stop' : 'From stop'
    $('in').textContent = timed ? fmt.format(arrive * 60000) : duration(arrive - start)
    $('out').textContent = timed ? fmt.format(leave * 60000) : duration(end - leave)
    const delta = trip.durationMinutes - old.durationMinutes
    $('change').textContent = delta
      ? duration(Math.abs(delta)) + (delta < 0 ? ' quicker' : ' extra') + (pause ? ' including stay' : '')
      : 'Same journey time'
    const when = timed ? ' · Leave by ' + clock.format(arriveBy - trip.durationMinutes * 60000) : ''
    $('detail').textContent =
      'Whole trip · ' + duration(trip.durationMinutes) + ' · ' + distance(trip.distanceKm) + when
    const warnings = [...trip.warnings]
    if (trip.hasGap) warnings.push('Access time extra')
    if (selected().journey.firstWalk || selected().journey.walk)
      warnings.push('Recheck walks on the replaced leg')
    const missing = modes.filter((m) => !preview[m])
    if (missing.length)
      warnings.push('Unavailable via this stop: ' + missing.map((m) => labels[m]).join(', '))
    $('caution').textContent = warnings.join(' · ')
  }
  function review(routes) {
    preview = routes
    $('place').textContent = selectedPoint(places[index]).name
    $('access').textContent = 'Between ' + points[leg].name + ' and ' + points[leg + 1].name
    controls()
    retime()
    draw(selected(), places, index, routes[mode])
    body.scrollTop = 0
    info('Green shows the new route. Check access and opening times. No live traffic.')
    $('back').focus({ preventScroll: true })
  }
  async function check(compare) {
    const place = places[index]
    if (!place || job || preview) return
    if (!compare && cachedPlace === place) return review(cachedRoutes)
    const request = new AbortController()
    job = request
    const ready = () => !signal.aborted && !request.signal.aborted && dialog.open
    try {
      const url = endpoint('valhalla')
      const marked = areas[leg]
      if (
        (avoid?.length || marked) &&
        (compare ? mode === 'drive' : modes.includes('drive')) &&
        !routerAvailable()
      )
        throw Error('Driving options need routing from your service.')
      const detail = compare
        ? ' coordinates for both ends of this leg, the ' +
          (places.length === 1 ? 'place' : places.length + ' places') +
          ' on screen and ' +
          title +
          ' mode for one time comparison. Estimates compare with a direct trip between those endpoints.'
        : ' the coordinates of both leg ends and this stop to check ' +
          modes.map((m) => labels[m]).join(', ') +
          ' in up to ' +
          modes.length * 2 +
          ' route requests. You can review the change before adding this stop.'
      if (
        !(await permission(
          compare ? 'Compare detours?' : 'Check routes via this stop?',
          url.host +
            ' will receive your IP and' +
            detail +
            ' No names, search filters or stay times.' +
            (marked && !compare
              ? ' Both driving requests include the centres of the marked areas on this leg.'
              : '') +
            (marked && compare && mode === 'drive' ? ' Time estimates ignore marked areas.' : '') +
            driveNotice((compare ? mode === 'drive' : modes.includes('drive')) ? avoid : [], compare),
        )) ||
        !ready()
      )
        return
      controls()
      info(compare ? 'Checking detours…' : 'Checking the two new legs…')
      const service = liveEngine(url, null, undefined, avoid)
      if (compare) {
        const times = await detours(service, ends(), places, mode, request.signal)
        if (!ready()) return
        if (times.every((t) => t === null)) throw Error('Unavailable')
        checked = times
        comparisons.set(start, times)
        list()
        info(compared)
      } else {
        const [from, to] = ends()
        const via = selectedPoint(place)
        const pairs = await Promise.all(
          modes.map(async (m) => [
            m,
            await roadParts(service, [from, via, to], m, request.signal, [marked, marked]).catch(() => null),
          ]),
        )
        if (!ready()) return
        const routes = Object.fromEntries(pairs)
        if (!routes[mode]) throw Error('No route')
        cachedPlace = place
        cachedRoutes = routes
        review(routes)
      }
    } catch {
      if (ready())
        info(
          compare
            ? 'Could not compare times. Try a single place.'
            : 'Could not check this route. Your trip is unchanged.',
        )
    } finally {
      if (job === request) {
        job = undefined
        controls()
      }
    }
  }
  on('compare', () => check(true))
  on('route', () => check(false))
  on('cancel', () => {
    cancel()
    info('Check cancelled. Your trip is unchanged.')
  })
  on('apply', () => {
    if (!preview) return
    const place = places[index],
      stay = Number($('stay').value)
    dialog.close()
    apply(leg, place, stay, preview)
  })
  on('back', () => {
    preview = undefined
    controls()
    draw(selected(), places, index)
    info('Choose another place or return to your route.')
    $('hit-' + index).focus()
  })
  for (const field of ['type', 'section', 'radius', 'leg']) on(field, () => find(), 'change')
  on('query', () => find(180), 'input')
  on('stay', retime, 'change')
  on('prev', () => page(start - 4))
  on('next', () => page(start + 4))
  on('close', () => dialog.close())
  const close = () => {
    job?.abort()
    dialog.close()
  }
  window.addEventListener('pagehide', close, { signal })
  window.addEventListener('hashchange', close, { signal })
  dialog.addEventListener(
    'close',
    () => {
      clearTimeout(timer)
      job?.abort()
      session.abort()
      for (const id of [
        'leg',
        'info',
        'place',
        'access',
        'change',
        'detail',
        'results',
        'caution',
        'count',
        'in',
        'out',
      ])
        $(id).replaceChildren()
      $('query').value = ''
      $('stay').replaceChildren()
    },
    { once: true },
  )
  find()
}
