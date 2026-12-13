import { internationalTrips, localArea } from './international.js'
import { createGTagLadder } from './lib/geohash/nostr.js'
import { unwrapLongitude } from './lib/geohash/geodesy.js'
import {
  OfflineEngine,
  CachedEngine,
  rankVenues,
  findRendezvous,
  computeFairnessScore,
  compareJourneys,
  intersectPolygonsAll,
} from './lib/index.js'
import { decode, encode, bounds } from './lib/geohash/core.js'

const $ = (id) => document.getElementById(id)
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

const map = L.map('map', { scrollWheelZoom: false, zoomControl: false, zoomAnimation: false, zoomSnap: 0.25 })
window._map = map
L.control.zoom({ position: 'topright' }).addTo(map)
const street = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
})
const markers = L.layerGroup().addTo(map)
const journeys = L.layerGroup().addTo(map)
const zones = L.layerGroup().addTo(map)
const layerToggles = { tiles: street, zones }
for (const [id, layer] of Object.entries(layerToggles)) {
  $(id).onclick = () => {
    const enabled = $(id).getAttribute('aria-pressed') !== 'true'
    $(id).setAttribute('aria-pressed', enabled)
    if (enabled) layer.addTo(map)
    else map.removeLayer(layer)
  }
}
new IntersectionObserver(([entry], observer) => {
  if (entry.isIntersecting) {
    if ($('tiles').getAttribute('aria-pressed') === 'true') street.addTo(map)
    observer.disconnect()
  }
}).observe($('map'))

if (new URLSearchParams(location.hash.slice(1)).has('group')) $('tiles').setAttribute('aria-pressed', 'false')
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
function fit() {
  const locations = [...points.map(approximate), ...ranked.map((r) => r.venue)]
  if (locations.length) map.fitBounds(locations.map(ll), { padding: [60, 75], maxZoom: 16, animate: false })
}
$('extent').onclick = fit

function participant(p) {
  const { lat, lon, label, mode, maxTimeMinutes } = p
  const hash = custom && $('coarse').checked ? p.geohash?.slice(0, 6) || encode(lat, lon, 6) : p.geohash
  return { ...(hash ? { geohash: hash } : { lat, lon }), label, mode, maxTimeMinutes, weight: p.weight ?? 1 }
}
function changeTo(index) {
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
  $('sample').hidden = edit
  $('group').hidden = !edit
  $('adapt').hidden = edit
  toggle('show', !edit)
  toggle('custom', edit)
  if (edit) renderPeople()
  update(true)
}
$('show').onclick = () => changeTo(trips.indexOf(sample))
$('custom').onclick = $('adapt').onclick = () => setView(true)
$('back').onclick = () => changeTo(trips.indexOf(sample) - 1)
$('forward').onclick = () => changeTo(trips.indexOf(sample) + 1)
$('scenario').onchange = () => changeTo($('scenario').selectedIndex)
$('fairness').onchange = () => update()
$('coarse').onchange = () => update(true)
$('cautious').onchange = () => update()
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
  engine.clear()
  renderPeople()
  update()
}
function add(lat, lon, geohash) {
  if (points.length >= 5) return
  const label = 'ABCDE'.split('').find((key) => !points.some((p) => p.label[0] === key))
  points.push({ lat, lon, geohash, label, mode: 'walk', maxTimeMinutes: 30 })
  renderPeople()
  update(true)
}
map.on('click', (e) => {
  if (custom) {
    const { lat, lng } = e.latlng.wrap()
    add(lat, lng)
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
      update()
    }
    el.querySelector('button').before(weight)
    const input = el.querySelector('input')
    input.value = p.maxTimeMinutes
    input.onchange = () => {
      p.maxTimeMinutes = Math.max(1, Math.min(1440, +input.value || 1))
      input.value = p.maxTimeMinutes
      update()
    }
    el.querySelector('button').onclick = () => {
      points.splice(i, 1)
      renderPeople()
      update()
    }
    $('people').append(el)
  }
}

