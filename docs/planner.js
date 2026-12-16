import { directTrips } from './direct.js'
import { installService } from './service-ui.js'
import { accessPoints, selectedPoint } from './entrances.js'
import { assessPlaces, priorityWinners, roadCandidates } from './shortlist.js'
import { installMap, localVenues, nearby, endpoint, permission } from './maps.js'
import { journeyFor } from './guidance.js'
import { openJourney, savedJourneys } from './journey.js'
import { regional, timetableNotice } from './metro.js'
import { transitStages, transitPlayback } from './transit.js'
import { walkTime } from './approach.js'
import { departureMinutes, departures, directionArrow, drawWalk, recordMatrix, routeSteps } from './trips.js'
import { mapControls, placeControls, sections } from './controls.js'
import { prepareRoute } from './map/index.js'
import { midpointFromCoordsMulti } from './lib/geohash/core.js'
import { liveEngine, details, showDestination } from './services.js'
import { collaboration } from './together.js'
import { internationalTrips, localArea } from './international.js'
import { createGTagLadder } from './lib/geohash/nostr.js'
import { unwrapLongitude } from './lib/geohash/geodesy.js'
import {
  OfflineEngine,
  CachedEngine,
  rankVenues,
  findRendezvous,
  compareJourneys,
  intersectPolygonsAll,
} from './lib/index.js'
import { decode, encode, bounds } from './lib/geohash/core.js'

const $ = (id) => document.getElementById(id)
installService()
const colours = ['#6652b6', '#007962', '#bb610b', '#b73355', '#245fad']
const modes = { walk: 'Walk', cycle: 'Cycle', drive: 'Drive', public_transit: 'Transit' }
const engine = new CachedEngine(new OfflineEngine())
const icons = {
  walk: '<circle cx="14" cy="4" r="2"/><path d="M6 13l2-4 5-2 3 5 4 1M13 8l-2 6 5 3 1 5M11 14l-3 5-4 2"/>',
  cycle:
    '<circle cx="5" cy="16" r="4"/><circle cx="19" cy="16" r="4"/><path d="M5 16l5-8 4 8H5M10 8H7m7 8 3-9m2 9-3-12h-3"/>',
  drive: '<path d="M3 18h18v-7l-3-6H6l-3 6zm0-7h18M6 14h2m8 0h2M5 19v2m14-2v2"/>',
}
const riders = [
  {
    label: 'Alice',
    lat: 51.508,
    lon: -0.14,
    mode: 'cycle',
    x: 20,
    y: 22,
    d: 'M143 120 180 183Q182 188 189 186L293 151Q299 149 301 156L339 255Q340 263 345 266',
  },
  {
    label: 'Ben',
    lat: 51.499,
    lon: -0.108,
    mode: 'walk',
    x: 82,
    y: 29,
    d: 'M577 157 510 131Q503 128 501 136L457 249Q454 257 444 256L395 249 345 266',
  },
  {
    label: 'Clara',
    lat: 51.471,
    lon: -0.133,
    mode: 'drive',
    x: 41,
    y: 82,
    d: 'M286 443 301 389Q305 378 299 366L267 284Q265 277 272 275L339 252 345 266',
  },
]
const coffee = { name: 'Coffee', lat: 51.502, lon: -0.12, venueType: 'cafe' }
for (const [i, rider] of riders.entries()) {
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'g')
  path.innerHTML =
    '<path d="' +
    rider.d +
    '" stroke="#fffaf2" stroke-width="13"/><path d="' +
    rider.d +
    '" stroke="' +
    colours[i] +
    '" stroke-width="8"/><path class="track" d="' +
    rider.d +
    '" stroke="#ffffffbb" stroke-width="2"/>'
  path.setAttribute('fill', 'none')
  path.setAttribute('stroke-linejoin', 'round')
  $('routes').append(path)
  const button = document.createElement('button')
  button.className = 'rider'
  button.style.cssText = '--person:' + colours[i] + ';left:' + rider.x + '%;top:' + rider.y + '%'
  $('riders').append(button)
  const render = async () => {
    const [choice] = await rankVenues(engine, [coffee], { participants: riders, maxTimeMinutes: 120 })
    const title = rider.label + ' · ' + modes[rider.mode]
    const mins = Math.max(1, Math.round(choice.travelTimes[rider.label]))
    button.setAttribute('aria-label', title + ', ' + mins + ' min. Change transport')
    button.innerHTML =
      '<span class="icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round">' +
      icons[rider.mode] +
      '</svg></span><span>' +
      rider.label +
      '<small>' +
      modes[rider.mode] +
      ' · ' +
      mins +
      ' min</small></span>'
  }
  button.onclick = () => {
    const list = Object.keys(icons)
    rider.mode = list[(list.indexOf(rider.mode) + 1) % list.length]
    render()
  }
  render()
}

const map = L.map('map', {
  maxZoom: 20,
  minZoom: 1,
  scrollWheelZoom: false,
  zoomControl: false,
  zoomAnimation: false,
  zoomSnap: 0.25,
})
window._map = map
L.control.zoom({ position: 'topright' }).addTo(map)
map.setView([24, 4], 1.5, { animate: false })
const basemap = installMap(map)
savedJourneys(basemap)
const collapse = mapControls(map, fit)
const jumpTo = sections(map)
const clearSearch = placeControls(
  add,
  () => custom && !direct.active(),
  () => (points.length ? approximate(points[0]) : null),
)
const markers = L.layerGroup().addTo(map)
const journeys = L.layerGroup().addTo(map)
const highlight = L.layerGroup().addTo(map)
function clearHighlight() {
  highlight.clearLayers()
  $('map').classList.remove('preview-route')
  $('turn-card').hidden = true
  $('turn-text').textContent = $('turn-index').textContent = ''
  $('place-card').hidden = false
  $('steps').querySelector('[aria-current]')?.removeAttribute('aria-current')
}
function moveTurn(delta) {
  const active = $('steps').querySelector('button[aria-current]')
  if (!active) return
  const fold = active.closest('details')
  const choices = [...fold.querySelectorAll('li button')]
  const next = choices[choices.indexOf(active) + delta]
  if (!next) return
  fold.open = true
  next.click()
}
$('previous-turn').onclick = () => moveTurn(-1)
$('next-turn').onclick = () => moveTurn(1)
$('close-turn').onclick = () => {
  const active = $('steps').querySelector('button[aria-current]')
  fit()
  active?.focus({ preventScroll: true })
}
function focusRoute(path, colour, button) {
  clearHighlight()
  button.setAttribute('aria-current', 'step')
  $('map').classList.add('preview-route')
  if (pinned) setPin(false)
  $('search-view').hidden = true
  if (button.closest('li')) {
    const fold = button.closest('details')
    const choices = [...fold.querySelectorAll('li button')]
    const index = choices.indexOf(button)
    $('turn-card').hidden = false
    $('place-card').hidden = true
    $('previous-turn').disabled = !index
    $('next-turn').disabled = index === choices.length - 1
    const person = fold.querySelector('summary').textContent.split(' · ')[0]
    const length = button.querySelector('small')?.textContent
    $('turn-index').style.color = colour
    $('turn-index').textContent = [person, index + 1 + ' of ' + choices.length, length]
      .filter(Boolean)
      .join(' · ')
    $('turn-text').textContent = button.firstChild.textContent
    directionArrow(map, highlight, path, colour)
    const rect = button.getBoundingClientRect()
    const top = $('jump').getBoundingClientRect().bottom
    const bottom = $('sheet').getBoundingClientRect().bottom
    if (rect.top < top || rect.bottom > bottom) $('sheet').scrollTop += rect.top - top - 12
  }
  L.polyline(path, { color: 'white', weight: 11, interactive: false }).addTo(highlight)
  L.polyline(path, { color: colour, weight: 7, className: 'turn-highlight', interactive: false }).addTo(
    highlight,
  )
  L.circleMarker(path[0], {
    radius: 7,
    color: 'white',
    fillColor: colour,
    fillOpacity: 1,
    interactive: false,
  }).addTo(highlight)
  map.fitBounds(path, {
    paddingTopLeft: [40, Math.min(85, map.getSize().y * 0.3)],
    paddingBottomRight: [
      40,
      Math.min(
        map.getSize().y * 0.45,
        44 + ($('turn-card').hidden ? $('place-card') : $('turn-card')).offsetHeight,
      ),
    ],
    maxZoom: 18,
    animate: false,
  })
  if (!$('desk').classList.contains('expanded')) $('desk').scrollIntoView({ block: 'start' })
}
const zones = L.layerGroup().addTo(map)
const layerToggles = { zones }
for (const [id, layer] of Object.entries(layerToggles)) {
  $(id).onclick = () => {
    const enabled = $(id).getAttribute('aria-pressed') !== 'true'
    $(id).setAttribute('aria-pressed', enabled)
    if (enabled) layer.addTo(map)
    else map.removeLayer(layer)
    if (roadReach) fit(enabled)
  }
}
let candidates = [],
  pinned = false,
  searchRequest,
  action,
  routed = false,
  roadReach = null,
  paths = [],
  savedGroup = null,
  routesRequest,
  votes = new Map()
