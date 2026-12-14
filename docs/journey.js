import { journeyCamera, metreRing, progressLine } from './guide-view.js'
import { drawAreas } from './detours.js'
import { laneStrip, preferred } from './lanes.js'
import { turnBanner, turnList } from './turn-list.js'
import { junctionFrame, departureArrow, laneFrame } from './turns.js'
import { permission, nearby, region } from './maps.js'
import { home } from './places.js'
import { overview } from './overview.js'
import { directionArrow } from './trips.js'
import { GuidanceCues } from './lib/index.js'
import { installVoice, spokenTurn } from './voice.js'
import {
  checkedWalk,
  prepareWalk,
  walkingRequest,
  walkingNotes,
  walkingMinutes,
  walkTime,
  remainingGaps,
} from './approach.js'
import { recoverySession, router, routerAvailable } from './recovery.js'
import { prepareGuide, roadEnd, accessNote } from './guidance.js'
import { arrivalBoard, duration } from './arrival.js'
import { chooseMap, followMap } from './follow-map.js'
import { mapChoices, downloadMap, mapLayer } from './route-map.js'
import { readSavedJourney, saveJourney, forgetJourney } from './saved.js'
import { tileAt } from './map/index.js'
import { unwrapLongitude } from './lib/geohash/geodesy.js'

