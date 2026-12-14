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
import { chooseAccess, selectedPoint, venueOutline } from './entrances.js'
import { journeyChoices } from './choices.js'
import { openJourney } from './journey.js'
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
    viewing = -1,
    picking,
    mode = 'walk',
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
        ends[1 - i] ||
        (map.getZoom() >= 9 ? { lat: map.getCenter().lat, lon: map.getCenter().wrap().lng } : null),
      select: (point) => choose(i, chooseAccess(point)),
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
    target = 1 - i
    paint()
    if (!ends[target]) fields[target].focus({ preventScroll: true })
    else $('sheet').scrollTop = 0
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
          (gaps(trip)?.some(Boolean) ? ' · Allow extra time for access.' : '')
        : ''
  }
  $('solo-time').onchange = () => {
    if (selectedPlan || transitRequest) {
      clearTransit()
      paint(false)
      status.textContent = 'Arrival time changed. Choose Transit to check the new time.'
    } else arrive()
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
      const path = trip.journey ? trip.journey.path.map(([lat, lon]) => coords(lat, lon)) : points
      const colour = colours[mode]
      if (trip.journey) {
        compare(trip)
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
      if (trip.journey && options[mode]?.length === 1)
        directionArrow(map, layers, path.slice(Math.floor((path.length - 2) / 2)), colour, 'turn-arrow')
    }
    points.forEach((p, i) => {
      if (!p) return
      const icon = L.divIcon({ className: 'solo-pin', iconSize: [32, 32], html: i ? 'B' : 'A' })
      const pinMarker = L.marker(p, {
        icon,
        draggable: true,
        title: selectedPoint(ends[i]).name,
        alt: i ? 'Destination' : 'Start',
      }).addTo(layers)
      pinMarker.getElement()?.classList.toggle('finish', !!i)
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
    if (i !== -1) $((i ? 'to' : 'from') + '-view').focus({ preventScroll: true })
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
  // The marker anchor stays on the mapped point. Move only the numbered
  // button if two doors would share a tap target. A leader shows the offset.
  function spreadDoors() {
    if (!doorMarkers.length) return
    leaders.clearLayers()
    const seen = []
    const anchors = doorMarkers.map((marker) => map.latLngToContainerPoint(marker.getLatLng()))
    const { x: width, y: height } = map.getSize()
    for (const marker of doorMarkers) {
      const el = marker.getElement()
      if (!el) continue
      const origin = anchors[seen.length]
      let target = origin
      if (seen.some((p) => p.distanceTo(origin) < 40)) {
        search: for (let radius = 42; radius <= 126; radius += 42) {
          for (let n = 0; n < 16; n++) {
            const angle = (n * Math.PI) / 8
            const p = origin.add([Math.round(radius * Math.cos(angle)), Math.round(radius * Math.sin(angle))])
            if (p.x < 22 || p.y < 62 || p.x > width - 22 || p.y > height - 70) continue
            if (
              seen.some((other) => other.distanceTo(p) < 40) ||
              anchors.some((other) => other.distanceTo(p) < 36)
            )
              continue
            target = p
            break search
          }
        }
      }
      seen.push(target)
      const { x, y } = target.subtract(origin)
      el.style.translate = x + 'px ' + y + 'px'
      if (x || y) {
        const from = marker.getLatLng()
        const colour = '#185b40'
        L.polyline([from, map.containerPointToLatLng(target)], {
          weight: 2,
          color: colour,
          interactive: false,
        }).addTo(leaders)
        L.circleMarker(from, {
          radius: 3,
          fillColor: colour,
          fillOpacity: 1,
          weight: 1,
          color: 'white',
          interactive: false,
        }).addTo(leaders)
      }
    }
  }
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
  function paint(refit = true) {
    doors.forEach((render) => render())
    const ready = ends.every(Boolean)
    if (ready && !roads) for (const m of modes) trips[m] = offline.measure(...ends, m)
    const trip = trips[mode]
    const same = ready && !roads && trip.distanceKm < 0.01
    transitButton.hidden = !ready || same || !ends.every(regional)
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
    $('map-open').hidden = !trip?.journey
    $('solo-summary').textContent = !ready
      ? target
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
      ? 'Choose two places or tap the map.'
      : same
        ? 'Choose two different points.'
        : !roads
          ? 'Straight-line estimates · Roads and barriers excluded.'
          : !trip
            ? 'No route for this mode. Choose another or try again.'
            : 'Road route · ' + distance(trip.distanceKm) + ' · No live traffic.'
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
        (picking ? '' : (viewing ? 'B' : 'A') + ' · ') + (selected.title || selected.label)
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
    draw(trip)
    if (refit) fit()
  }
  for (const m of modes)
    $('by-' + m).onclick = () => {
      clearTransit()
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
    doors.forEach((render) => render())
    target = 0
    mode = 'walk'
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
      const wasViewing = viewing !== -1
      viewing = -1
      paint(wasViewing)
      status.textContent = 'Comparing road routes…'
      const [from, to] = ends.map(selectedPoint)
      const answers = await Promise.all(
        modes.map(async (m) => {
          try {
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
      options = Object.fromEntries(found)
      trips = Object.fromEntries(found.map(([m, paths]) => [m, paths[0]]))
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
  $('map-open').onclick = $('start-trip').onclick = () => {
    const trip = trips[mode]
    if (trip?.journey)
      openJourney(trip.journey, basemap.area(), {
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