let meeting = null
function recipient(place) {
  meeting = place
  document.body.classList.toggle('recipient', !!meeting)
  $('arrive-by').readOnly = !!meeting
  $('when').readOnly = !!meeting
  $('clear').textContent = meeting ? 'New group' : 'Reset'
  $('jump-starts').textContent = meeting ? 'My start' : 'Starts'
}
let checked = null
let alternatives = [],
  offset = 0
const estimates = new WeakMap()
const comparisons = new WeakMap()
const shapes = new Map()
const lines = []
const destinationId = (v) =>
  v.venueType === 'centroid' ? 'centre|' + sharedHash(v) : [v.lat, v.lon, v.name].join('|')
const empty = { id: '', venues: [], venueTypes: [] }
function keepGroup() {
  if (custom) savedGroup = { points, candidates, sample, votes }
}
const ids = [
  'bristol',
  'london',
  'edinburgh',
  'east-midlands',
  'severn-estuary',
  'lake-district',
  'thames-estuary',
  'manchester',
]
let sample,
  points = [],
  ranked = [],
  custom = false,
  revision = 0,
  selected = 0,
  budget = 0
const strategies = {
  min_max: ['Longest', 'Give the person travelling furthest a shorter trip.'],
  min_total: ['Total', 'Spend fewer minutes travelling as a group.'],
  min_variance: ['Spread', 'Make journey times as similar as possible.'],
}
function approximate(p) {
  const hash = participant(p).geohash
  return hash ? decode(hash) : p
}
const meridian = () => (points.length ? approximate(points[0]).lon : 0)
const ll = (p) => [p.lat, unwrapLongitude(p.lon, meridian())]
const geometry = (p) => ({ type: 'Feature', properties: {}, geometry: p })
const toggle = (id, on) => $(id).setAttribute('aria-pressed', String(on))
function fit(reach = false) {
  if (direct.active()) return direct.fit()
  clearHighlight()
  const locations = [...points.map(approximate), ...ranked.map((r) => r.venue)]
  if (paths.some(Boolean) && reach !== true) {
    const extent = L.latLngBounds(locations.map(ll))
    for (const parts of paths)
      if (parts) {
        for (const point of parts.road ?? []) extent.extend(point)
        for (const stage of parts.stages ?? []) for (const point of stage) extent.extend(point)
        for (const point of parts.foot ?? []) extent.extend(point)
      }
    map.fitBounds(extent, {
      paddingTopLeft: [52, 84],
      paddingBottomRight: [52, 114],
      maxZoom: 16,
      animate: false,
    })
    return
  }
  if (roadReach && map.hasLayer(zones)) {
    const extent = L.latLngBounds(locations.map(ll))
    for (const ring of roadReach) for (const [lon, lat] of ring.coordinates[0]) extent.extend([lat, lon])
    map.fitBounds(extent, { padding: [30, 40], maxZoom: 16, animate: false })
    return
  }
  if (locations.length)
    map.fitBounds(locations.map(ll), {
      paddingTopLeft: [48, 81],
      paddingBottomRight: [48, 114],
      maxZoom: 16,
      animate: false,
    })
}
$('extent').onclick = fit

function participant(p) {
  const { lat, lon, label, mode, maxTimeMinutes } = p
  const hash = custom && $('coarse').checked ? p.geohash?.slice(0, 6) || encode(lat, lon, 6) : p.geohash
  return { ...(hash ? { geohash: hash } : { lat, lon }), label, mode, maxTimeMinutes, weight: p.weight ?? 1 }
}
// The directions view borrows the viewport, never the group's data.
let returnView
const direct = directTrips(map, basemap, {
  enter() {
    clearSearch()
    setPin(false)
    resetPlayer()
    clearHighlight()
    returnView = {
      centre: map.getCenter(),
      zoom: map.getZoom(),
      scroll: $('sheet').scrollTop,
      overlays: [markers, journeys, zones, highlight].filter((layer) => map.hasLayer(layer)),
    }
    for (const layer of returnView.overlays) layer.remove()
    toggle('show', false)
    toggle('custom', false)
    toggle('direct', true)
    $('planner-title').textContent = 'Where to?'
    $('map').setAttribute('aria-label', 'Map of your journey')
    document.body.classList.add('direct-view')
    map.invalidateSize({ pan: false })
  },
  leave() {
    document.body.classList.remove('direct-view')
    map.invalidateSize({ pan: false })
    toggle('direct', false)
    toggle('show', !custom)
    toggle('custom', custom)
    $('planner-title').textContent = 'Where shall we meet?'
    $('map').setAttribute('aria-label', 'Map of starting points and candidate venues')
    for (const layer of returnView.overlays) layer.addTo(map)
    map.setView(returnView.centre, returnView.zoom, { animate: false })
    spacePins()
    $('sheet').scrollTop = returnView.scroll
    returnView = null
  },
  canMeet: () => custom && !meeting && points.length >= 2,
  meet({ lat, lon, name }) {
    pinPlace(lat, lon, name).then(() => jumpTo('trips'))
  },
})
$('direct').onclick = $('direct-link').onclick = () => {
  if (!meeting) direct.open()
}
function changeTo(index) {
  direct.close()
  keepGroup()
  candidates = []
  votes = new Map()
  clearSearch()
  sample = trips[(index + trips.length) % trips.length]
  $('scenario').selectedIndex = trips.indexOf(sample)
  budget = sample.maxTimeMinutes
  points = sample.participants.map((p) => ({ ...p, mode: sample.mode, maxTimeMinutes: budget }))
  document
    .querySelectorAll('.example')
    .forEach((el, i) => el.setAttribute('aria-pressed', String(trips[i] === sample)))
  setView(false)
}
function setView(edit) {
  custom = edit
  setPin(false)
  $('sheet').scrollTop = 0
  clearFilter()
  basemap.backdrop.replace()
  $('sample').hidden = edit
  $('group').hidden = !edit
  $('adapt').hidden = edit
  toggle('show', !edit)
  toggle('custom', edit)
  if (edit) {
    renderPeople()
    $('filter-box').hidden = !candidates.length
  }
  $('discover').hidden = !edit || points.length < 2
  return update(true)
}
$('show').onclick = () => changeTo(Math.max(0, trips.indexOf(sample)))
function openGroup() {
  direct.close()
  if (custom) return
  const saved = savedGroup ?? { points: [], candidates: [], sample: empty, votes: new Map() }
  points = saved.points
  candidates = saved.candidates
  sample = saved.sample
  votes = saved.votes
  if (!points.length) map.setView([24, 4], 1.5)
  setView(true)
}
$('custom').onclick = $('start').onclick = $('planner-nav').onclick = openGroup
$('start-here').onclick = () => {
  openGroup()
  $('planner').scrollIntoView()
  $('locate').click()
}
$('adapt').onclick = () => {
  candidates = []
  sample = empty
  setView(true)
}
$('back').onclick = () => changeTo(trips.indexOf(sample) - 1)
$('forward').onclick = () => changeTo(trips.indexOf(sample) + 1)
$('scenario').onchange = () => changeTo($('scenario').selectedIndex)
$('when').addEventListener('change', () => {
  if (custom && points.some((p) => p.mode === 'public_transit')) update()
})
$('private').addEventListener('click', () => {
  if (direct.active()) return direct.local()
  if (custom) update()
})
const rescore = () => update(false, null, true)
$('fairness').onchange = rescore
$('coarse').onchange = () => update(true)
$('cautious').onchange = rescore
$('budget').oninput = () => setBudget(+$('budget').value)
function setBudget(next) {
  budget = next
  points.forEach((p) => {
    p.maxTimeMinutes = budget
  })
  update(true)
}
$('clear').onclick = () => {
  points = []
  candidates = []
  sample = empty
  votes.clear()
  savedGroup = null
  setPin(false)
  clearSearch()
  $('coords').value = ''
  $('arrival').hidden = true
  recipient(null)
  group.reset()
  clearFilter()
  $('arrive-by').value = ''
  $('sheet').scrollTop = 0
  basemap.close()
  $('radius').value = '2000'
  rangeNote()
  map.setView([24, 4], 1.5)
  engine.clear()
  renderPeople()
  update()
}
function add(lat, lon, geohash, origin) {
  if (meeting) points = []
  if (points.length >= 5) return
  const label = 'ABCDE'.split('').find((key) => !points.some((p) => p.label[0] === key))
  points.push({ lat, lon, geohash, label, origin, mode: 'walk', maxTimeMinutes: 30 })
  renderPeople()
  update(true)
}
map.on('click', (e) => {
  const place = basemap.backdrop.placeFor(e.originalEvent?.target)
  const { lat, lng } = place?.point ?? e.latlng.wrap()
  if (direct.active()) {
    direct.pin(lat, lng, place?.name)
    return
  }
  if ($('map').classList.contains('preview-route')) {
    fit()
    return
  }
  if (custom) {
    if (pinned) {
      pinPlace(lat, lng, place?.name)
      return
    }
    add(lat, lng, undefined, place?.name ?? 'Map pin')
  }
})
$('add').onclick = () => {
  const field = $('coords')
  const text = field.value.trim().toLowerCase()
  try {
    if (/^[0-9bcdefghjkmnpqrstuvwxyz]{1,12}$/.test(text)) {
      const { lat, lon } = decode(text)
      add(lat, lon, text)
    } else {
      const pair = text.split(/[,\s]+/)
      if (pair.length !== 2 || pair.includes('')) throw Error()
      encode(...pair.map(Number))
      add(...pair.map(Number))
    }
    field.value = ''
  } catch {
    $('status').textContent = 'Enter a valid geohash or latitude, longitude.'
  }
}
$('coords').onkeydown = (e) => {
  if (e.key === 'Enter') $('add').click()
}
function renderPeople() {
  $('people').replaceChildren()
  for (const id of ['where', 'more', 'locate', 'online']) $(id).disabled = points.length >= 5
  if (meeting)
    $('guidance').textContent = points.length
      ? 'Choose another start to replace yours.'
      : 'Add your start for a private estimate. Your host won’t receive it.'
  $('invite-link').hidden = !points.length
  $('discover').hidden = points.length < 2
  if (points.length < 2) setPin(false)
  group.people(points)
  $('add').disabled = points.length >= 5
  $('coords').disabled = points.length >= 5
  for (const [i, p] of points.entries()) {
    const el = document.createElement('div')
    el.className = 'traveller'
    el.innerHTML =
      '<span class="pin" style="background:' +
      colours[i] +
      '">' +
      p.label[0] +
      '</span><select aria-label="' +
      p.label +
      ' transport"></select><input type="number" min="1" max="1440" aria-label="' +
      p.label +
      ' minutes"><button aria-label="Remove ' +
      p.label +
      '">×</button>'
    const select = el.querySelector('select')
    for (const [key, name] of Object.entries(modes)) select.add(new Option(name, key))
    select.value = p.mode
    select.onchange = () => {
      p.mode = select.value
      update()
    }
    const weight = document.createElement('select')
    weight.className = 'weight'
    weight.setAttribute('aria-label', p.label + ' journey weight')
    for (const n of [1, 2, 3]) weight.add(new Option(n + '×', n))
    weight.value = p.weight ?? 1
    weight.onchange = () => {
      p.weight = +weight.value
      rescore()
    }
    el.querySelector('button').before(weight)
    const input = el.querySelector('input')
    input.value = p.maxTimeMinutes
    input.onchange = () => {
      p.maxTimeMinutes = Math.max(1, Math.min(1440, Math.round(+input.value || 1)))
      input.value = p.maxTimeMinutes
      rescore()
    }
    el.querySelector('button').onclick = () => {
      votes.delete(p)
      points.splice(i, 1)
      renderPeople()
      update()
    }
    const who = document.createElement('div')
    who.className = 'who'
    who.textContent = p.origin || p.geohash || 'Traveller ' + p.label
    const unit = document.createElement('span')
    unit.textContent = 'Minutes · weight'
    who.append(unit)
    $('people').append(who, el)
  }
}

