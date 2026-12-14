import { legAreas, drawAreas } from './detours.js'
import { roadAlerts } from './traffic.js'
import { drivingOptions } from './drive-options.js'
import { driveNotice } from './drive.js'
import { alongJourney } from './along.js'
import { OfflineEngine } from './lib/index.js'
import { unwrapLongitude } from './lib/geohash/geodesy.js'
import { placeField } from './controls.js'
import { endpoint, permission } from './maps.js'
import { regional, planTransit, timetableCredit, timetableNotice, walkNotice } from './metro.js'
import { transitStages } from './transit.js'
import { liveEngine, connection } from './services.js'
import { walkingNotes, walkingMinutes, walkingKm, remainingGaps } from './approach.js'
import { routerAvailable } from './recovery.js'
import { accessNote } from './guidance.js'
import { chooseAccess, selectedPoint, venueOutline, spreadMarkers } from './entrances.js'
import { journeyChoices } from './choices.js'
import { openJourney, openItinerary } from './journey.js'
import { stopEditor, fasterOrder, roadParts, combineParts, showParts } from './stops.js'
import { directionArrow, drawWalk, scheduledTime } from './trips.js'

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

/** A personal trip owns its stops, route comparisons and map layers.
 * No solo field, coordinate or route enters a group session or URL.
 */