const $ = (id) => document.getElementById(id)
const distance = (m) => (m >= 1000 ? (m / 1000).toFixed(1) + ' km' : Math.round(m) + ' m')
const modes = { walk: 'Walk', drive: 'Drive', cycle: 'Cycle' }
const buttonIds = [
  'guide-start',
  'guide-continue',
  'guide-stop',
  'guide-prev',
  'guide-next',
  'guide-steps',
  'guide-centre',
  'guide-compass',
  'guide-fit',
  'guide-detail',
  'guide-atlas',
  'guide-cancel',
  'guide-save',
  'guide-close',
  'guide-check-first',
  'guide-first',
  'guide-remove-first',
  'guide-check-walk',
  'guide-road',
  'guide-walk',
  'guide-remove',
]
/** Open or discard a previously saved journey. Never start tracking on restore. */
export function savedJourneys(basemap) {
  const report = (text) => ($('journey-message').textContent = text)
  $('open-journey').onclick = async () => {
    try {
      const { journey, tiles } = await readSavedJourney()
      const layer = tiles && (await mapLayer(tiles))
      if (!$('options').open) return
      if (journey.version === 2) openItinerary(journey, basemap.area(), { tiles, layer })
      else openJourney(journey, basemap.area(), { tiles, layer })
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

// Only a local archive can follow the viewport. A requested start or arrival map
// is a fixed neighbourhood independent of panning, rerouting and GPS.
/** Draw from the fixed overview and any open local archive, without live tiles. */
export function localMap(map, area, signal, id = 'guide-overview') {
  const layer = overview(map, region, () => $('desk').classList.contains('night'), id)
  if (!area?.archive || area.header.maxZoom < 15) return layer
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
  return layer
}

// Derive text only from the returned route. Don't request labels for the live viewport.
function streetLabels(map, shape, steps, arrows, location) {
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
    location.eachLayer((pin) => {
      if (pin.options.metreRing) return
      const { x, y } = map.latLngToContainerPoint(pin.getLatLng())
      seen.push({ x, y, w: 12 })
    })
    const top = $('guide-banner').offsetHeight + 32
    for (const { street, point } of anchors) {
      const pt = map.latLngToContainerPoint(point)
      const half = Math.min(94, street.length * 3.75 + 6)
      if (pt.x < 0 || pt.x > size.x || pt.y < 0 || pt.y > size.y || seen.some((s) => s.name === street))
        continue
      const side = half + 22
      const positions = [
        [0, -26],
        [0, 26],
        [side, 0],
        [-side, 0],
        [0, -49],
        [0, 49],
      ]
      const offset = positions.find(([dx, dy]) => {
        const x = pt.x + dx,
          y = pt.y + dy
        return (
          x - half >= 5 &&
          x + half <= size.x - 5 &&
          y > top &&
          y < size.y - 92 &&
          !seen.some((s) => Math.abs(x - s.x) < s.w + half + 8 && Math.abs(y - s.y) < 32)
        )
      })
      if (!offset) continue
      const [dx, dy] = offset
      const text = document.createElement('span')
      text.textContent = street
      const icon = L.divIcon({
        className: 'guide-street',
        iconSize: [half * 2, 22],
        iconAnchor: [half - dx, 11 - dy],
        html: text,
      })
      L.marker(point, { icon, interactive: false, keyboard: false, zIndexOffset: -500 }).addTo(labels)
      seen.push({ name: street, x: pt.x + dx, y: pt.y + dy, w: half })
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

// Restore the complete trip before making any part available. Switching legs
// closes the old map and stops location tracking before the next preview.
/** Open a chosen leg with the rest of the selected itinerary available offline. */
export function openItinerary(record, area, { points, onPart, tiles, layer, arriveBy } = {}) {
  const { parts, stays, index } = record
  if (
    record.version !== 2 ||
    !Array.isArray(parts) ||
    parts.length < 2 ||
    parts.length > 5 ||
    !Array.isArray(stays) ||
    stays.length !== parts.length - 1 ||
    !stays.every((v) => Number.isInteger(v) && v >= 0 && v <= 120) ||
    !Number.isInteger(index) ||
    index < 0 ||
    index >= parts.length
  )
    throw Error('Invalid trip')
  for (const part of parts) {
    prepareGuide(part)
    prepareWalk(part, 'firstWalk')
    prepareWalk(part)
    if (part.mode !== parts[0].mode) throw Error('Invalid trip mode')
  }
  function preview(i, tiles, layer) {
    const itinerary = { ...record, index: i }
    openJourney(parts[i], area, {
      tiles,
      layer,
      itinerary,
      arriveBy,
      preview,
      origin: points?.[i],
      destination: points?.[i + 1],
      onWalk: onPart
        ? (key, walk) => {
            parts[i] = { ...parts[i], [key]: walk }
            onPart(i, parts[i])
          }
        : undefined,
    })
  }
  preview(index, tiles, layer)
}

/** Preview one journey on a dedicated local map. Position updates are opt-in. */
export function openJourney(
  plan,
  area,
  { origin, destination, onWalk, tiles, layer, itinerary, preview: previewPart, arriveBy } = {},
) {
  const primary = prepareGuide(plan)
  const { name } = plan
  const prepared = { firstWalk: prepareWalk(plan, 'firstWalk'), walk: prepareWalk(plan) }
  let pending
  let journey = plan.firstWalk ?? plan,
    original = prepared.firstWalk ?? primary,
    guide = original,
    mode = journey.mode
  let cues = new GuidanceCues(mode)
  let recovery, spoken, path, steps, last, shape, labels
  const dialog = $('guide')
  if (dialog.open) return
  const partMenu = $('guide-part')
  partMenu.replaceChildren()
  partMenu.hidden = !itinerary
  partMenu.disabled = false
  let nextPart
  if (itinerary) {
    itinerary.parts.forEach((part, i) => {
      const stay = itinerary.stays[i]
      partMenu.add(
        new Option(
          'Leg ' +
            (i + 1) +
            ' of ' +
            itinerary.parts.length +
            ' · ' +
            part.name +
            (stay ? ' · Stay ' + duration(stay) : ''),
          String(i),
        ),
      )
    })
    partMenu.selectedIndex = itinerary.index
    partMenu.onchange = () => {
      if (pending || watch !== undefined || partMenu.disabled || !dialog.open) return
      nextPart = partMenu.selectedIndex
      dialog.close()
    }
  }
  const session = new AbortController()
  const { signal } = session
  const board = arrivalBoard(
    itinerary ? [...itinerary.parts] : [plan],
    itinerary?.stays ?? [],
    itinerary?.index ?? 0,
    arriveBy,
    signal,
  )
  const onward = $('guide-continue')
  const hasNext = itinerary && itinerary.index + 1 < itinerary.parts.length
  const status = (text) => ($('guide-status').textContent = text)
  let includesFerry = false,
    loadingStreets = false,
    remoteRoute = false
  const serviceLabel = (remote) => {
    remoteRoute = remote
    $('guide-label').textContent =
      modes[mode] +
      (remote || loadingStreets ? ' · ForgeSworn' : ' · On this device') +
      (includesFerry ? ' · Check ferry times' : '')
  }
  serviceLabel(false)
  $('guide-name').textContent = name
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
  const camera = journeyCamera(map, $('guide-compass'))
  const ring = metreRing.bind(null, map)
  const backdrop = localMap(map, area, signal)
  if (layer) backdrop.routeMap(layer)
  const canLoadDetail = () => !area && $('streets').value.trim() === home + 'map.json'
  let endMap
  const neighbourhoods = new Map()
  const showLanes = laneStrip()
  let selectedLane
  function detailChoice() {
    const middle = !!selectedLane || (step > 0 && step < last)
    const first = !middle && journey === plan.firstWalk
    const label = middle ? 'Turn' : first ? 'Start' : 'Arrival'
    const [lat, lon] = middle
      ? path[selectedLane?.index ?? steps[step].index]
      : first
        ? plan.firstWalk.path[0]
        : (plan.walk ?? plan).path.at(-1)
    const key = [15, ...tileAt(lat, lon, 15)].join('/')
    const loaded = middle ? [...neighbourhoods.values()].some((area) => area[key]) : neighbourhoods.has(label)
    return { label, lat, lon, key, loaded }
  }
  function detailButton(live) {
    const button = $('guide-detail')
    if (live || !canLoadDetail()) {
      button.hidden = true
      return
    }
    const { label, loaded, key } = detailChoice()
    button.hidden = loaded || !!tiles?.has(key)
    button.textContent = label + ' map'
  }
  const line = (points, color, weight) => L.polyline(points, { color, weight, interactive: false }).addTo(map)
  const casing = line([], '#fff', 10)
  const routeLine = progressLine(map)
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

  const marked = L.layerGroup().addTo(map)
  const location = L.layerGroup().addTo(map)
  let step = 0,
    watch,
    timeout,
    centred = false,
    here,
    nearest,
    sessionNumber = 0
  // The expanded arrival list changes the space available for the map.
  // Keep the current centre, including any deliberate pan by the traveller.
  let nextShape
  const resize = new ResizeObserver(() => {
    if (!signal.aborted && dialog.open) {
      map.invalidateSize()
      if (nextShape) frame(nextShape)
      else if (centred && here) centre()
    }
  })
  resize.observe($('guide-map'))
  signal.addEventListener('abort', () => resize.disconnect(), { once: true })
  function draw(next, prepared) {
    nextShape = undefined
    selectedLane = undefined
    showLanes()
    drawAreas(marked.clearLayers(), next.detours, ring)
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
    routeLine.draw(shape)
    focus.setLatLngs([])
    arrows.clearLayers()
    startPin.setLatLng(shape[0])
    endPin.setLatLng(shape.at(-1))
    labels?.remove()
    labels = streetLabels(map, shape, steps, arrows, location)
    $('guide-progress').max = guide.track.lengthMetres
  }
  draw(journey, original)
  function endNote(rerouted) {
    if (journey === plan.firstWalk)
      return 'First walk ends here. Check access, then select ' + modes[plan.mode] + ' when ready.'
    if (journey.walk)
      return (
        'Road route ends here. Once stopped, select Final walk for the last ' +
        walkTime(journey.walk) +
        ' min. Check access.'
      )
    return rerouted
      ? 'Road route ends near the original stop. Check access to the pin.'
      : roadEnd(original.endGap)
  }
  function showTurn(index, until, remaining, minutes, lane) {
    const between = lane && !lane.atTurn
    const start = between ? lane.index : steps[index].index
    const end = steps[index + 1]?.index ?? path.length - 1
    if (index !== step || focus.isEmpty() || selectedLane !== lane) {
      const part = shape.slice(start, end + 1)
      focus.setLatLngs(part)
      arrows.clearLayers()
      turnBanner(between ? undefined : steps[index])
      if (part.length > 1)
        directionArrow(
          map,
          arrows,
          departureArrow(shape, guide, start, end, mode),
          '#4437a6',
          'turn-arrow guide-arrow',
        )
      turn.setLatLng(shape[start]).addTo(map)
      if (Number.isFinite(map.getZoom())) labels.paint()
    }
    step = index
    selectedLane = lane
    $('guide-distance').textContent =
      until == null
        ? 'Step ' + (index + 1) + ' of ' + steps.length
        : until > 4
          ? 'In ' + distance(until)
          : 'Now'
    $('guide-index').hidden = until == null
    $('guide-index').textContent = until == null ? '' : 'Step ' + (index + 1) + ' of ' + steps.length
    const short = index === last && (journey === plan.firstWalk || original.endGap || guide.endGap)
    const stopNumber = hasNext ? itinerary.index + 1 : undefined
    const text = short
      ? endNote(guide !== original)
      : index === last && until !== null
        ? stopNumber
          ? 'Stop ' + stopNumber + ' · ' + name
          : until > 4
            ? 'Arrive at ' + name
            : 'Near the end of the route'
        : between
          ? steps[index].street || 'After step ' + (index + 1)
          : steps[index].text
    if (between) $('guide-distance').textContent = 'Diagram ' + (lane.order + 1) + ' of ' + guide.lanes.length
    const next = until == null ? null : guide.nextTurn(index)
    const turnText = $('guide-turn')
    const followText = (turn) =>
      turn ? 'Then ' + (turn.metres >= 1 ? 'in ' + distance(turn.metres) + ' · ' : '') + turn.text : ''
    const then = followText(next) + (next?.after ? '\n' + followText(next.after) : '')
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
      : spokenTurn(steps[index].speech || text, until, index === last, next, stopNumber)
    $('guide-left').textContent = distance(remaining) + ' left'
    $('guide-time').textContent = 'About ' + duration(minutes)
    $('guide-progress').value = guide.track.lengthMetres - remaining
    $('guide-next').disabled = index === last
    if (between) spoken = text + '. ' + preferred(lane.lanes) + ' from the left. Check road signs.'
    $('guide-prev').disabled = index === 0 && !between
  }
  function frame(points) {
    camera.north()
    const height = map.getSize().y
    map.fitBounds(points, {
      animate: false,
      maxZoom: 18,
      paddingTopLeft: [40, Math.min(height * 0.4, $('guide-banner').offsetHeight + 28)],
      paddingBottomRight: [58, Math.min(94, height * 0.34)],
    })
  }
  function preview(index, whole = false, lane) {
    const marking = lane ?? guide.lanes.find((item) => item.step === index && item.atTurn)
    showLanes(marking, 'From the left')
    showTurn(
      index,
      null,
      guide.track.lengthMetres - (lane?.metres ?? guide.starts[index]),
      lane?.minutes ?? guide.times[index],
      lane,
    )
    detailButton(false)
    const gaps = accessNote(remainingGaps(plan, [plan.startGap, plan.endGap]))
    const walks = walkingNotes(plan)
    if (walks) {
      const minutes = primary.times[0] + walkingMinutes(plan)
      const check = plan.mode === 'drive' ? 'Check parking and access.' : 'Check cycle parking and access.'
      status(walks + ' · ' + duration(minutes) + ' total. ' + (gaps || check))
    } else
      status(
        gaps ||
          (marking ? 'Mapped lanes · Check road signs.' : 'Preview · Use the arrows to check each step.'),
      )
    map.invalidateSize({ pan: false })
    frame(
      whole
        ? shape
        : lane && !lane.atTurn
          ? laneFrame(shape, guide, lane.index)
          : junctionFrame(shape, guide, steps, index, mode),
    )
  }
  function controls(live) {
    const atlas = $('guide-atlas')
    atlas.hidden = live || !canLoadDetail() || (!!tiles && !mapChoices(itinerary ?? plan, tiles).length)
    atlas.textContent = tiles ? 'More detail' : 'Route map'
    detailButton(live)
    $('guide-start').textContent =
      plan.firstWalk || plan.walk
        ? 'Follow ' + (journey === plan ? 'road route' : 'walk')
        : 'Follow my location'
    onward.hidden = true
    onward.onclick = null
    $('guide-start').hidden = live
    $('guide-stop').hidden = !live
    $('guide-prev').hidden = $('guide-next').hidden = live
    $('guide-save').hidden = live
    $('guide-steps').hidden = live
    partMenu.hidden = live || !itinerary
    $('guide-centre').hidden = true
    for (const leg of walks) {
      const { key, pin, label, gap, check, select, remove } = leg
      check.hidden = live || !onWalk || !walkingRequest(plan, pin, key) || !routerAvailable()
      if (!check.hidden) check.textContent = 'Check ' + label.toLowerCase() + ' · ' + gap + ' m gap'
      select.hidden = !plan[key]
      remove.hidden = !onWalk || !plan[key]
      if (plan[key]) {
        select.textContent = label + '\n' + duration(walkTime(plan[key]))
        select.setAttribute('aria-pressed', String(journey === plan[key]))
      }
    }
    $('guide-legs').hidden = live || !(plan.firstWalk || plan.walk)
    $('guide-road').textContent = modes[plan.mode] + '\n' + duration(primary.times[0])
    $('guide-road').setAttribute('aria-pressed', String(journey === plan))
    if (live) map.invalidateSize({ pan: false })
  }
  // Each leg owns its own track, prompts and permission to follow location.
  function stage(key) {
    board.clear()
    voice.cancel()
    journey = key ? plan[key] : plan
    original = key ? prepared[key] : primary
    mode = journey.mode
    cues = new GuidanceCues(mode)
    draw(journey, original)
    controls(false)
    preview(0, true)
  }
  function changeWalk(key, walk) {
    const next = { ...plan, [key]: walk }
    prepared[key] = prepareWalk(next, key)
    plan = next
    // Walk changes alter the fixed footprint. Never expand it silently.
    if (tiles) {
      tiles = layer = undefined
      backdrop.routeMap()
    }
    onWalk(key, walk)
    board.change(plan)
    stage(walk ? key : null)
  }
  const walks = [
    {
      key: 'firstWalk',
      pin: origin,
      label: 'First walk',
      gap: plan.startGap,
      check: $('guide-check-first'),
      select: $('guide-first'),
      remove: $('guide-remove-first'),
    },
    {
      key: 'walk',
      pin: destination,
      label: 'Final walk',
      gap: plan.endGap,
      check: $('guide-check-walk'),
      select: $('guide-walk'),
      remove: $('guide-remove'),
    },
  ]
  function busy(value) {
    partMenu.disabled = value
    $('guide-cancel').hidden = !pending || !value
    for (const id of [
      'guide-start',
      'guide-continue',
      'guide-save',
      'guide-detail',
      'guide-atlas',
      'guide-road',
      'guide-next',
      'guide-steps',
      'guide-prev',
    ])
      $(id).disabled = value
    if (!value) {
      $('guide-next').disabled = step === last
      $('guide-prev').disabled = step === 0
    }
    for (const { check, select, remove } of walks) check.disabled = select.disabled = remove.disabled = value
  }
  busy(false)
  $('guide-road').onclick = () => stage()
  for (const leg of walks) {
    leg.select.onclick = () => stage(leg.key)
    leg.remove.onclick = () => changeWalk(leg.key, undefined)
    leg.check.onclick = () => checkWalk(leg)
  }
  async function checkWalk({ key, pin, gap, label }) {
    const request = walkingRequest(plan, pin, key)
    if (!request || pending || !onWalk || !routerAvailable()) return
    const first = key === 'firstWalk'
    const points = first ? 'starting pin and planned road start' : 'planned road endpoint and destination pin'
    if (
      !(await permission(
        'Check ' + label.toLowerCase() + '?',
        'dl.forgesworn.dev on Hetzner will receive the ' +
          points +
          ', walking mode and IP for one request. No live location or group details. A matching walk will be added to this journey. Check access and parking.',
      ))
    )
      return
    if (signal.aborted || !dialog.open || document.hidden || !routerAvailable()) return
    await requestExtra(
      first ? 'Checking the path to the road…' : 'Checking the path to your destination…',
      'Could not confirm a walking connection. Check access across the ' + gap + ' m gap.',
      async (signal) => {
        const route = await router.computeRoute(request.from, request.to, 'walk', signal)
        const walk = checkedWalk(plan, pin, route, key)
        return () => changeWalk(key, walk)
      },
    )
  }
  $('guide-cancel').onclick = cancelRequest
  $('guide-atlas').onclick = async () => {
    if (!canLoadDetail() || pending || watch !== undefined) return
    const planned = plan
    const choices = mapChoices(itinerary ?? planned, tiles)
    if (!choices.length)
      return status('Outside coverage or too far for one route map. Try an end map or a local archive.')
    const choice = await chooseMap(choices, { legs: itinerary?.parts.length, signal })
    if (!choice || !canLoadDetail() || planned !== plan) return
    const { plan: area, count } = choice
    await requestExtra(
      'Loading route map…',
      'Route map unavailable. Your directions are still here.',
      async (signal) => {
        const fixed = await downloadMap(
          area,
          signal,
          (n) => status('Loading route map · ' + n + ' of ' + count),
          tiles,
        )
        const ready = await mapLayer(fixed)
        return () => {
          tiles = fixed
          layer = ready
          backdrop.routeMap(layer)
          controls(false)
          preview(step, false, selectedLane)
          status('Route map ready. Step through the turns or save it offline.')
        }
      },
    )
  }
  $('guide-detail').onclick = async () => {
    if (!canLoadDetail() || pending || watch !== undefined || $('guide-detail').hidden) return
    const { label, lat, lon, key, loaded } = detailChoice()
    if (loaded) return
    const first = label === 'Start'
    const junction = label === 'Turn'
    const selected = step
    const marking = selectedLane
    const current = journey
    if (
      !(await permission(
        junction ? 'Load a map at this turn?' : first ? 'Load a start map?' : 'Load an arrival map?',
        'dl.forgesworn.dev on Hetzner will receive your IP and a fixed area around the planned ' +
          (junction ? 'turn' : first ? 'start' : 'end') +
          ' of this journey. Up to nine street tiles. No live position or map movements.' +
          (junction
            ? ' Only the last turn map is kept, until you close the journey.'
            : ' This detail lasts until you close the journey.'),
      ))
    )
      return
    if (!canLoadDetail() || selected !== step || marking !== selectedLane || journey !== current) return
    await requestExtra(
      junction
        ? 'Loading streets around the turn…'
        : first
          ? 'Loading the starting area…'
          : 'Loading the arrival area…',
      label + ' map unavailable. You can still use the overview.',
      async (signal) => {
        const { detail } = await nearby({ lat, lon }, [], null, signal)
        if (!detail[key]) throw Error('Missing centre tile')
        return () => {
          neighbourhoods.set(label, detail)
          $('guide-detail').hidden = true
          backdrop.replace(Object.assign({}, ...neighbourhoods.values()))
          if (junction) preview(selected, false, marking)
          else if (first) stage('firstWalk')
          else if (plan.walk) stage('walk')
          else preview(last)
          status(
            junction
              ? 'Turn map loaded. Choose another turn map to replace it.'
              : label + ' map loaded. Street detail stays in this view until you close the journey.',
          )
        }
      },
    )
  }
  async function requestExtra(message, failure, load) {
    if (pending || signal.aborted || !dialog.open || document.hidden || watch !== undefined) return
    const job = (pending = new AbortController())
    busy(true)
    status(message)
    try {
      const apply = await load(job.signal)
      if (!job.signal.aborted && dialog.open && !document.hidden) apply()
    } catch {
      if (!job.signal.aborted && dialog.open) status(failure)
    } finally {
      if (job === pending && !signal.aborted) {
        pending = undefined
        busy(false)
      }
    }
  }
  function cancelRequest() {
    if (!pending) return
    pending.abort()
    pending = undefined
    busy(false)
    status('Request cancelled. Your route is unchanged.')
  }
  function stop() {
    board.clear()
    voice.cancel()
    endMap?.()
    endMap = undefined
    if (guide !== original) backdrop.routeMap(layer)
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
    camera.clear()
    routeLine.reset()
    here = nearest = null
    location.clearLayers()
    controls(false)
  }
  function pause() {
    stop()
    preview(step)
    status('Location stopped. Browse the route or restart when ready.')
  }
  let placing = false
  function centre() {
    if (!here) return
    centred = true
    $('guide-centre').hidden = true
    placing = true
    try {
      if (nearest) frame([here, nearest])
      else camera.follow(here)
    } finally {
      placing = false
    }
  }
  function detach() {
    centred = false
    $('guide-centre').hidden = !here
  }
  map.on('dragstart zoomstart', () => {
    if (!placing && centred && here) detach()
  })
  $('guide-compass').onclick = () => {
    camera.toggle()
    centre()
  }
  $('guide-centre').onclick = centre
  $('guide-fit').onclick = () => {
    detach()
    frame(nextShape ?? (nearest && here ? [...shape, here] : shape))
  }
  function browse(index, lane) {
    if (!onward.hidden) {
      if (nextShape) draw(journey, original)
      board.clear()
      controls(false)
    }
    preview(index, false, lane)
    voice.say(spoken)
  }
  $('guide-steps').onclick = () => {
    if (watch !== undefined || pending || signal.aborted || !dialog.open || !onward.hidden) return
    const label =
      journey === plan.firstWalk ? 'First walk' : journey === plan.walk ? 'Final walk' : modes[mode]
    const entries =
      journey === plan.firstWalk || original.endGap
        ? steps.with(last, { ...steps[last], text: endNote(false) })
        : steps
    turnList({
      steps: entries,
      guide,
      step,
      selectedLane,
      title: label + ' · ' + name,
      distance,
      signal,
      choose: browse,
    })
  }
  $('guide-prev').onclick = () => browse(selectedLane && !selectedLane.atTurn ? step : step - 1)
  $('guide-next').onclick = () => browse(step + 1)
  $('guide-stop').onclick = pause
  function offerNext(label, action) {
    $('guide-start').hidden = $('guide-atlas').hidden = $('guide-detail').hidden = true
    $('guide-steps').hidden = true
    onward.hidden = false
    onward.textContent = label
    onward.onclick = () => {
      if (dialog.open && !signal.aborted && !document.hidden && !pending) action()
    }
    map.invalidateSize({ pan: false })
  }
  // Preview just the next selected leg. Keep the separate walks as separate
  // shapes. A gap between stages must never look like a verified connection.
  function showOnward(next) {
    const paths = []
    let lon = shape.at(-1)[1]
    for (const stage of [next.firstWalk, next, next.walk]) {
      if (!stage) continue
      const path = []
      for (const [lat, x] of stage.path) {
        lon = unwrapLongitude(x, lon)
        path.push([lat, lon])
      }
      paths.push(path)
    }
    drawAreas(marked.clearLayers(), next.detours, ring)
    nextShape = paths
    casing.setLatLngs(paths)
    routeLine.draw(paths, true)
    startPin.setLatLng(paths[0][0])
    endPin.setLatLng(paths.at(-1).at(-1))
    focus.setLatLngs([])
    turn.remove()
    arrows.clearLayers()
    labels?.remove()
    labels = streetLabels(map, paths[next.firstWalk ? 1 : 0], next.steps, arrows, location)
    frame(paths)
  }
  function atStop() {
    const i = itinerary.index
    const next = itinerary.parts[i + 1]
    const stay = itinerary.stays[i]
    const title = 'Stop ' + (i + 1) + ' of ' + (itinerary.parts.length - 1)
    turnBanner()
    $('guide-index').hidden = false
    $('guide-distance').textContent = title
    $('guide-index').textContent = stay ? 'Stay ' + duration(stay) : ''
    $('guide-turn').textContent = 'Next · ' + next.name
    $('guide-banner').scrollTop = 0
    status('Location stopped. Open the next leg when ready.')
    spoken = title + '. ' + (stay ? 'Planned stay ' + stay + ' minutes. ' : '') + 'Location stopped.'
    voice.say(spoken)
    board.rest()
    offerNext('Next leg →', () => {
      nextPart = i + 1
      dialog.close()
    })
    showOnward(next)
  }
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
      camera.clear()
      routeLine.reset()
      here = nearest = null
      $('guide-centre').hidden = true
      focus.setLatLngs([])
      turn.remove()
      arrows.clearLayers()
      board.clear()
      turnBanner()
      selectedLane = undefined
      showLanes()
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
        const short = journey === plan.firstWalk || original.endGap || guide.endGap
        const rerouted = guide !== original
        stop()
        preview(last)
        if (short) {
          const note = endNote(rerouted)
          $('guide-turn').textContent = spoken = note
          status(
            journey === plan.firstWalk
              ? 'First walk ended. Location stopped.'
              : 'Road route ended. Location stopped.',
          )
          voice.say(note)
          if (journey === plan.firstWalk) offerNext('Next · ' + modes[plan.mode], () => stage())
          else if (journey.walk) offerNext('Next · Final walk', () => stage('walk'))
          else if (hasNext) offerNext("I'm at the stop", atStop)
        } else if (hasNext) {
          atStop()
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
        recovery.away({ lat, lon, accuracy, timestamp })
      } else {
        recovery.clear()
        nearest = null
        routeLine.advance(update.confirmed)
        camera.sample(guide, update, mode, accuracy)
        showLanes(update.lane, update.lane ? 'In ' + distance(update.lane.until) : '', timestamp)
        showTurn(update.step, update.until, update.remaining, update.minutes)
        const stage = journey === plan.firstWalk ? 'firstWalk' : journey === plan.walk ? 'walk' : 'road'
        board.follow(stage, update.minutes, { ferry: includesFerry, gap: !!guide.endGap && !journey.walk })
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
      ring(here, {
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
      else {
        $('guide-centre').hidden = false
        labels.paint()
      }
    }
    function offerMap(replacement) {
      endMap?.()
      if (replacement) backdrop.routeMap(layer)
      endMap = followMap(replacement ?? itinerary ?? plan, {
        current,
        enabled: canLoadDetail,
        existing: tiles,
        downloading(active) {
          loadingStreets = active
          serviceLabel(remoteRoute)
        },
        replacement: !!replacement,
        apply(fixed, ready) {
          if (!replacement) {
            tiles = fixed
            layer = ready
          }
          backdrop.routeMap(ready)
        },
      })
    }
    recovery = recoverySession(journey, {
      join: journey === plan.firstWalk ? plan.path[0] : journey.walk?.path[0],
      auto: $('guide-auto'),
      once: $('guide-reroute'),
      current,
      report: status,
      serviceLabel,
      replace(next, prepared, sample) {
        draw(next, prepared)
        offerMap(next)
        move({
          coords: { latitude: sample.lat, longitude: sample.lon, accuracy: sample.accuracy },
          timestamp: sample.timestamp,
        })
      },
    })
    controls(true)
    offerMap()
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
        'This browser will keep the planner and ' +
          (itinerary
            ? 'all ' + itinerary.parts.length + ' legs of this trip, including stop names and stay times'
            : plan.firstWalk || plan.walk
              ? 'all stages of this journey'
              : 'one route') +
          (tiles ? ' and its route map' : '') +
          ', including its start and destination.' +
          ((itinerary?.parts ?? [plan]).some((p) => p.detours)
            ? ' This includes the exact centres of marked areas to avoid when rerouting.'
            : '') +
          ' It replaces any saved journey. Other pages on this origin may read it. Remove it under Maps & offline.',
      ))
    )
      return
    if (signal.aborted) return
    busy(true)
    status('Saving the planner and this journey…')
    try {
      await saveJourney(itinerary ?? plan, tiles)
      if (!signal.aborted) status('Saved. Open it from Maps & offline, even without a connection.')
    } catch {
      if (!signal.aborted) status('Could not save. Check available browser storage.')
    } finally {
      if (!signal.aborted) busy(false)
    }
  }
  $('guide-close').onclick = () => dialog.close()
  document.addEventListener(
    'visibilitychange',
    () => {
      if (!document.hidden) return
      cancelRequest()
      voice.mute()
      if (watch !== undefined) pause()
    },
    { signal },
  )
  window.addEventListener(
    'pagehide',
    () => {
      cancelRequest()
      stop()
      dialog.close()
    },
    { signal },
  )
  dialog.addEventListener(
    'close',
    () => {
      cancelRequest()
      session.abort()
      turnBanner()
      selectedLane = undefined
      showLanes()
      stop()
      map.remove()
      $('guide-map').replaceChildren()
      for (const id of buttonIds) $(id).onclick = null
      for (const id of [
        'name',
        'turn',
        'status',
        'label',
        'distance',
        'index',
        'left',
        'time',
        'road',
        'first',
        'walk',
        'check-first',
        'check-walk',
        'continue',
      ])
        $('guide-' + id).textContent = ''
      partMenu.onchange = null
      partMenu.hidden = true
      partMenu.replaceChildren()
      if (nextPart !== undefined && !document.hidden) {
        previewPart(nextPart, tiles, layer)
        partMenu.focus({ preventScroll: true })
      }
    },
    { once: true },
  )
  controls(false)
  preview(0, true)
}