function showAreas(isochrones, overlap) {
  for (const [i, p] of isochrones.entries()) {
    L.geoJSON(geometry(p), {
      style: {
        color: colours[i],
        fillOpacity: roadReach ? 0.045 : 0.025,
        opacity: roadReach ? 0.6 : 0.55,
        weight: roadReach ? 2.2 : 1.7,
        className: roadReach ? 'road-reach' : 'estimate-reach',
      },
      interactive: false,
    }).addTo(zones)
  }
  for (const p of overlap)
    L.geoJSON(geometry(p), {
      style: {
        color: '#216945',
        weight: roadReach ? 0 : 1.5,
        opacity: 0.5,
        fillOpacity: 0.045,
        dashArray: '5 4',
      },
      interactive: false,
    }).addTo(zones)
}
function drawPeople() {
  markers.clearLayers()
  points.forEach((p, i) => {
    const hash = participant(p).geohash
    const centre = hash ? decode(hash) : p
    if (hash) {
      const b = bounds(hash)
      const offset = unwrapLongitude(centre.lon, meridian()) - centre.lon
      L.rectangle(
        [
          [b.minLat, b.minLon + offset],
          [b.maxLat, b.maxLon + offset],
        ],
        { color: colours[i], weight: 1.5, fillOpacity: 0.17 },
      ).addTo(zones)
    }
    const icon = L.divIcon({
      className: '',
      iconSize: [34, 34],
      html: '<div class="pin" style="background:' + colours[i] + '">' + p.label[0] + '</div>',
    })
    const marker = L.marker(ll(centre), {
      icon,
      draggable: custom,
      title: p.label + ' · ' + (hash || modes[p.mode]),
    }).addTo(markers)
    marker.bindTooltip(p.label + ' · ' + (hash || modes[p.mode]))
    if (custom)
      marker.on('dragend', () => {
        const { lat, lng } = marker.getLatLng().wrap()
        Object.assign(p, { lat, lon: lng, geohash: undefined, origin: 'Map pin' })
        renderPeople()
        update()
      })
  })
}