function showAreas(isochrones, overlap) {
  for (const [i, p] of isochrones.entries()) {
    L.geoJSON(geometry(p), {
      style: { color: colours[i], fillOpacity: 0.065, opacity: 0.7, weight: 1.7 },
      interactive: false,
    }).addTo(zones)
  }
  for (const p of overlap)
    L.geoJSON(geometry(p), {
      style: { color: '#184536', weight: 2, fillOpacity: 0.15, dashArray: '5 4' },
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
        Object.assign(p, { lat, lon: lng, geohash: undefined })
        update()
      })
  })
}

function choose(i) {
  selected = i
  $('personal-result').textContent = ''
  resetPlayer()
  explain()
  journeys.clearLayers()
  const best = ranked[i]
  if (!best) return
  document
    .querySelectorAll('.result')
    .forEach((button, j) => button.setAttribute('aria-pressed', String(i === j)))
  $('map-title').textContent = best.venue.name + ' · ' + (custom ? 'Local estimate' : 'Sample times')
  for (const [j, p] of points.entries()) {
    const hash = participant(p).geohash
    const from = hash ? decode(hash) : p
    L.polyline([ll(from), ll(best.venue)], {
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
    const marker = L.marker(ll(v), { icon, title: v.name, zIndexOffset: j === selected ? 500 : 0 }).addTo(
      journeys,
    )
    marker.bindTooltip(v.name)
    marker.on('click', () => choose(j))
  }
}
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
      strategies[$('fairness').value][0] +
      ' ' +
      s.fairnessScore.toFixed(1) +
      ' min</small></span>'
    b.querySelector('b').textContent = s.venue.name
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
    b.onclick = () => choose(i)
    list.append(b)
  })
  choose(0)
}
async function update(refit = false) {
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
  journeys.clearLayers()
  ranked = []
  resetPlayer()
  explain()
  groupPanel()
  drawPeople()
  const participants = points.map(participant)
  const catalogue = sample.venues.map(({ name, venueType, lat, lon }) => ({ name, venueType, lat, lon }))
  const options = {
    participants,
    fairness,
    venueTypes: sample.venueTypes,
    strategy: 'isochrone',
    uncertainty: custom && $('cautious').checked ? 'upper' : 'centre',
  }
  $('code').textContent =
    `import { OfflineEngine, findRendezvous, type PlanningOptions } from 'rendezvous-kit'

// Estimate using sample places and straight-line travel times.
const options: PlanningOptions = ${JSON.stringify(options, null, 2)}
const venues = ${JSON.stringify(catalogue, null, 2)}
const results = await findRendezvous(new OfflineEngine(), {
  ...options,
  venueSearch: async () => venues,
})
console.log(results)`
  if (points.length < 2) {
    $('code').textContent = '// Add two or more starting points to generate an example.'
    $('status').textContent = 'Add at least two people to plan a meeting.'
    if (points.length && refit) map.setView(ll(points[0]), 13)
    return
  }
  try {
    if (custom) {
      const areas = await Promise.all(
        participants.map((p) =>
          engine.computeIsochrone(p.geohash ? decode(p.geohash) : p, p.mode, p.maxTimeMinutes),
        ),
      )
      if (version !== revision) return
      const rings = areas.map((area) => localArea(area.polygon, meridian()))
      showAreas(rings, intersectPolygonsAll(rings))
      // Use the sample venues as an optional, completely local catalogue.
      const result = await findRendezvous(engine, {
        ...options,
        venueSearch: async () => catalogue,
      })
      if (version !== revision) return
      ranked = result
      $('status').textContent = ranked.length
        ? ranked[0].venue.venueType === 'centroid'
          ? 'Shared area · suggested centre'
          : 'Nearby sample venues'
        : 'No shared destination within these limits. Increase the minutes or try a faster mode.'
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
function resetPlayer() {
  cancelAnimationFrame(frame)
  playing = false
  animation.clearLayers()
  travellers.length = 0
  $('play').textContent = '▷ Play journeys'
  $('clock').textContent = '0 min'
  $('progress').value = 0
  $('progress').disabled = $('play').disabled = !ranked.length
}
function seek(value) {
  const choice = ranked[selected]
  if (!choice) return
  const end = ll(choice.venue)
  const time = value * Math.max(...Object.values(choice.travelTimes))
  $('clock').textContent = time.toFixed(1) + ' min'
  $('progress').value = Math.round(value * 1000)
  for (const [i, p] of points.entries()) {
    const start = ll(approximate(p))
    const fraction = Math.min(1, time / Math.max(0.01, choice.travelTimes[p.label]))
    const position = start.map((x, j) => x + (end[j] - x) * fraction)
    const radius = (1000 * engine.speedsKmh[p.mode] * Math.min(time, p.maxTimeMinutes)) / 60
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
      opacity: 0.65,
      fillOpacity: 0.075,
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
  const scores = ranked.map((r, i) => ({
    venue: r.venue,
    i,
    times: points.map((p) =>
      $('cautious').checked && custom && r.travelTimeRanges?.[p.label]
        ? r.travelTimeRanges[p.label].maxMinutes
        : r.travelTimes[p.label],
    ),
  }))
  const weights = points.map((p) => p.weight ?? 1)
  const times = scores[selected].times
  const longest = Math.max(...times)
  const who = points
    .filter((p, i) => times[i] === longest)
    .map((p) => p.label)
    .join(' and ')
  $('reason').textContent =
    choice.venue.name +
    ' · ' +
    who +
    ' ' +
    (times.filter((v) => v === longest).length > 1 ? 'travel' : 'travels') +
    ' longest at ' +
    longest +
    ' min. ' +
    times.reduce((n, t) => n + t, 0).toFixed(1) +
    ' min in total. Playback uses direct lines and estimated reach.'
  for (const [id, [label]] of Object.entries(strategies)) {
    const results = scores
      .map((r) => ({ ...r, score: computeFairnessScore(r.times, id, weights) }))
      .sort((a, b) => a.score - b.score)
    const best = results[0]
    const button = document.createElement('button')
    button.setAttribute('aria-pressed', String($('fairness').value === id))
    const number = document.createElement('small')
    number.textContent = label + ' · ' + best.score.toFixed(1) + ' min'
    const name = document.createElement('strong')
    name.textContent = best.venue.name
    button.append(number, name)
    button.onclick = () => {
      $('fairness').value = id
      update()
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
  if (!ranked.length) {
    list.textContent = 'Choose a feasible group plan to start voting.'
    return
  }
  const votes = new Map()
  for (const [i, p] of points.entries()) {
    const field = document.createElement('label')
    field.textContent = p.label
    const select = document.createElement('select')
    select.add(new Option('Choose a place', ''))
    for (const [j, r] of ranked.entries()) select.add(new Option(r.venue.name, String(j)))
    select.onchange = () => {
      if (!select.value) votes.delete(i)
      else votes.set(i, Number(select.value))
      const tally = ranked
        .map((r, j) => ({ name: r.venue.name, n: [...votes.values()].filter((k) => k === j).length }))
        .sort((a, b) => b.n - a.n)
      $('vote-total').textContent = tally
        .filter((t) => t.n)
        .map((t) => t.name + ' · ' + t.n)
        .join('   /   ')
    }
    field.append(select)
    list.append(field)
  }
}
function privateMap() {
  toggle('tiles', false)
  map.removeLayer(street)
  engine.clear()
}
$('make-local').onclick = () => {
  if (points.length < 2 && trips.length) changeTo(0)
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
if (!restorePlan() && trips.length) changeTo(0)
else if (!trips.length) {
  sample = { venues: [], venueTypes: [] }
  $('show').disabled = true
  map.setView([51.45, -2.59], 12)
  setView(true)
}
if (trips.length !== ids.length + 4) {
  document.querySelector('#showcase h2').textContent = 'Sample journeys'
  document.querySelector('#showcase p').textContent =
    'Some trips could not be loaded. You can still plan with your own starting points.'
}
$('planner').inert = false
$('planner').removeAttribute('aria-busy')
$('copy-code').disabled = false