export function directTrips(map, basemap, { enter, leave, canMeet, meet }) {
  const offline = new OfflineEngine()
  const layers = L.featureGroup()
  const editor = stopEditor(moveStop, retime)
  const fields = [$('from'), $('to'), ...editor.fields]
  const status = $('solo-status')
  // The first two slots stay bound to A and B. Stops occupy subsequent slots.
  const ends = [null, null]
  const ordered = () => [ends[0], ...ends.slice(2), ends[1]]
  const stays = () => editor.stays(ends.length - 2)
  const points = () => ordered().map(selectedPoint)
  let orderRequest, proposal
  function cancelOrder() {
    orderRequest?.abort()
    orderRequest = proposal = undefined
    $('order-result').textContent = ''
    $('apply-order').hidden = true
    $('optimise').disabled = false
  }
  function replaceStops(rows) {
    boxes.forEach((b) => b.cancel())
    invalidate()
    editor.write(rows)
    ends.splice(2, ends.length - 2, ...rows.map((row) => row.point))
    target = ends.findIndex((point) => !point)
    if (target < 0) target = 1
    paint()
  }
  function moveStop(index, delta) {
    const rows = editor.read(ends)
    if (!delta) rows.splice(index, 1)
    else rows.splice(index + delta, 0, rows.splice(index, 1)[0])
    replaceStops(rows)
    const focus = delta ? fields[index + delta + 2] : $('add-stop')
    focus.focus({ preventScroll: true })
  }
  $('add-stop').onclick = () => {
    if (!active || picking || ends.length >= fields.length) return
    replaceStops([...editor.read(ends), { point: null }])
    const field = fields[ends.length - 1]
    field.focus({ preventScroll: true })
    field.scrollIntoView({ block: 'nearest' })
  }
  $('optimise').onclick = async () => {
    if (loading || orderRequest || ends.length < 4 || !ends.every(Boolean)) return
    const token = revision,
      selectedMode = mode
    const result = $('order-result')
    cancelOrder()
    const job = new AbortController()
    orderRequest = job
    $('optimise').disabled = true
    try {
      const url = endpoint('valhalla')
      if (mode === 'drive' && avoid.length && !routerAvailable())
        throw Error('Driving options need ForgeSworn routing. Restore it or clear the trip.')
      if (
        !(await permission(
          'Compare stop orders?',
          url.host +
            ' will receive all ' +
            ends.length +
            ' points, your IP and ' +
            mode +
            ' mode in one road time request. Stop names and times stay here. Nothing moves unless you choose the suggested order.' +
            driveNotice(selectedMode === 'drive' ? avoid : [], true),
        ))
      )
        return
      if (job.signal.aborted || token !== revision || mode !== selectedMode) return
      result.textContent = 'Checking travel times…'
      const choice = await fasterOrder(
        liveEngine(url, null, undefined, avoid),
        points(),
        selectedMode,
        job.signal,
      )
      if (job.signal.aborted || token !== revision || mode !== selectedMode) return
      if (!choice) {
        result.textContent = 'No complete order found for this mode.'
        return
      }
      if (choice.saving < 60) {
        result.textContent = 'No order saves a full minute for this mode.'
        return
      }
      proposal = choice.order
      const text = Number.isFinite(choice.saving)
        ? 'Could save about ' + duration(Math.round(choice.saving / 60))
        : 'An order with a route for every leg'
      result.textContent =
        text +
        ' · ' +
        proposal.map((i) => ends[i + 2].name).join(' → ') +
        '. Check routes again after changing the order.'
      $('apply-order').hidden = false
    } catch {
      if (!job.signal.aborted) result.textContent = 'Could not compare stop orders. Try again later.'
    } finally {
      if (orderRequest === job) {
        orderRequest = undefined
        $('optimise').disabled = false
      }
    }
  }
  $('apply-order').onclick = () => {
    if (!proposal) return
    const rows = editor.read(ends)
    replaceStops(proposal.map((i) => rows[i]))
    $('get-routes').focus()
  }
  let active = false,
    target = 0,
    viewing = -1,
    picking,
    mode = 'walk',
    avoid = [],
    trips = {},
    options = {},
    roads = false,
    request,
    revision = 0,
    loading = false
  const transitButton = $('by-transit')
  const transitResults = $('regional-trip')
  let plans = [],
    selectedPlan,
    transitRequest
  function clearTransit() {
    transitRequest?.abort()
    transitRequest = undefined
    selectedPlan = undefined
    plans = []
    transitResults.hidden = true
    transitResults.replaceChildren()
  }
  const boxes = fields.map((field, i) =>
    placeField(field, $(field.id + '-list'), status, {
      hint: 'Search a place or tap the map.',
      near: () =>
        (i < 2 ? ends[1 - i] : (ends[i === 2 ? 0 : i - 1] ?? ends[1])) ||
        (map.getZoom() >= 9 ? { lat: map.getCenter().lat, lon: map.getCenter().wrap().lng } : null),
      select: (point) => choose(i, chooseAccess(point)),
      change() {
        target = i
        boxes.forEach((box, j) => {
          if (i !== j) box.cancel()
        })
        ends[i] = null
        invalidate()
        paint(false)
      },
    }),
  )
  fields.forEach((field, i) => {
    field.onfocus = () => {
      target = i
      boxes.forEach((box, j) => {
        if (i !== j) box.cancel()
      })
      field.select()
    }
  })
  function invalidate() {
    if ($('traffic').open) $('traffic').close()
    if ($('drive-prefs').open) $('drive-prefs').close()
    cancelOrder()
    clearTransit()
    viewing = -1
    revision++
    request?.abort()
    request = undefined
    trips = {}
    options = {}
    renderChoices()
    roads = loading = false
  }
  function choose(i, point) {
    if (!active) return
    boxes.forEach((box) => box.cancel())
    invalidate()
    ends[i] = point
    fields[i].value = point.name
    target = ends.findIndex((point) => !point)
    if (target < 0) target = i === 1 ? 0 : 1
    paint()
    if (!ends[target]) fields[target].focus({ preventScroll: true })
    else if (ends.length === 2) $('sheet').scrollTop = 0
    else $('travel-modes').scrollIntoView({ block: 'nearest' })
  }
  function pin(lat, lon, name, i = target) {
    if (picking) return
    if (viewing !== -1) return finishView()
    choose(i, { name: name ?? lat.toFixed(5) + ', ' + lon.toFixed(5), lat, lon })
  }
  const gaps = (trip) => trip.gaps && remainingGaps(trip.journey, trip.gaps)
  const total = (trip) => Math.ceil(trip.durationMinutes) + walkingMinutes(trip.journey)
  function arrive() {
    const trip = trips[mode],
      date = new Date($('solo-time').value)
    $('leave-time').textContent =
      trip && !trip.ferry && Number.isFinite(date.getTime())
        ? (roads ? 'Leave by ' : 'Approx. departure ') +
          clock.format(date.getTime() - total(trip) * 60000) +
          (trip.hasGap || gaps(trip)?.some(Boolean) ? ' · Allow extra time for access.' : '')
        : ''
  }
  $('solo-time').onchange = () => {
    if (selectedPlan || transitRequest) {
      clearTransit()
      paint(false)
      status.textContent = 'Arrival time changed. Choose Transit to check the new time.'
    } else {
      arrive()
      renderParts()
    }
  }
  function coords(lat, lon) {
    return [lat, unwrapLongitude(lon, ends[0]?.lon ?? lon)]
  }
  function fit() {
    const bounds = layers.getBounds()
    if (bounds?.isValid()) {
      const h = map.getSize().y
      map.fitBounds(bounds, {
        animate: false,
        maxZoom: viewing !== -1 ? 19 : ends.every(Boolean) ? 17 : 14,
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
  const list = $('path-list')
  const badges = []
  const doorMarkers = []
  const leaders = L.layerGroup()
  let rendered
  function select(trip) {
    if (!active || !options[mode]?.includes(trip) || trips[mode] === trip) return
    trips[mode] = trip
    const wasViewing = viewing !== -1
    viewing = -1
    paint(wasViewing)
  }
  function renderChoices() {
    const paths = options[mode]
    if (rendered !== paths) {
      rendered = paths
      list.replaceChildren()
      list.hidden = !paths || paths.length < 2
      if (list.hidden) return
      list.style.setProperty('--route', colours[mode])
      paths.forEach((path, i) => {
        const button = document.createElement('button')
        const number = document.createElement('span')
        number.textContent = String(i + 1)
        const info = document.createElement('span')
        const label = document.createElement('strong')
        label.textContent = path.label
        const detail = document.createElement('small')
        detail.textContent = [distance(path.distanceKm), ...path.tags, ...path.warnings].join(' · ')
        info.append(label, detail)
        const time = document.createElement('b')
        time.textContent = duration(path.durationMinutes)
        button.title = path.label
        button.setAttribute(
          'aria-label',
          ['Route ' + (i + 1), path.label, time.textContent, detail.textContent].join(', '),
        )
        button.append(number, info, time)
        button.onclick = () => select(path)
        list.append(button)
      })
    }
    for (const [i, button] of Array.from(list.children).entries())
      button.setAttribute('aria-pressed', String(paths[i] === trips[mode]))
  }
  function positionBadges() {
    if (!badges.length) return
    const size = map.getSize()
    const room = window.matchMedia('(max-width:460px)').matches ? 40 : 90
    const occupied = ends.map((p) => map.latLngToContainerPoint(coords(p.lat, p.lon)))
    for (const { marker, path } of badges) {
      const el = marker.getElement()
      if (!el) continue
      let visible = false
      for (const [lat, lon] of path.positions) {
        const ll = coords(lat, lon)
        const p = map.latLngToContainerPoint(ll)
        if (p.x < room / 2 || p.x > size.x - room / 2 || p.y < 64 || p.y > size.y - 90) continue
        if (occupied.some((other) => Math.abs(p.x - other.x) < room && Math.abs(p.y - other.y) < 38)) continue
        marker.setLatLng(ll)
        occupied.push(p)
        visible = true
        break
      }
      el.hidden = !visible
    }
  }
  map.on('moveend resize', positionBadges)
  function compare(trip) {
    const paths = options[mode]
    if (!paths || paths.length < 2) return
    for (const [i, path] of paths.entries()) {
      const selected = trip === path
      if (!selected) {
        const line = path.journey.path.map(([lat, lon]) => coords(lat, lon))
        L.polyline(line, { color: 'white', weight: 9, opacity: 0.92, interactive: false }).addTo(layers)
        L.polyline(line, {
          color: '#738198',
          weight: 5,
          opacity: 1,
          interactive: false,
          className: 'solo-alternate',
        }).addTo(layers)
        L.polyline(line, {
          color: 'transparent',
          weight: 17,
          bubblingMouseEvents: false,
          className: 'path-hit',
        })
          .on('click', () => select(path))
          .addTo(layers)
      }
      const title = 'Route ' + (i + 1) + ' · ' + path.label + ' · ' + duration(path.durationMinutes)
      const body = document.createElement('span')
      const time = document.createElement('span')
      time.textContent = duration(path.durationMinutes)
      body.append(time)
      const number = document.createElement('b')
      number.textContent = String(i + 1)
      body.prepend(number)
      if (selected) body.style.setProperty('--route', colours[mode])
      const icon = L.divIcon({
        className: 'route-badge' + (selected ? ' chosen' : ''),
        html: body,
        iconSize: [86, 34],
      })
      const marker = L.marker(coords(...path.positions[0]), {
        icon,
        title,
        autoPanOnFocus: false,
        bubblingMouseEvents: false,
      })
        .on('click', () => select(path))
        .addTo(layers)
      const el = marker.getElement()
      el.setAttribute('aria-label', title)
      el.setAttribute('aria-pressed', String(selected))
      el.onkeydown = (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          select(path)
          list.children[i]?.focus({ preventScroll: true })
        }
      }
      badges.push({ marker, path })
    }
    badges.sort((a, b) => Number(b.path === trip) - Number(a.path === trip))
    positionBadges()
  }
  function drawPart(trip, points) {
    const path = trip.journey ? trip.journey.path.map(([lat, lon]) => coords(lat, lon)) : points
    const colour = colours[mode]
    if (trip.journey) {
      if (ends.length === 2) compare(trip)
      L.polyline(path, { color: 'white', weight: 10, opacity: 0.95, interactive: false }).addTo(layers)
      for (const i of [0, 1]) {
        const walk = i ? trip.journey.walk : trip.journey.firstWalk
        if (walk)
          drawWalk(
            layers,
            walk.path.map(([lat, lon]) => coords(lat, lon)),
            i === 0,
          )
        const snap = path[i ? path.length - 1 : 0]
        if (gaps(trip)[i])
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
      interactive: options[mode]?.length > 1,
      bubblingMouseEvents: false,
      color: colour,
      weight: trip.journey ? 6 : 4,
      dashArray: trip.journey ? null : '6 8',
    }).addTo(layers)
    drawAreas(layers, trip.journey?.detours)
    if (trip.journey && (ends.length > 2 || options[mode]?.length === 1))
      directionArrow(map, layers, path.slice(Math.floor((path.length - 2) / 2)), colour, 'turn-arrow')
  }
  function draw(trip) {
    leaders.clearLayers()
    doorMarkers.length = 0
    badges.length = 0
    layers.clearLayers()
    if (viewing !== -1) return drawDoors(viewing)
    const points = ends.map((p) => p && coords(p.lat, p.lon))
    if (selectedPlan) {
      const stages = transitStages(
        { timetable: selectedPlan },
        (p) => coords(p.lat, p.lon),
        layers,
        '#147053',
      )
      renderTransit(stages)
    } else if (trip) {
      if (trip.parts) {
        const pins = ordered().map((p) => coords(p.lat, p.lon))
        trip.parts.forEach(({ selected }, i) => drawPart(selected, pins.slice(i, i + 2)))
      } else drawPart(trip, points)
    }
    points.forEach((p, i) => {
      if (!p) return
      const icon = L.divIcon({
        className: i >= 2 ? 'solo-pin stop-pin' : 'solo-pin',
        iconSize: [32, 32],
        html: i >= 2 ? String(i - 1) : i ? 'B' : 'A',
      })
      const pinMarker = L.marker(p, {
        icon,
        draggable: true,
        title: selectedPoint(ends[i]).name,
        alt: i >= 2 ? 'Stop ' + (i - 1) : i ? 'Destination' : 'Start',
      }).addTo(layers)
      pinMarker.getElement()?.classList.toggle('finish', i === 1)
      pinMarker.on('dragend', () => {
        const ll = pinMarker.getLatLng().wrap()
        pin(ll.lat, ll.lng, undefined, i)
      })
      const name = document.createElement('span')
      name.textContent = selectedPoint(ends[i]).name
      pinMarker.bindTooltip(name)
    })
  }
  // The access view reuses the same map. Inspecting choices never discards
  // checked paths. Changing the selected point invalidates all three modes.
  function changeDoor(i, index) {
    const place = ends[i]
    if (!place?.access?.[index] || index === place.entry) return
    const keepView = viewing === i
    invalidate()
    ends[i] = chooseAccess(place, index)
    if (keepView) viewing = i
    paint(!keepView)
  }
  function finishView() {
    if (picking) {
      close()
      $('review-entrances').focus({ preventScroll: true })
      return
    }
    const i = viewing
    viewing = -1
    paint()
    if (i !== -1) $(fields[i].id + '-view').focus({ preventScroll: true })
  }
  $('access-done').onclick = finishView
  const doors = fields.map((field, i) => {
    const menu = $(field.id + '-access')
    const button = $(field.id + '-view')
    let previous
    menu.onchange = () => changeDoor(i, menu.selectedIndex)
    button.onclick = () => {
      if (viewing === i) return finishView()
      boxes.forEach((box) => box.cancel())
      viewing = i
      paint()
    }
    return () => {
      const place = ends[i]
      if (previous !== place?.access) {
        previous = place?.access
        menu.replaceChildren()
        menu.parentElement.hidden = !previous
        previous?.forEach((entry, index) =>
          menu.add(new Option((index ? index + ' · ' : '') + entry.label, String(index))),
        )
      }
      if (previous) menu.selectedIndex = place.entry
      button.setAttribute('aria-pressed', String(viewing === i))
    }
  })
  const spreadDoors = () => spreadMarkers(map, doorMarkers, leaders)
  map.on('moveend resize', spreadDoors)
  function drawDoors(i) {
    const place = ends[i]
    const outline = venueOutline(place)
    if (outline.length)
      L.polyline(outline, {
        className: 'venue-outline',
        color: '#446456',
        weight: 2.5,
        opacity: 0.8,
        interactive: false,
      }).addTo(layers)
    for (const [n, door] of place.access.entries()) {
      const current = n === place.entry
      const icon = L.divIcon({
        className: 'door-pin' + (current ? ' current' : ''),
        iconSize: [32, 32],
        html: n ? String(n) : '•',
      })
      const marker = L.marker([door.lat, door.lon], {
        icon,
        title: door.label,
        zIndexOffset: current ? 1000 : 0,
        bubblingMouseEvents: false,
        autoPanOnFocus: false,
      })
        .on('click', () => changeDoor(i, n))
        .addTo(layers)
      doorMarkers.push(marker)
      const el = marker.getElement()
      el.setAttribute('aria-label', n ? door.title + ' · ' + door.offset : door.label)
      el.setAttribute('aria-pressed', String(current))
      el.onkeydown = (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return
        e.preventDefault()
        changeDoor(i, n)
        $(fields[i].id + '-access').focus({ preventScroll: true })
      }
    }
    spreadDoors()
  }
  function retime() {
    for (const m of modes) if (trips[m]?.parts) trips[m] = combineParts(trips[m].parts, stays())
    paint(false)
  }
  function renderParts() {
    const trip = trips[mode]
    showParts(trip, trip?.parts ? points() : [], stays(), {
      duration,
      distance,
      open: openPart,
      choose(i, choice) {
        trip.parts[i].selected = choice
        retime()
        fit()
      },
      zoom(i) {
        const path = trip.parts[i].selected.journey.path.map(([lat, lon]) => coords(lat, lon))
        map.fitBounds(path, { padding: [42, 42], maxZoom: 17, animate: false })
      },
    })
  }
  function paint(refit = true) {
    doors.forEach((render) => render())
    const ready = ends.every(Boolean)
    const multi = ends.length > 2
    if (ready && !roads) {
      const pins = ordered()
      for (const m of modes) {
        if (!multi) trips[m] = offline.measure(...ends, m)
        else
          trips[m] = combineParts(
            pins.slice(1).map((p, i) => ({ selected: offline.measure(pins[i], p, m) })),
            stays(),
          )
      }
    }
    const trip = trips[mode]
    const same =
      ready &&
      !roads &&
      (multi ? trip.parts.some((p) => p.selected.distanceKm < 0.01) : trip.distanceKm < 0.01)
    const navigable = !!trip?.journey || !!(roads && trip?.parts)
    $('stop-order').hidden = ends.length < 4 || !ready || same || viewing !== -1
    $('optimise').disabled = loading || !!orderRequest
    transitButton.hidden = multi || !ready || same || !ends.every(regional)
    transitButton.disabled = loading || !!transitRequest
    transitButton.setAttribute('aria-pressed', String(!!selectedPlan))
    transitButton.querySelector('strong').textContent = selectedPlan
      ? duration(selectedPlan.durationMinutes)
      : transitRequest
        ? '…'
        : 'Check'
    const title = mode[0].toUpperCase() + mode.slice(1)
    const walks = walkingNotes(trip?.journey)
    const note = trip
      ? duration(total(trip)) + ' · ' + distance(trip.distanceKm + walkingKm(trip.journey))
      : ''
    for (const m of modes) {
      const button = $('by-' + m)
      button.setAttribute('aria-pressed', String(!selectedPlan && m === mode))
      button.querySelector('strong').textContent = trips[m]
        ? duration(total(trips[m]))
        : roads
          ? 'Unavailable'
          : '—'
    }
    renderChoices()
    $('drive-options').hidden = mode !== 'drive' || !!selectedPlan || viewing !== -1 || !routerAvailable()
    $('drive-options').disabled = loading || !!transitRequest
    $('drive-label').textContent = avoid.length ? 'Avoid ' + avoid.join(', ') : 'Driving options'
    $('get-routes').hidden = navigable
    $('get-routes').disabled = !ready || same || loading
    $('get-routes').textContent = loading
      ? 'Checking routes…'
      : roads
        ? 'Try routes again'
        : 'Compare road routes'
    $('start-trip').hidden = !navigable
    const marked = mode === 'drive' && legAreas(trip).some(Boolean)
    $('road-alerts').textContent = marked ? 'Road alerts & detours · Active' : 'Road alerts & detours'
    $('road-alerts').hidden =
      mode !== 'drive' ||
      !roads ||
      !navigable ||
      loading ||
      viewing !== -1 ||
      !!selectedPlan ||
      !!transitRequest ||
      !routerAvailable()
    $('find-stop').hidden =
      !navigable ||
      loading ||
      ends.length >= fields.length ||
      viewing !== -1 ||
      !!selectedPlan ||
      !!transitRequest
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
    $('map-open').hidden = !navigable
    $('solo-summary').textContent = !ready
      ? target >= 2
        ? 'Choose stop ' + (target - 1)
        : target
          ? 'Choose a destination'
          : 'Choose a starting point'
      : !trip
        ? title + ' unavailable'
        : (roads
            ? (trip?.journey?.firstWalk ? 'Walk + ' : '') + title + (trip?.journey?.walk ? ' + walk' : '')
            : 'Direct estimate') +
          ' · ' +
          note
    status.textContent = !ready
      ? multi
        ? 'Choose a place for each stop or tap the map.'
        : 'Choose two places or tap the map.'
      : same
        ? multi
          ? 'Consecutive points need to be at least 10 m apart.'
          : 'Choose two different points.'
        : !roads
          ? 'Straight-line estimates · Roads and barriers excluded.'
          : !trip
            ? mode === 'drive' && avoid.length
              ? 'No matching drive found. Try fewer driving options.'
              : 'No route for this mode. Choose another or try again.'
            : 'Road route · ' + distance(trip.distanceKm) + ' · No live traffic.'
    if (multi && ready && trip && !same) {
      status.textContent +=
        ' ' +
        (trip.waiting ? 'Includes ' + duration(trip.waiting) + ' at stops.' : 'No time added at stops.') +
        (trip.hasGap ? ' Allow extra time for access.' : '')
    }
    if (trip?.warnings?.includes('Toll')) status.textContent += ' Includes a toll.'
    if (trip?.warnings?.includes('Rough surface')) status.textContent += ' Some surfaces may be rough.'
    if (trip?.ferry) status.textContent += ' Includes a ferry. Check sailings and fares.'
    if (trip && gaps(trip)?.some(Boolean)) status.textContent += ' ' + accessNote(gaps(trip))
    if (walks)
      status.textContent +=
        ' ' + walks + '.' + (options[mode]?.length > 1 ? ' Comparisons show road times only.' : '')
    if (trip?.journey && mode !== 'walk' && routerAvailable()) {
      const [first, last] = gaps(trip)
      if (first || last)
        status.textContent +=
          ' Open journey to check ' +
          (first && last ? 'both walks.' : first ? 'the first walk.' : 'the final walk.')
    }
    if (ends.some((p) => p?.entry)) status.textContent += ' Check entrance access and opening times.'
    transitResults.hidden = !selectedPlan || viewing !== -1
    if (selectedPlan || transitRequest) {
      $('map-open').hidden = $('start-trip').hidden = $('get-routes').hidden = list.hidden = true
      $('solo-arrival').hidden = false
      if (!basemap.live()) $('mode-label').textContent = 'On this device'
      status.textContent = selectedPlan
        ? 'Scheduled times · No live updates. ' +
          walkNotice(selectedPlan) +
          (roads ? '' : ' Other modes show straight-line estimates.')
        : 'Checking buses and trams…'
      if (selectedPlan)
        $('solo-summary').textContent =
          'Transit · ' +
          duration(selectedPlan.durationMinutes) +
          ' · Arrive ' +
          scheduledTime(selectedPlan.arrival, selectedPlan.departure)
    } else list.hidden = (options[mode]?.length ?? 0) < 2
    $('access-done').hidden = viewing === -1
    if (viewing !== -1) {
      const point = ends[viewing]
      const selected = point.access[point.entry]
      $('map-open').hidden = true
      $('solo-summary').textContent =
        (picking ? '' : (viewing >= 2 ? 'Stop ' + (viewing - 1) : viewing ? 'B' : 'A') + ' · ') +
        (selected.title || selected.label)
      status.textContent =
        'Numbers mark entrances on this map. The dot (•) marks the original pin. Check access and opening times.'
      if (picking) {
        $('door-times').replaceChildren(
          ...picking.times[point.entry].map(({ label, minutes, colour }) => {
            const row = document.createElement('li')
            row.textContent = label + ' ' + minutes + ' min'
            row.style.color = colour
            return row
          }),
        )
      }
    }
    if (selectedPlan)
      $('leave-time').textContent =
        'Leave by ' +
        clock.format(selectedPlan.departure) +
        ' · Arrive ' +
        scheduledTime(selectedPlan.arrival, selectedPlan.departure)
    else arrive()
    renderParts()
    draw(trip)
    if (refit) fit()
  }
  for (const m of modes)
    $('by-' + m).onclick = () => {
      clearTransit()
      cancelOrder()
      mode = m
      viewing = -1
      paint()
    }
  transitButton.onclick = async () => {
    if (transitRequest || loading || transitButton.hidden) return
    const token = revision
    const when = $('solo-time').value
    if (!(await permission('Check buses and trams?', timetableNotice, true)) || token !== revision || !active)
      return
    clearTransit()
    const request = new AbortController()
    transitRequest = request
    viewing = -1
    paint(false)
    try {
      const result = await planTransit(
        ends[0],
        ends[1],
        {
          mappedWalks: $('walk-map').checked,
          ...(when ? { arriveBy: Date.parse(when) } : { leaveAt: Date.now() }),
        },
        request.signal,
      )
      if (request.signal.aborted) return
      transitRequest = undefined
      plans = result
      selectedPlan = plans[0]
      paint()
      if (!selectedPlan)
        status.textContent =
          'No scheduled journey found within four hours. Try placing the pins at a public entrance or near a stop, or choose another time in the next three weeks.'
    } catch {
      if (request.signal.aborted) return
      transitRequest = undefined
      paint(false)
      status.textContent =
        'Timetable or walking map unavailable. Check your connection or try again with mapped walks unticked.'
    }
  }
  function renderTransit(stages) {
    const chosen = selectedPlan
    const short = (at) => scheduledTime(at, chosen.departure)
    transitResults.replaceChildren()
    plans.forEach((plan, i) => {
      const rides = plan.legs.filter((l) => l.mode !== 'WALK')
      const button = document.createElement('button')
      button.setAttribute('aria-pressed', String(plan === chosen))
      const times = document.createElement('strong')
      times.textContent = short(plan.departure) + '–' + scheduledTime(plan.arrival, plan.departure)
      const line = document.createElement('small')
      const n = rides.length - 1
      const walk = plan.legs
        .filter((l) => l.mode === 'WALK')
        .reduce((sum, l) => sum + l.arrival - l.departure, 0)
      line.textContent =
        rides.map((l) => (l.mode === 'BUS' ? 'Bus ' : 'Tram ') + l.service).join(' → ') +
        ' · ' +
        (n ? n + ' change' + (n > 1 ? 's' : '') : 'Direct') +
        (walk ? ' · ' + duration(walk / 60000) + ' walk' : '') +
        (plan.legs.some((l) => l.walk?.steps) ? ' · Steps' : '')
      button.append(times, duration(plan.durationMinutes), line)
      button.onclick = () => {
        selectedPlan = plan
        paint()
        transitResults.children[i].focus({ preventScroll: true })
      }
      transitResults.append(button)
    })
    const steps = document.createElement('ol')
    connection(chosen).legs.forEach(({ instruction }, i) => {
      const leg = chosen.legs[i]
      const li = document.createElement('li')
      if (leg.mode === 'WALK') li.className = 'walk'
      const item = document.createElement(stages[i].length ? 'button' : 'span')
      if (stages[i].length)
        item.onclick = () => map.fitBounds(stages[i], { padding: [36, 36], maxZoom: 17, animate: false })
      const time = document.createElement('small')
      const gap = i && Math.floor((leg.departure - chosen.legs[i - 1].arrival) / 60000)
      time.textContent =
        short(leg.departure) +
        '–' +
        scheduledTime(leg.arrival, leg.departure) +
        (gap ? ' · ' + gap + ' min wait to board' : '')
      item.append(time, instruction)
      li.append(item)
      steps.append(li)
    })
    transitResults.append(steps, timetableCredit())
  }
  $('reverse').onclick = () => {
    boxes.forEach((b) => b.cancel())
    invalidate()
    const rows = editor.read(ends).reverse()
    const from = fields[0].value
    fields[0].value = fields[1].value
    fields[1].value = from
    ends.splice(0, ends.length, ends[1], ends[0], ...rows.map((r) => r.point))
    editor.write(rows)
    target = ends[0] ? 1 : 0
    paint()
  }
  function reset() {
    invalidate()
    boxes.forEach((b) => b.reset())
    ends.splice(2)
    ends.fill(null)
    editor.write([])
    renderParts()
    doors.forEach((render) => render())
    target = 0
    mode = 'walk'
    avoid = []
    $('solo-time').value = ''
    $('leave-time').textContent = ''
    leaders.clearLayers()
    doorMarkers.length = 0
    badges.length = 0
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
  $('valhalla').addEventListener('change', () => {
    if (active) paint(false)
  })
  $('drive-options').onclick = () => {
    if (!active || picking || loading || mode !== 'drive' || !routerAvailable()) return
    cancelOrder()
    const token = revision
    drivingOptions({
      avoid,
      current: roads ? trips.drive : null,
      roads,
      points: roads ? points() : [],
      stays: stays(),
      area: basemap.area(),
      duration,
      distance,
      apply(filters, parts) {
        if (!active || token !== revision || mode !== 'drive') return
        avoid = filters
        if (parts) {
          if (parts.length === 1) {
            options.drive = parts[0].choices
            trips.drive = parts[0].selected
          } else trips.drive = combineParts(parts, stays())
        }
        revision++
        paint(!!parts)
      },
    })
  }
  $('get-routes').onclick = async () => {
    if (!ends.every(Boolean) || loading) return
    cancelOrder()
    let token = revision
    try {
      const url = endpoint('valhalla')
      if (avoid.length && !routerAvailable())
        throw Error('Driving options need ForgeSworn routing. Restore it or clear the trip.')
      if (
        !(await permission(
          'Compare road routes?',
          url.host +
            (ends.length > 2
              ? ' will receive all ' +
                ends.length +
                ' route points and your IP to compare walking, cycling and driving in up to ' +
                3 * (ends.length - 1) +
                ' requests. No names, stop times or group details.'
              : ' will receive both coordinates and your IP to calculate walking, cycling and driving routes. Three requests. No search text or group details.') +
            driveNotice(avoid),
        ))
      )
        return
      if (!active || token !== revision) return
      const service = liveEngine(url, null, undefined, avoid)
      request = new AbortController()
      const { signal } = request
      revision++
      token = revision
      loading = true
      const wasViewing = viewing !== -1
      viewing = -1
      paint(wasViewing)
      status.textContent = 'Comparing road routes…'
      const pins = points()
      const [from, to] = pins
      const answers = await Promise.all(
        modes.map(async (m) => {
          try {
            if (pins.length > 2) {
              const parts = await roadParts(service, pins, m, signal)
              return parts ? [m, parts] : null
            }
            const routes = await service.computeRoutes(from, to, m, signal)
            signal.throwIfAborted()
            const paths = journeyChoices(routes, to.name, m)
            return paths.length ? [m, paths] : null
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
      options = pins.length === 2 ? Object.fromEntries(found) : {}
      trips = Object.fromEntries(
        found.map(([m, paths]) => [m, pins.length === 2 ? paths[0] : combineParts(paths, stays())]),
      )
      roads = true
      if (!trips[mode] && !(mode === 'drive' && avoid.length)) mode = found[0][0]
      paint()
    } catch (error) {
      if (token !== revision) return
      loading = false
      paint(false)
      status.textContent = error.message
    }
  }
  $('road-alerts').onclick = () => {
    if (!active || picking || $('road-alerts').hidden || !routerAvailable()) return
    cancelOrder()
    const current = trips.drive,
      token = revision
    const parts = current.parts ?? [{ selected: current, choices: options.drive }]
    roadAlerts({
      parts,
      avoid,
      points: points(),
      area: basemap.area(),
      duration,
      distance,
      apply(index, replacement) {
        if (!active || revision !== token || trips[mode] !== current || !routerAvailable()) return
        if (current.parts) {
          const next = parts.slice()
          next[index] = replacement
          trips.drive = combineParts(next, stays())
        } else {
          trips.drive = replacement.selected
          options.drive = replacement.choices
        }
        revision++
        paint()
      },
    })
  }
  $('find-stop').onclick = () => {
    if (!active || picking || loading || !roads || !trips[mode] || ends.length >= fields.length) return
    const current = trips[mode],
      token = revision
    const parts = current.parts ?? [{ selected: current }]
    const old = Object.entries(trips).map(([key, trip]) => [key, trip.parts])
    alongJourney({
      avoid,
      areas: legAreas(trips.drive),
      points: points(),
      parts,
      mode,
      area: basemap.area(),
      duration,
      distance,
      arriveBy: Date.parse($('solo-time').value),
      stays: stays(),
      modes: old.map(([key]) => key),
      apply(index, place, stay, routes) {
        if (!active || token !== revision || current !== trips[mode]) return
        const rows = editor.read(ends)
        rows.splice(index, 0, { point: place, text: place.name, stay })
        const next = {}
        for (const [key, existing] of old) {
          if (!routes[key]) continue
          const parts = existing?.slice() ?? []
          parts.splice(index, 1, ...routes[key])
          next[key] = combineParts(
            parts,
            rows.map((r) => Number(r.stay)),
          )
        }
        boxes.forEach((b) => b.cancel())
        invalidate()
        editor.write(rows)
        ends.splice(2, ends.length - 2, ...rows.map((r) => r.point))
        target = 1
        trips = next
        roads = true
        paint()
        $('start-trip').focus({ preventScroll: true })
        $('start-trip').scrollIntoView({ block: 'nearest' })
      },
    })
  }
  $('map-open').onclick = $('start-trip').onclick = () => openPart(0)
  function openPart(index) {
    const trip = trips[mode]
    if (trip?.parts && roads) {
      const parts = trip.parts
      return openItinerary(
        { version: 2, index, stays: stays(), parts: parts.map((p) => p.selected.journey) },
        basemap.area(),
        {
          points: points(),
          arriveBy: Date.parse($('solo-time').value),
          onPart(i, next) {
            if (!active || trips[mode]?.parts !== parts) return
            parts[i].selected.journey = next
            retime()
          },
        },
      )
    }
    if (trip?.journey)
      openJourney(trip.journey, basemap.area(), {
        arriveBy: Date.parse($('solo-time').value),
        origin: selectedPoint(ends[0]),
        destination: selectedPoint(ends[1]),
        onWalk(key, walk) {
          if (!active || trips[mode] !== trip) return
          trip.journey = { ...trip.journey, [key]: walk }
          paint(false)
        },
      })
  }
  $('use-place').onclick = () => {
    const point = ends[1]
    const confirm = picking?.confirm
    if (!point || point.personal || !canMeet()) return
    close()
    if (confirm) confirm(point)
    else meet(selectedPoint(point))
  }
  function open() {
    if (active) return
    active = true
    basemap.localOnly()
    enter()
    layers.addTo(map)
    leaders.addTo(map)
    $('solo').hidden = $('solo-key').hidden = false
    $('sheet').scrollTop = 0
    paint()
  }
  // The group can inspect the destination without copying any starting points.
  function pickDoor(venue, times, confirm) {
    if (active || !canMeet()) return
    picking = { times, confirm }
    ends[1] = chooseAccess(venue, venue.entry)
    viewing = 1
    document.body.classList.add('picking-door')
    $('door-place').textContent = venue.name
    $('door-place').hidden = false
    $('door-estimates').hidden = false
    $('access-done').textContent = 'Cancel'
    $('use-place').textContent = 'Use this meeting point'
    open()
    $('planner-title').textContent = 'Where shall we meet?'
    $('to-access').focus({ preventScroll: true })
  }
  function close() {
    if (!active) return
    if (picking) {
      picking = undefined
      document.body.classList.remove('picking-door')
      $('door-place').textContent = ''
      $('door-place').hidden = true
      $('door-estimates').hidden = true
      $('door-times').replaceChildren()
      $('access-done').textContent = 'Done'
      $('use-place').textContent = 'Use this destination for my group'
    }
    active = false
    reset()
    leaders.remove()
    layers.remove()
    $('mode-label').textContent = basemap.area() ? 'Offline streets' : 'On this device'
    basemap.localOnly()
    $('solo').hidden = $('solo-key').hidden = true
    leave()
  }
  return {
    open,
    pickDoor,
    close,
    pin,
    fit,
    active: () => active,
    local() {
      if (picking) return finishView()
      invalidate()
      paint(false)
    },
  }
}