function timedRoutes(choice) {
  const routes = shapes.get(choice?.venue)
  if (!choice || !routed || !checked || routes || !points.some((p) => p.mode === 'public_transit'))
    return routes
  // A comparison has times even before the user requests detailed shapes.
  return points.map((p) => {
    if (p.mode !== 'public_transit') return null
    const timetable = checked.matrix.schedule(approximate(p), choice.venue)
    return timetable ? { timetable } : null
  })
}
function refreshDepartures() {
  const current = ranked[selected]
  $('arrive-by').value = $('when').value
  departures(points, current && effectiveTimes(current), timedRoutes(current), modes, colours, routed)
}
$('arrive-by').onchange = () => {
  $('when').value = $('arrive-by').value
  $('when').dispatchEvent(new Event('change'))
}
$('when').addEventListener('change', () => {
  refreshDepartures()
  resetPlayer()
})
function effectiveTimes(choice) {
  return points.map((p) =>
    custom && $('cautious').checked && choice.travelTimeRanges?.[p.label]
      ? choice.travelTimeRanges[p.label].maxMinutes
      : choice.travelTimes[p.label],
  )
}
$('next-place').onclick = () => cyclePlace(1)
$('previous-place').onclick = () => cyclePlace(-1)
function cyclePlace(step) {
  if (ranked.length < 2) return
  choose((selected + step + ranked.length) % ranked.length)
  fit()
  if (custom) jumpTo('trips')
}
// Keep the selected place visible. Other ranks remain available in the list and with the arrows.
const venuePins = []
function spacePins() {
  if (direct.active() || !venuePins.length) return
  const seen = [venuePins[selected], ...markers.getLayers()].map((marker) =>
    map.latLngToLayerPoint(marker.getLatLng()),
  )
  for (const [i, marker] of venuePins.entries()) {
    if (i === selected) continue
    const point = map.latLngToLayerPoint(marker.getLatLng())
    const overlaps = seen.some((other) => other.distanceTo(point) < 39)
    marker.getElement().hidden = overlaps
    if (!overlaps) seen.push(point)
  }
}
map.on('zoomend', spacePins)
// Keep the unmodified venue for switching back to its original pin. Only the
// selected name and coordinates leave this view in a journey or invitation.
const originals = new WeakMap()
function entranceChoices(venue) {
  const original = originals.get(venue) ?? venue
  const access = accessPoints(original, original.entries)
  $('review-entrances').hidden = !access || !!meeting
  $('review-entrances').onclick = null
  if (!access || meeting) return
  $('review-entrances').onclick = async () => {
    const entry = access.findIndex((p) => p.lat === venue.lat && p.lon === venue.lon)
    if (entry < 0) return
    const choices = access.map(({ lat, lon }) => ({ ...original, lat, lon }))
    const version = revision
    const estimates = await assessPlaces(new OfflineEngine(), choices, {
      participants: points.map(participant),
      fairness: $('fairness').value,
      uncertainty: $('cautious').checked ? 'upper' : 'centre',
    })
    if (version !== revision || ranked[selected]?.venue !== venue) return
    const times = choices.map((choice) => {
      const result = estimates.find((row) => row.venue === choice)
      return points.map(({ label }, i) => {
        const range = result.travelTimeRanges?.[label]
        const minutes = range ? range.minMinutes + '–' + range.maxMinutes : result.travelTimes[label]
        return { label, minutes, colour: colours[i] }
      })
    })
    direct.pickDoor({ ...original, access, entry }, times, async (point) => {
      if (point.entry === entry || !candidates.includes(venue) || meeting) return
      const next = point.entry ? { ...original, ...selectedPoint(point) } : original
      if (point.entry) originals.set(next, original)
      candidates = candidates.map((v) => (v === venue ? next : v))
      await update()
      const index = alternatives.findIndex((result) => result.venue === next)
      if (index < 0) return
      const start = index - (index % 5)
      if (offset !== start) {
        showPage(start)
        groupPanel()
        renderResults()
      }
      choose(index - start)
      fit()
      jumpTo('trips')
    })
  }
}
function choose(i) {
  clearHighlight()
  routesRequest?.abort()
  paths = []
  lines.length = 0
  selected = i
  $('personal-result').textContent = ''
  resetPlayer()
  explain()
  venuePins.length = 0
  journeys.clearLayers()
  const best = ranked[i]
  $('destination').hidden = !best || !custom
  if (!best) return
  $('previous-place').hidden = $('next-place').hidden = ranked.length < 2
  $('map-rank').textContent = ranked.length > 1 ? i + 1 + '/' + ranked.length : '◆'
  if (custom) {
    showDestination(best.venue)
    entranceChoices(best.venue)
    const difference = $('difference')
    const leader = alternatives[0] ?? ranked[0]
    difference.hidden = best === leader
    if (best !== leader) {
      const t = effectiveTimes(best),
        first = effectiveTimes(leader)
      const sum = (xs) => xs.reduce((n, v) => n + v, 0)
      const delta = (n) => (n >= 0.05 ? '+' : '') + Number(n.toFixed(1)) + ' min'
      difference.textContent =
        'Compared with ' +
        leader.venue.name +
        ' · Longest trip ' +
        delta(Math.max(...t) - Math.max(...first)) +
        ' · Group total ' +
        delta(sum(t) - sum(first))
    }
    refreshDepartures()
  }
  $('map-times').hidden = false
  $('map-times').replaceChildren()
  for (const [k, t] of effectiveTimes(best).entries()) {
    const badge = document.createElement('span')
    badge.style.color = colours[k]
    badge.textContent = points[k].label[0] + ' ' + Math.ceil(t) + 'm'
    $('map-times').append(badge)
  }
  if (!meeting) group.selected(best.venue)
  document
    .querySelectorAll('.result')
    .forEach((button, j) => button.setAttribute('aria-pressed', String(i === j)))
  $('map-title').textContent =
    best.venue.name +
    ' · ' +
    (routed
      ? points.some((p) => p.mode === 'public_transit')
        ? 'Travel times'
        : 'Road times'
      : custom
        ? 'Local estimate'
        : 'Sample times')
  for (const [j, p] of points.entries()) {
    const hash = participant(p).geohash
    const from = hash ? decode(hash) : p
    lines[j] = L.polyline([ll(from), ll(best.venue)], {
      color: colours[j],
      weight: 3.5,
      dashArray: '7 8',
      className: 'journey',
      interactive: false,
    }).addTo(journeys)
  }
  for (const [j, { venue: v }] of ranked.entries()) {
    const size = j === selected ? 33 : 25
    const icon = L.divIcon({
      className: '',
      iconSize: [size, size],
      html: '<div class="spot ' + (j === selected ? 'winner' : '') + '">' + (j + 1) + '</div>',
    })
    const marker = L.marker(ll(v), {
      icon,
      title: v.name,
      draggable: custom && !meeting,
      zIndexOffset: j === selected ? 500 : 0,
    }).addTo(journeys)
    venuePins.push(marker)
    const tooltip = document.createElement('span')
    tooltip.textContent = v.name
    marker.bindTooltip(tooltip)
    if (custom && !meeting)
      marker.on('dragend', () => {
        const { lat, lng } = marker.getLatLng().wrap()
        pinPlace(lat, lng)
      })
    marker.on('click', () => {
      choose(j)
      if (custom) jumpTo('trips')
    })
  }
  spacePins()
  if (custom && shapes.has(best.venue)) paintRoutes(shapes.get(best.venue))
}
function example(places, options) {
  const catalogue = places.map(({ name, venueType, lat, lon }) => ({ name, venueType, lat, lon }))
  $('code').textContent =
    `import { OfflineEngine, findRendezvous, type PlanningOptions } from 'rendezvous-kit'

// Local estimates using the current shortlist. Starting coordinates may be private.
const options: PlanningOptions = ${JSON.stringify({ ...options, venueTypes: [...new Set(catalogue.map((v) => v.venueType))] }, null, 2)}
const venues = ${JSON.stringify(catalogue, null, 2)}
const results = await findRendezvous(new OfflineEngine(), {
  ...options,
  venueSearch: async () => venues,
})
console.log(results)`
}
// Keep the map and group invitations limited to five places, even for a city-wide search.
function showPage(start) {
  offset = start
  ranked = alternatives.slice(start, start + 5)
  example(
    ranked.map((r) => r.venue),
    {
      participants: points.map(participant),
      fairness: $('fairness').value,
      strategy: 'isochrone',
      uncertainty: $('cautious').checked ? 'upper' : 'centre',
    },
  )
  $('place-pages').hidden = alternatives.length <= 5
  $('back-places').disabled = !start
  $('more-places').disabled = start + 5 >= alternatives.length
  $('place-count').textContent = start + 1 + '–' + (start + ranked.length) + ' of ' + alternatives.length
}
function pageBy(step) {
  showPage(offset + step)
  groupPanel()
  renderResults()
  fit()
  jumpTo('places', $('place-pages'))
}
$('more-places').onclick = () => pageBy(5)
$('back-places').onclick = () => pageBy(-5)
function renderResults() {
  const list = $('results')
  list.replaceChildren()
  const max = Math.max(1, ...ranked.flatMap((s) => Object.values(s.travelTimes)))
  ranked.forEach((s, i) => {
    const b = document.createElement('button')
    b.className = 'result'
    b.innerHTML =
      '<span class="result-name"><span>' +
      (i + 1) +
      '</span><b></b><small>' +
      (points.some((p) => p.weight > 1) ? 'Weighted ' : '') +
      strategies[$('fairness').value][0] +
      ' ' +
      s.fairnessScore.toFixed(1) +
      ' min</small></span>'
    b.querySelector('b').textContent = s.venue.name + (s.feasible === false ? ' · over limit' : '')
    for (const [j, [name, t]] of Object.entries(s.travelTimes).entries()) {
      const row = document.createElement('span')
      row.className = 'time'
      const range = s.travelTimeRanges?.[name]
      row.innerHTML =
        '<span>' +
        name +
        '</span><i style="--person:' +
        colours[j] +
        ';width:' +
        Math.round((t / max) * 44) +
        '%"></i><b>' +
        (range ? range.minMinutes + '–' + range.maxMinutes : t) +
        ' min</b>'
      b.append(row)
    }
    b.onclick = () => {
      choose(i)
      if (custom) {
        fit()
        jumpTo('trips')
      }
    }
    list.append(b)
  })
  choose(0)
}
async function update(refit = false, live = null, reuse = false) {
  const visible = live ? ranked.map((r) => r.venue) : []
  alternatives = []
  offset = 0
  $('place-pages').hidden = true
  paths = []
  clearHighlight()
  if (!reuse) {
    shapes.clear()
    checked = null
  }
  $('map-times').hidden = true
  $('map-rank').textContent = '◆'
  $('previous-place').hidden = $('next-place').hidden = true
  $('search-view').hidden = true
  $('steps').replaceChildren()
  $('departures').replaceChildren()
  $('jump').hidden = !custom || points.length < (meeting ? 1 : 2)
  $('jump-starts').textContent = meeting ? 'My start' : 'Starts · ' + points.length
  $('jump-trips').disabled = true
  $('roads').textContent = points.some((p) => p.mode === 'public_transit')
    ? 'Compare journeys'
    : 'Compare road routes'
  $('roads').disabled = true
  searchRequest?.abort()
  action?.abort()
  routesRequest?.abort()
  routed = false
  roadReach = null
  if (!meeting) group.selected(null)
  action = new AbortController()
  const signal = action.signal
  $('lookup').textContent = ''
  $('destination').hidden = true
  if (custom) $('discover').hidden = points.length < 2
  const version = ++revision
  const fairness = $('fairness').value
  $('hint').textContent = strategies[fairness][1]
  $('status').textContent = ''
  $('zones').disabled = !custom && budget !== sample.maxTimeMinutes
  if (!custom) {
    $('budget').max = Math.max(
      90,
      sample.maxTimeMinutes,
      Math.ceil(Math.max(...sample.venues.flatMap((v) => Object.values(v.travelTimes)))),
    )
    $('budget').value = budget
    $('budget-value').textContent = budget + ' min'
  }
  $('results').replaceChildren()
  $('map-title').textContent = custom ? 'Local estimates' : 'Sample journey'
  zones.clearLayers()
  venuePins.length = 0
  journeys.clearLayers()
  ranked = []
  resetPlayer()
  explain()
  groupPanel()
  drawPeople()
  const participants = points.map(participant)
  const query = foldName($('filter').value)
  const matches = (v) => !query || foldName((originals.get(v) ?? v).name).includes(query)
  const ordered = estimates.get(candidates)?.order ?? candidates
  const filtered = query ? ordered.filter(matches) : ordered
  $('filtered').textContent = query
    ? filtered.length
      ? filtered.length + (filtered.length === 1 ? ' matching place' : ' matching places')
      : 'No matches. Try a shorter name.'
    : ''
  const shortlist = visible.length ? visible : filtered.slice(0, 5)
  const options = {
    participants,
    fairness,
    venueTypes: custom ? [] : sample.venueTypes,
    strategy: 'isochrone',
    uncertainty: custom && $('cautious').checked ? 'upper' : 'centre',
  }
  if (!custom) example(sample.venues, options)
  else $('code').textContent = '// Find a place to see an example.'
  if (meeting) {
    $('code').textContent = '// Your personal journey stays out of the group example.'
    $('map-title').textContent = meeting.name
    if (!points.length) {
      $('status').textContent = 'Search for your town or tap the map to see your journey.'
      map.setView(ll(meeting), 15, { animate: false })
      const title = document.createElement('span')
      title.textContent = meeting.name
      L.circleMarker(ll(meeting), { radius: 10, color: '#de422a', fillOpacity: 0.9, interactive: false })
        .bindTooltip(title, { permanent: true })
        .addTo(markers)
      return
    }
    const p = points[0]
    const route = await engine.computeRoute(approximate(p), meeting, p.mode, signal)
    if (version !== revision) return
    ranked = compareJourneys(
      [{ venue: meeting, travelTimes: { [p.label]: Math.ceil(route.durationMinutes) } }],
      { [p.label]: p.maxTimeMinutes },
    )
    $('jump-trips').disabled = false
    renderResults()
    fit()
    if (refit) jumpTo('trips')
    return
  }
  if (points.length < 2) {
    $('code').textContent = '// Add two or more starting points to generate an example.'
    $('status').textContent = 'Add at least two people to plan a meeting.'
    if (points.length && refit) map.setView(ll(approximate(points[0])), 13)
    if (!points.length) $('map-title').textContent = 'Add a town or drop a pin'
    else $('map-title').textContent = 'Add another traveller'
    return
  }
  try {
    if (custom) {
      if (candidates.length && !shortlist.length) {
        $('status').textContent = 'No matching places. Try a shorter name.'
        $('map-title').textContent = 'No matching places'
        return
      }
      const areas = await Promise.all(
        participants.map((p) =>
          engine.computeIsochrone(p.geohash ? decode(p.geohash) : p, p.mode, p.maxTimeMinutes),
        ),
      )
      if (version !== revision) return
      const rings = areas.map((area) => localArea(area.polygon, meridian()))
      showAreas(rings, intersectPolygonsAll(rings))
      const centre = await findRendezvous(engine, { ...options, venueSearch: false, signal })
      if (version !== revision) return
      const fallback = {
        ...midpointFromCoordsMulti(points.map(approximate)),
        venueType: 'centroid',
        name: 'Suggested centre',
      }
      const local = centre[0]?.venue ?? fallback
      if (!shortlist.length) shortlist.push(checked?.venues[0] ?? local)
      let results
      // Reuse the approved group of destinations across priority and limit changes.
      // Filtering to previously unchecked places must never trigger a network request.
      const replay = checked && (checked.query === query || filtered.every((v) => checked.venues.includes(v)))
      if (live || replay) {
        $('lookup').textContent = 'Checking routes…'
        try {
          const matrix = replay ? checked.matrix : recordMatrix()
          let venues = replay
            ? checked.venues
            : roadCandidates(
                [...shortlist, ...filtered.filter((v) => !shortlist.includes(v))],
                live.maxDestinations,
              )
          const check = () =>
            assessPlaces(replay ? matrix.replay : matrix.capture(live), venues, { ...options, signal })
          try {
            results = await check()
          } catch (error) {
            // A remote park with no nearby street can make a whole matrix unroutable.
            if (replay || signal.aborted || error.status !== 422 || venues.length <= 5) throw error
            venues = shortlist
            results = await check()
          }
          if (replay && query) results = results.filter((r) => matches(r.venue))
          if (!results.length) {
            results = null
            throw Error('No routes for the full group.')
          }
          if (signal.aborted || version !== revision) return
          routed = true
          const limits = points.map((p) => p.maxTimeMinutes).join(',')
          if (replay) {
            if (checked.limits === limits && checked.roads) {
              roadReach = checked.roads
              zones.clearLayers()
              drawPeople()
              showAreas(roadReach, checked.common)
            }
            $('lookup').textContent = roadReach
              ? 'Road reach · Valhalla · Reusing checked times.'
              : 'Reusing checked times · Estimated reach.'
          } else checked = { venues, matrix, limits, query }
          if (!replay && points.every((p) => p.mode !== 'public_transit')) {
            try {
              const contours = await Promise.all(
                points.map((p) => live.computeIsochrone(approximate(p), p.mode, p.maxTimeMinutes, signal)),
              )
              if (signal.aborted || version !== revision) return
              const roads = contours.map((c) => localArea(c.polygon, meridian()))
              // A hole can represent unreachable land. Do not fill it by intersecting exteriors alone.
              let common = []
              if (roads.every((p) => p.coordinates.length === 1 && p.coordinates[0].length <= 1600)) {
                try {
                  common = intersectPolygonsAll(roads)
                } catch {
                  /* Draw the individual contours. */
                }
              }
              Object.assign(checked, { roads, common })
              roadReach = roads
              zones.clearLayers()
              drawPeople()
              showAreas(roads, common)
            } catch {
              if (signal.aborted || version !== revision) return
              roadReach = null
              zones.clearLayers()
              drawPeople()
              showAreas(rings, intersectPolygonsAll(rings))
            }
          }
        } catch {
          if (version !== revision || signal.aborted) return
          $('lookup').textContent = 'Routes unavailable for this group. Showing straight-line estimates.'
        }
      }
      if (!results && candidates.length > 5) {
        // Sort once per group and priority. Typing a name only filters the local results.
        const key = JSON.stringify([participants, fairness, options.uncertainty])
        let saved = estimates.get(candidates)
        if (saved?.key !== key) {
          const all = await assessPlaces(new OfflineEngine(), candidates, { ...options, signal })
          if (version !== revision) return
          saved = { key, all, order: all.map((r) => r.venue) }
          estimates.set(candidates, saved)
        }
        if (query) {
          const matchesByName = new Set(filtered)
          results = saved.all.filter((r) => matchesByName.has(r.venue))
        } else results = saved.all
      }
      if (!results) results = await assessPlaces(engine, shortlist, { ...options, signal })
      if (version !== revision) return
      alternatives = results
      showPage(0)
      $('roads').disabled = $('jump-trips').disabled = !ranked.length
      const best = ranked[0]
      const summary = routed
        ? points.some((p) => p.mode === 'public_transit')
          ? 'Scheduled journeys'
          : 'Live travel times'
        : 'Straight-line estimates'
      $('status').textContent =
        summary +
        ' · ' +
        (candidates.length
          ? results.filter((r) => r.feasible).length + ' of ' + results.length + ' within limits'
          : 'Drag the centre or find nearby places') +
        (routed ? (roadReach ? ' · Road reach' : ' · Estimated reach') : '')
      if (best && !best.feasible) {
        const button = document.createElement('button')
        button.textContent =
          'Over limit · ' +
          Object.entries(best.extraMinutes)
            .map(([name, n]) => name + ' +' + n + ' min')
            .join(', ') +
          ' · allow more time'
        button.onclick = () => {
          for (const p of points)
            p.maxTimeMinutes = Math.min(1440, p.maxTimeMinutes + (best.extraMinutes[p.label] || 0))
          renderPeople()
          rescore()
        }
        $('status').append(button)
      }
    } else {
      const original = budget === sample.maxTimeMinutes
      if (original) showAreas(sample.isochrones, sample.intersection)
      $('description').textContent =
        sample.description +
        ' · ' +
        modes[sample.mode] +
        ' · ' +
        budget +
        ' min' +
        (original ? '' : ' · Travel areas only available at the original limit.')
      const reviewed = compareJourneys(
        sample.venues.map((venue) => ({ venue, travelTimes: venue.travelTimes })),
        Object.fromEntries(points.map((p) => [p.label, budget])),
        fairness,
      )
      ranked = reviewed.filter((r) => r.feasible)
      $('status').textContent =
        ranked.length + ' of ' + sample.venues.length + ' places within ' + budget + ' min'
      const near = reviewed.find((r) => !r.feasible)
      if (near) {
        const extra = Object.entries(near.extraMinutes)
          .map(([name, n]) => name + ' +' + n + ' min')
          .join(', ')
        const first = document.createElement('button')
        first.textContent = extra + ' unlocks ' + near.venue.name + ' · try ' + near.requiredLimit + ' min'
        first.onclick = () => setBudget(near.requiredLimit)
        $('status').append(first)
      }
      if (!original || near) {
        const relax = document.createElement('button')
        const next = Math.max(...reviewed.map((r) => r.requiredLimit))
        relax.textContent = original ? 'Compare all at ' + next + ' min' : 'Restore original limit'
        relax.onclick = () => setBudget(original ? next : sample.maxTimeMinutes)
        $('status').append(relax)
      }
    }
    groupPanel()
    renderResults()
    if (refit) fit()
  } catch (e) {
    if (version === revision) $('status').textContent = e.message
  }
}
function preview(trip) {
  const coords = trip.participants
  const middle = trip.venues[0]
  const k = Math.cos((middle.lat * Math.PI) / 180)
  const extent = Math.max(
    ...coords.map((p) =>
      Math.max(
        Math.abs(unwrapLongitude(p.lon, middle.lon) - middle.lon) * k,
        Math.abs(p.lat - middle.lat) * 1.65,
      ),
    ),
  )
  let lines = ''
  for (const [i, p] of coords.entries()) {
    const x = 150 + ((unwrapLongitude(p.lon, middle.lon) - middle.lon) * k * 112) / extent,
      y = 86 - ((p.lat - middle.lat) * 112) / extent
    lines +=
      '<circle cx="' +
      x +
      '" cy="' +
      y +
      '" r="68" stroke="' +
      colours[i] +
      '" stroke-opacity=".5" fill="' +
      colours[i] +
      '" fill-opacity=".12"/><path d="M' +
      x +
      ' ' +
      y +
      ' L150 86" stroke="' +
      colours[i] +
      '" stroke-width="2" stroke-dasharray="4 5"/><circle cx="' +
      x +
      '" cy="' +
      y +
      '" r="7" fill="' +
      colours[i] +
      '" stroke="white" stroke-width="2"/>'
  }
  return (
    '<svg aria-hidden="true" viewBox="0 0 300 172">' +
    lines +
    '<circle cx="150" cy="86" r="11" fill="#e65433" stroke="white" stroke-width="3"/></svg>'
  )
}
for (const button of document.querySelectorAll('[data-copy],#copy-code'))
  button.onclick = async () => {
    const text = button.dataset.copy || $('code').textContent
    try {
      await navigator.clipboard.writeText(text)
      const original = button.textContent
      button.disabled = true
      button.textContent = 'Copied ✓'
      setTimeout(() => {
        button.textContent = original
        button.disabled = false
      }, 1400)
    } catch {
      window.prompt('Copy this text', text)
    }
  }
const animation = L.layerGroup().addTo(map)
let frame
let playing = false
const travellers = []
const samplers = new WeakMap()
function resetPlayer() {
  cancelAnimationFrame(frame)
  playing = false
  animation.clearLayers()
  travellers.length = 0
  $('play').textContent =
    custom && $('when').value && !points.some((p) => p.mode === 'public_transit')
      ? '▷ Arrive together'
      : '▷ Play journeys'
  $('clock').textContent = '0 min'
  $('progress').value = 0
  $('progress').disabled = $('play').disabled = !ranked.length
}
const playbackClock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })
function seek(value) {
  const choice = ranked[selected]
  if (!choice) return
  const end = ll(choice.venue)
  const arrival = custom ? Date.parse($('when').value) : NaN
  const dated = Number.isFinite(arrival)
  const routes = timedRoutes(choice)
  const times = effectiveTimes(choice).map((t, i) =>
    dated || routes?.[i]?.timetable || routes?.[i]?.firstWalk || routes?.[i]?.walk
      ? departureMinutes(t, routes?.[i])
      : t,
  )
  const longest = Math.max(...times)
  const time = value * longest
  $('clock').textContent = dated
    ? playbackClock.format(arrival - Math.round((longest - time) * 60000))
    : time.toFixed(1) + ' min'
  $('progress').value = Math.round(value * 1000)
  for (const [i, p] of points.entries()) {
    const start = ll(approximate(p))
    const moving = dated ? Math.max(0, time - longest + times[i]) : time
    const first = walkTime(routes?.[i]?.firstWalk)
    const last = walkTime(routes?.[i]?.walk)
    const roadEnd = times[i] - last
    const leaving = moving < first
    const arriving = last > 0 && moving >= roadEnd
    const elapsed = moving - (leaving ? 0 : arriving ? roadEnd : first)
    const duration = leaving ? first : arriving ? last : roadEnd - first
    const fraction = value === 1 ? 1 : Math.min(1, elapsed / Math.max(0.01, duration))
    const path = leaving ? paths[i]?.first : arriving ? paths[i]?.foot : paths[i]?.road
    if (path && !samplers.has(path)) samplers.set(path, prepareRoute(path))
    const timetable = routes?.[i]?.timetable
    if (timetable && !samplers.has(timetable))
      samplers.set(timetable, transitPlayback(timetable, paths[i]?.stages, start, end))
    const position = timetable
      ? samplers.get(timetable)(moving)
      : path
        ? samplers.get(path)(fraction)
        : start.map((x, j) => x + (end[j] - x) * fraction)
    const radius = (1000 * engine.speedsKmh[p.mode] * Math.min(moving, p.maxTimeMinutes)) / 60
    if (travellers[i]) {
      travellers[i].pin.setLatLng(position)
      travellers[i].reach.setRadius(radius)
      continue
    }
    const pin = L.circleMarker(position, {
      radius: 7,
      stroke: true,
      color: 'white',
      weight: 2,
      fillColor: colours[i],
      fillOpacity: 1,
      interactive: false,
      pane: 'tooltipPane',
    }).addTo(animation)
    const reach = L.circle(start, {
      radius,
      color: colours[i],
      weight: 1.5,
      opacity: routed ? 0 : 0.65,
      fillOpacity: routed ? 0 : 0.075,
      interactive: false,
    }).addTo(animation)
    travellers.push({ pin, reach })
  }
}
$('play').onclick = () => {
  if (playing) {
    cancelAnimationFrame(frame)
    playing = false
    $('play').textContent = '▷ Resume'
    return
  }
  const start = performance.now() - ($('progress').value >= 1000 ? 0 : $('progress').value * 7)
  playing = true
  $('play').textContent = 'Ⅱ Pause'
  function tick(now) {
    const fraction = Math.max(0, Math.min(1, (now - start) / 7000))
    seek(fraction)
    if (fraction < 1) frame = requestAnimationFrame(tick)
    else {
      playing = false
      $('play').textContent = '↻ Replay'
    }
  }
  frame = requestAnimationFrame(tick)
}
$('progress').oninput = () => {
  if (playing) $('play').click()
  seek(+$('progress').value / 1000)
}
function explain() {
  const box = $('comparison')
  box.replaceChildren()
  const choice = ranked[selected]
  if (!choice) {
    $('reason').textContent = 'Adjust the limits to compare reachable places.'
    return
  }
  const pool = alternatives.length ? alternatives : ranked
  const weights = points.map((p) => p.weight ?? 1)
  const times = effectiveTimes(choice)
  const longest = Math.max(...times)
  const who = points
    .filter((p, i) => times[i] === longest)
    .map((p) => p.label)
    .join(' and ')
  const scheduled = timedRoutes(choice)?.some((route) => route?.timetable)
  $('reason').textContent =
    choice.venue.name +
    ' · ' +
    who +
    ' ' +
    (scheduled
      ? '· Longest time including waits '
      : (times.filter((v) => v === longest).length > 1 ? 'travel' : 'travels') + ' longest at ') +
    longest +
    ' min. ' +
    times.reduce((n, t) => n + t, 0).toFixed(1) +
    ' min in total. ' +
    (scheduled
      ? 'Playback uses timetable times and pauses for connections. A dashed line between pins is a direct estimate.'
      : paths.some(Boolean)
        ? 'Playback follows available routes at an average speed.'
        : 'Playback uses direct lines and estimated reach.')
  let bestByPriority = comparisons.get(pool)
  if (!bestByPriority) {
    bestByPriority = priorityWinners(pool, points, Object.keys(strategies))
    comparisons.set(pool, bestByPriority)
  }
  for (const [id, [label]] of Object.entries(strategies)) {
    const best = bestByPriority[id]
    const button = document.createElement('button')
    button.setAttribute('aria-pressed', String($('fairness').value === id))
    const number = document.createElement('small')
    number.textContent =
      label + (weights.some((w) => w !== 1) ? ' · weighted' : '') + ' · ' + best.score.toFixed(1) + ' min'
    const name = document.createElement('strong')
    name.textContent = best.venue.name
    button.append(number, name)
    button.onclick = () => {
      $('fairness').value = id
      rescore()
    }
    box.append(button)
  }
}
function sharedHash(p) {
  return p.geohash?.slice(0, 6) || encode(p.lat, p.lon, 6)
}
function groupPanel() {
  const list = $('votes')
  list.replaceChildren()
  $('vote-total').textContent = ''
  $('share-message').textContent = ''
  $('transfer').hidden = true
  $('transfer').open = false
  $('qr').replaceChildren()
  $('personal-point').value = ''
  $('personal-result').textContent = ''
  $('estimate').disabled = !ranked.length
  $('share-plan').disabled = points.length < 2
  $('events').textContent = points
    .map((p, i) => String.fromCharCode(65 + i) + ' ' + JSON.stringify(createGTagLadder(sharedHash(p))))
    .join('\n')
  if (meeting) {
    $('events').textContent = ''
    return
  }
  if (!ranked.length) {
    list.textContent = 'Choose a feasible group plan to start voting.'
    return
  }
  for (const [i, p] of points.entries()) {
    const field = document.createElement('label')
    field.textContent = p.label
    const select = document.createElement('select')
    select.add(new Option('Choose a place', ''))
    for (const [j, r] of ranked.entries()) select.add(new Option(r.venue.name, String(j)))
    const vote = ranked.findIndex((r) => destinationId(r.venue) === votes.get(p))
    select.value = vote < 0 ? '' : String(vote)
    select.onchange = () => {
      if (!select.value) votes.delete(p)
      else votes.set(p, destinationId(ranked[+select.value].venue))
      tallyVotes()
    }
    field.append(select)
    list.append(field)
  }
  tallyVotes()
}
function tallyVotes() {
  $('vote-total').textContent = ranked
    .map(({ venue }) => ({
      name: venue.name,
      n: points.filter((p) => votes.get(p) === destinationId(venue)).length,
    }))
    .filter((t) => t.n)
    .sort((a, b) => b.n - a.n)
    .map((t) => t.name + ' · ' + t.n)
    .join(' / ')
}
function privateMap() {
  basemap.close()
  engine.clear()
}
$('make-local').onclick = () => {
  if (!custom && savedGroup?.points.length) openGroup()
  if (!custom) {
    sample = empty
    candidates = []
  }
  privateMap()
  $('coarse').checked = true
  setView(true)
  $('planner').scrollIntoView()
}
for (const [key, label] of Object.entries(modes)) $('personal-mode').add(new Option(label, key))
$('estimate').onclick = async () => {
  const choice = ranked[selected]
  if (!choice) return
  const input = $('personal-point')
  const pair = input.value.trim().split(/[,\s]+/)
  input.value = ''
  const [lat, lon] = pair.map(Number)
  if (
    pair.length !== 2 ||
    pair.includes('') ||
    !Number.isFinite(lat) ||
    Math.abs(lat) > 90 ||
    !Number.isFinite(lon) ||
    Math.abs(lon) > 180
  ) {
    $('personal-result').textContent = 'Enter latitude and longitude.'
    return
  }
  // Keep the personal start out of the group, map, route cache and share link.
  const { durationMinutes, distanceKm } = await new OfflineEngine().computeRoute(
    { lat, lon },
    choice.venue,
    $('personal-mode').value,
  )
  $('personal-result').textContent =
    choice.venue.name + ' · ' + distanceKm.toFixed(2) + ' km · ' + Math.ceil(durationMinutes) + ' min'
}
$('share-plan').onclick = async () => {
  const version = revision
  const url = new URL(location.href)
  url.search = ''
  const shared = points.map((p) => [sharedHash(p), p.mode, p.maxTimeMinutes, p.weight ?? 1])
  url.hash = new URLSearchParams({
    group: JSON.stringify(shared),
    sample: sample.id ?? '',
    fairness: $('fairness').value,
    upper: +$('cautious').checked,
  })
  try {
    await navigator.clipboard.writeText(url.href)
  } catch {
    window.prompt('Copy the approximate plan', url.href)
  }
  if (version !== revision) return
  $('share-message').textContent =
    'Area link ready. Names, votes and exact pins are omitted. Reopening uses local estimates, so results may change.'
  try {
    const { qrImage } = await import('./qr.js')
    if (version !== revision) return
    $('qr').replaceChildren(qrImage(url.href, 'Approximate group plan'))
    $('transfer').hidden = false
  } catch {
    $('share-message').textContent += ' QR unavailable. Use the link instead.'
  }
}
function restorePlan() {
  const state = new URLSearchParams(location.hash.slice(1))
  if (!state.has('group')) return false
  privateMap()
  try {
    if (location.hash.length > 1800) throw Error()
    const raw = JSON.parse(state.get('group'))
    if (!Array.isArray(raw) || raw.length < 2 || raw.length > 5) throw Error()
    const restored = raw.map((row, i) => {
      if (!Array.isArray(row) || row.length !== 4) throw Error()
      const [hash, mode, minutes, weight] = row
      if (
        typeof hash !== 'string' ||
        !/^[0-9bcdefghjkmnpqrstuvwxyz]{1,6}$/.test(hash) ||
        typeof mode !== 'string' ||
        !Object.hasOwn(modes, mode) ||
        !Number.isFinite(minutes) ||
        minutes < 1 ||
        minutes > 1440 ||
        ![1, 2, 3].includes(weight)
      )
        throw Error()
      const { lat, lon } = decode(hash)
      return { lat, lon, geohash: hash, mode, maxTimeMinutes: minutes, weight, label: 'ABCDE'[i] }
    })
    sample = trips.find((t) => t.id === state.get('sample')) ?? trips[0] ?? { venues: [], venueTypes: [] }
    points = restored
    $('coarse').checked = true
    $('cautious').checked = state.get('upper') === '1'
    if (Object.hasOwn(strategies, state.get('fairness'))) $('fairness').value = state.get('fairness')
    setView(true)
    $('planner').scrollIntoView()
    return true
  } catch {
    $('share-message').textContent = 'This group link is invalid.'
    return false
  }
}

function clearFilter() {
  $('filter').value = ''
  $('filter-box').hidden = true
  $('filtered').textContent = ''
}
const foldName = (text) => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').trim()
$('filter').oninput = rescore
function setPin(value) {
  pinned = value
  $('pin').setAttribute('aria-pressed', String(value))
  $('pin').textContent = value ? 'Tap map · cancel' : '＋ Pin a place'
  $('map').style.cursor = value ? 'crosshair' : ''
}
function pinPlace(lat, lon, name = 'Meeting pin') {
  setPin(false)
  const venue = { name, lat, lon, venueType: 'pin' }
  clearFilter()
  candidates = [venue, ...candidates.filter((v) => v.venueType !== 'pin')].slice(0, 5)
  return update().then(() => {
    const index = ranked.findIndex((r) => r.venue === venue)
    if (index >= 0) choose(index)
  })
}
$('pin').onclick = () => {
  if ($('map').classList.contains('preview-route')) fit()
  setPin(!pinned)
  if (pinned && !$('desk').classList.contains('expanded')) $('map').scrollIntoView({ block: 'center' })
}
$('find').onclick = () => findPlaces()
$('search-view').onclick = () => {
  const { lat, lng } = map.getCenter().wrap()
  findPlaces({ lat, lon: lng })
}
async function findPlaces(view) {
  const metres = Number($('radius').value)
  const area = basemap.area()
  const types = $('kind').value.split(',')
  const centre = view ?? ranked[selected]?.venue ?? midpointFromCoordsMulti(points.map(approximate))
  const version = revision
  try {
    const rich = !metres && !area && $('overpass').value.trim() ? endpoint('overpass') : null
    if (
      !metres &&
      !area &&
      !(await permission(
        'Find nearby places?',
        (rich || endpoint('streets')).host +
          ' will see the search area around ' +
          (view ? 'the map centre' : 'the suggested meeting point') +
          ' and your IP. Individual starts are omitted.',
      ))
    )
      return
    if (version !== revision) return
    jumpTo('places')
    searchRequest?.abort()
    searchRequest = new AbortController()
    const signal = searchRequest.signal
    $('lookup').textContent = metres ? 'Searching the local place list…' : 'Looking for nearby places…'
    const { places: found, detail } = metres
      ? { places: await localVenues(centre, types, metres, signal) }
      : rich
        ? { places: await details(centre, types, rich, signal) }
        : await nearby(centre, types, area, signal)
    signal.throwIfAborted()
    basemap.backdrop.replace(detail)
    clearFilter()
    candidates = found
    $('filter-box').hidden = !found.length
    await update(!!found.length)
    if (version + 1 === revision) {
      const source = metres
        ? metres / 1000 + ' km on device'
        : area
          ? 'saved map'
          : rich
            ? 'Overpass'
            : 'map data'
      $('lookup').textContent = found.length
        ? found.length + ' places found · ' + source
        : 'No matches · ' + source + '. Try another category, search area or pin.'
      jumpTo('places')
    }
  } catch (e) {
    if (version === revision && e.name !== 'AbortError') {
      clearFilter()
      candidates = []
      await update()
      if (version + 1 === revision) $('lookup').textContent = e.message
    }
  }
}
function rangeNote() {
  const local = Number($('radius').value)
  const area = basemap.area()
  $('map-places').textContent = area
    ? 'Loaded map'
    : $('overpass').value.trim()
      ? 'Venue service'
      : 'Nearby map tiles'
  $('range-note').textContent = local
    ? 'Britain & Ireland · Saved area or 5.4 MB list. Searches run on this device.'
    : area
      ? 'Search the loaded map on this device.'
      : 'Shares the search area after you agree.'
}
$('overpass').addEventListener('input', rangeNote)
$('radius').addEventListener('input', rangeNote)
rangeNote()
$('radius').onchange = $('kind').onchange = () => {
  rangeNote()
  searchRequest?.abort()
  $('lookup').textContent = 'Choose Find places to update the shortlist.'
}
async function routeConsent(compare = false) {
  const transport = points.map((p) => p.mode)
  const useTransit = transport.includes('public_transit')
  const local = useTransit && !$('transit').value.trim()
  if (
    local &&
    (!points.filter((p) => p.mode === 'public_transit').every((p) => regional(approximate(p))) ||
      (!compare && ranked[selected] && !regional(ranked[selected].venue)))
  )
    throw Error(
      'Add a timetable endpoint under Maps & offline for transit outside Greater Manchester. Local transit times are estimates.',
    )
  const road = transport.some((m) => m !== 'public_transit') ? endpoint('valhalla') : null
  const transit = local ? { regional: true, leaveAt: Date.now() } : useTransit ? endpoint('transit') : null
  const live = liveEngine(road, transit, $('when').value)
  if (local) {
    const mixed = road
      ? ' Road routing sends the ' +
        ($('coarse').checked ? 'approximate' : 'displayed') +
        ' road travellers’ starts, modes, limits, your IP and ' +
        (compare ? 'up to five meeting points' : 'the destination') +
        ' to ' +
        road.host +
        '.'
      : ''
    if (
      await permission(
        'Check scheduled journeys?',
        timetableNotice + mixed + (meeting ? '' : ' Make sure everyone agrees.'),
        true,
      )
    ) {
      transit.mappedWalks = $('walk-map').checked
      transit.leaveAt = Date.now()
      return live
    }
    return
  }
  const hosts = [...new Set([road, transit].filter(Boolean).map((u) => u.host))].join(' and ')
  if (
    !(await permission(
      'Calculate routes?',
      hosts +
        ' will receive the ' +
        ($('coarse').checked ? 'approximate' : 'displayed') +
        (meeting
          ? ' start, travel mode, destination and your IP for directions. Your host won’t receive your start.'
          : compare
            ? ' starts, travel modes, time limits, up to ' +
              live.maxDestinations +
              ' destination coordinates and your IP to calculate travel areas, times and directions.'
            : ' starts, travel modes, selected destination and your IP for directions.') +
        (transit ? ' Timetable searches also send your meeting time if set.' : '') +
        (meeting ? '' : ' Make sure everyone agrees.'),
    ))
  )
    return
  return live
}
$('roads').onclick = async () => {
  const version = revision
  try {
    const live = await routeConsent(true)
    if (!live || version !== revision) return
    await update(true, live)
    if (version + 1 === revision && routed) {
      $('lookup').textContent = roadReach
        ? 'Road reach · Valhalla followed the street network for each time limit.'
        : points.some((p) => p.mode === 'public_transit')
          ? 'Timetable times available. Reach is still estimated for this group.'
          : 'Road times available. Reach is still estimated for this group.'
      jumpTo('trips')
      await directions(live)
    }
  } catch (e) {
    if (version === revision) $('lookup').textContent = e.message
  }
}
$('directions').onclick = () => directions()
function paintRoutes(routes) {
  const steps = $('steps')
  steps.replaceChildren()
  for (const [i, p] of points.entries()) {
    const route = routes[i]
    const title = p.label + ' · ' + modes[p.mode]
    if (!route) {
      const error = document.createElement('p')
      error.textContent = title + ' · Directions unavailable. Dashed line shows a direct estimate.'
      steps.append(error)
      continue
    }
    const path = route.geometry.coordinates.map(([lon, lat]) => ll({ lon, lat }))
    const follow = () => {
      resetPlayer()
      try {
        const venue = ranked[selected].venue
        openJourney(
          { ...journeyFor(route, venue.name, p.mode), firstWalk: route.firstWalk, walk: route.walk },
          basemap.area(),
          {
            origin: route.origin,
            destination: venue,
            arriveBy: custom ? Date.parse($('when').value) : undefined,
            onWalk(key, walk) {
              if (ranked[selected]?.venue !== venue || shapes.get(venue) !== routes) return
              route[key] = walk
              const open = Array.from(steps.querySelectorAll('details'), (el) => el.open)
              choose(selected)
              steps.querySelectorAll('details').forEach((el, index) => (el.open = open[index]))
            },
          },
        )
      } catch {
        $('timing-note').textContent = 'No continuous route to follow. Use the directions below.'
      }
    }
    const stages = route.timetable ? transitStages(route, ll, journeys, colours[i]) : undefined
    if (stages) {
      paths[i] = { stages }
      if (stages.every((stage) => stage.length)) journeys.removeLayer(lines[i])
    }
    const fold = routeSteps(route, path, title, colours[i], focusRoute, follow, stages)
    fold.open = !steps.querySelector('details')
    steps.append(fold)
    if (path.length > 1) {
      const first = route.firstWalk?.path.map(([lat, lon]) => ll({ lat, lon }))
      const foot = route.walk?.path.map(([lat, lon]) => ll({ lat, lon }))
      paths[i] = { first, road: path, foot }
      if (first) drawWalk(journeys, first, true)
      if (foot) drawWalk(journeys, foot)
      journeys.removeLayer(lines[i])
      L.polyline(path, { color: 'white', opacity: 0.94, weight: 8, interactive: false }).addTo(journeys)
      L.polyline(path, {
        color: colours[i],
        opacity: 1,
        weight: 5,
        className: 'road-route',
        interactive: false,
      }).addTo(journeys)
    }
  }
  refreshDepartures()
  explain()
}
async function directions(approved) {
  const best = ranked[selected]
  const version = revision
  const steps = $('steps')
  if (!best) return
  try {
    const live = approved || (await routeConsent())
    if (!live || version !== revision || best !== ranked[selected]) return
    if (!meeting) {
      shapes.delete(best.venue)
      choose(selected)
    } else {
      routesRequest?.abort()
    }
    routesRequest = new AbortController()
    const request = routesRequest.signal
    steps.textContent = 'Getting directions…'
    const routes = await Promise.all(
      points.map(async (p) => {
        try {
          const route = await live.computeRoute(approximate(p), best.venue, p.mode, request)
          if (
            !Number.isFinite(route.durationMinutes) ||
            route.durationMinutes < 0 ||
            !Array.isArray(route.legs) ||
            !route.geometry.coordinates.every(
              ([lon, lat]) =>
                Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lon) && Math.abs(lon) <= 180,
            )
          )
            return null
          return route
        } catch {
          return null
        }
      }),
    )
    request.throwIfAborted()
    if (!routes.some(Boolean)) throw Error('No routes')
    resetPlayer()
    if (!shapes.has(best.venue) && shapes.size >= 5) shapes.delete(shapes.keys().next().value)
    shapes.set(best.venue, routes)
    if (meeting) {
      routed = true
      best.travelTimes[points[0].label] = Math.ceil(
        routes[0].timetable?.requiredMinutes ?? routes[0].durationMinutes,
      )
    }
    if (meeting) choose(selected)
    else paintRoutes(routes)
    fit()
  } catch (e) {
    if (version === revision && best === ranked[selected] && e.name !== 'AbortError')
      steps.textContent =
        'Directions unavailable. ' +
        (e.message.startsWith('Add a timetable') ? e.message : 'Try another travel mode or service.')
  }
}
const group = collaboration({
  current: () => ({ points, ranked, selected, votes, sharedHash, destinationId, custom }),
  restore(plan, restored, places, ballots) {
    recipient(plan.meeting ?? null)
    privateMap()
    sample = empty
    points = restored
    candidates = places
    votes = ballots
    $('fairness').value = plan.fairness
    $('coarse').checked = !meeting
    return setView(true).then(() => {
      const chosen = ranked.findIndex((r) => r.venue === places[plan.choice])
      if (chosen >= 0) choose(chosen)
    })
  },
  append(person, vote) {
    points.push(person)
    // Keep the area that the guest voted for when the new start shifts the centre.
    if (vote?.venueType === 'centroid' && !candidates.length) candidates = [vote]
    if (vote) votes.set(person, destinationId(vote))
    renderPeople()
    return update(true)
  },
  collapse,
})
$('invite-link').onclick = collapse
$('confirm').onclick = () => {
  collapse()
  $('together').scrollIntoView()
  $('when').focus({ preventScroll: true })
}

// A missing example should leave the other trips and the local planner usable.
const responses = await Promise.allSettled(
  ids.map(async (id) => {
    const response = await fetch('scenarios/' + id + '.json')
    if (!response.ok) throw new Error('Unable to load ' + id)
    return { id, ...(await response.json()) }
  }),
)
const trips = responses.flatMap((response) => (response.status === 'fulfilled' ? [response.value] : []))

trips.push(...(await internationalTrips()))
trips.forEach((trip, i) => {
  $('scenario').add(new Option(trip.name, trip.id))
  const card = document.createElement('button')
  card.className = 'example'
  card.innerHTML =
    preview(trip) +
    '<strong>' +
    trip.name +
    '</strong><small class="split">' +
    trip.participants.length +
    ' people · ' +
    modes[trip.mode] +
    '<span>↗</span></small>'
  card.onclick = () => {
    changeTo(i)
    $('planner').scrollIntoView()
  }
  $('examples').append(card)
})
if (!(await group.restore()) && !restorePlan()) {
  sample = empty
  setView(true)
  if (location.hash === '#route') {
    direct.open()
    $('planner').scrollIntoView()
  }
  if (location.hash === '#live') {
    $('planner').scrollIntoView()
    $('arrival').textContent =
      'Live routes are here. Add two travellers, then choose Find places or Compare road routes.'
    $('arrival').hidden = false
  }
}
$('show').disabled = !trips.length
if (trips.length !== ids.length + 4) {
  document.querySelector('#showcase h2').textContent = 'Sample journeys'
  document.querySelector('#showcase p').textContent =
    'Some trips could not be loaded. You can still plan with your own starting points.'
}
$('planner').inert = false
$('planner').removeAttribute('aria-busy')
$('copy-code').disabled = false
