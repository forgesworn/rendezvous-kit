import { duration } from './arrival.js'
import { timetableCredit, walkNotice } from './metro.js'
import { accessGaps, accessNote, roadEnd } from './guidance.js'
import { walkingNotes, walkingMinutes, walkingKm, remainingGaps } from './approach.js'

/** Show the checked footpath separately from the road, without drawing a link over any gap. */
export function drawWalk(layer, path, first = false) {
  L.polyline(path, { color: 'white', weight: 8, interactive: false }).addTo(layer)
  L.polyline(path, {
    className: first ? 'first-walk' : 'final-walk',
    color: '#177456',
    weight: 5,
    dashArray: '5 6',
    interactive: false,
  }).addTo(layer)
}

/** Allow for a longer road estimate and round each stage up to a whole minute. */
export function departureMinutes(estimate, route) {
  if (route?.timetable) return route.timetable.requiredMinutes
  return Math.ceil(Math.max(estimate, route?.durationMinutes ?? 0)) + walkingMinutes(route)
}
const $ = (id) => document.getElementById(id)
const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })
const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' })
const distance = (km) => (km >= 1 ? km.toFixed(1) + ' km' : Math.round(km * 1000) + ' m')

/** Keep only the approved matrix in memory. Replays have no access to the router. */
export function recordMatrix() {
  const matrices = new Map()
  const schedules = new Map()
  const pair = (a, b) => JSON.stringify([a.lat, a.lon, b.lat, b.lon])
  const key = (mode, from, to) => JSON.stringify([mode, from, to])
  const replay = {
    async computeRouteMatrix(from, to, mode) {
      const result = matrices.get(key(mode, from, to))
      if (!result) throw Error('No matching road times')
      return result
    },
  }
  return {
    replay,
    schedule(from, to) {
      return schedules.get(pair(from, to))
    },
    capture(live) {
      return {
        async computeRouteMatrix(from, to, mode, signal) {
          const matrix = await live.computeRouteMatrix(from, to, mode, signal)
          signal.throwIfAborted()
          matrices.set(key(mode, from, to), matrix)
          if (mode === 'public_transit') {
            for (const { originIndex, destinationIndex, timetable } of matrix.entries)
              if (timetable) schedules.set(pair(from[originIndex], to[destinationIndex]), timetable)
          }
          return matrix
        },
      }
    },
  }
}

const sameDate = (a, b) => new Date(a).toDateString() === new Date(b).toDateString()
const preciseClock = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})
/** Retain sub-minute times supplied by the timetable, including across midnight. */
export const scheduledTime = (at, reference) =>
  (sameDate(at, reference) ? '' : day.format(at) + ' ') + (at % 60000 ? preciseClock : clock).format(at)

// A time between two services is interchange time. Keep the last wait at the
// meeting point separate from the time spent travelling.
function timetableNote(trip) {
  const wait = Math.floor(Math.round((trip.requiredMinutes - trip.durationMinutes) * 60000) / 60000)
  return (
    'Arrive ' +
    scheduledTime(trip.arrival, trip.departure) +
    (wait > 0 ? ' · ' + duration(wait) + ' early' : '')
  )
}

/** Show a local departure board for the current selection. Personal departure times stay on the device. */
export function departures(points, times, routes, modes, colours, routed) {
  const board = $('departures')
  board.replaceChildren()
  $('timing-note').textContent = ''
  if (!times) return
  const arrival = new Date($('when').value)
  const dated = Number.isFinite(arrival.getTime())
  for (const [i, p] of points.entries()) {
    const row = document.createElement('div')
    const route = routes?.[i]
    const label = document.createElement('span')
    label.className = 'pin'
    label.style.background = colours[i]
    label.textContent = p.label[0]
    const name = document.createElement('span')
    const title = document.createElement('strong')
    title.textContent = p.origin || p.geohash || p.label
    const sub = document.createElement('small')
    // A matrix cell and a route to the same place can differ slightly.
    const schedule = route?.timetable
    const transit = p.mode === 'public_transit'
    const minutes = schedule ? Math.ceil(schedule.durationMinutes) : departureMinutes(times[i], route)
    sub.textContent = [
      (route?.firstWalk ? 'Walk + ' : '') + modes[p.mode] + (route?.walk ? ' + walk' : ''),
      Number.isFinite(route?.distanceKm) ? distance(route.distanceKm + walkingKm(route)) : '',
      duration(minutes),
      schedule ? timetableNote(schedule) : transit ? 'No timetable' : '',
      walkingNotes(route),
      route && accessNote(remainingGaps(route, accessGaps(route))),
    ]
      .filter(Boolean)
      .join(' · ')
    name.append(title, sub)
    row.append(label, name)
    if (schedule || (dated && !transit)) {
      const start = new Date(schedule?.departure ?? arrival.getTime() - minutes * 60000)
      const leave = document.createElement('time')
      leave.dateTime = start.toISOString()
      leave.textContent = clock.format(start)
      const text = document.createElement('small')
      text.textContent = dated && sameDate(start, arrival) ? 'Leave by' : day.format(start)
      leave.prepend(text)
      row.append(leave)
    }
    board.append(row)
  }
  const scheduled = routes?.some((route) => route?.timetable)
  const missing = points.some((p, i) => p.mode === 'public_transit' && !routes?.[i]?.timetable)
  $('timing-note').textContent = [
    dated || scheduled ? 'Times in your time zone.' : 'Set a time to see when to leave.',
    scheduled && dated && routed ? 'Comparisons include time waiting at the meeting point.' : '',
    scheduled ? 'Check services before leaving.' : '',
    missing ? 'Transit needs a timetable for departure times.' : '',
    points.some((p) => p.mode !== 'public_transit')
      ? routed || routes?.every(Boolean)
        ? 'Road estimates exclude live traffic.'
        : 'Straight-line estimates ignore roads and barriers.'
      : '',
  ]
    .filter(Boolean)
    .join(' ')
  const localSchedule = routes?.find((route) => route?.timetable?.regional)?.timetable
  if (localSchedule)
    $('timing-note').append(' Scheduled services only. ' + walkNotice(localSchedule) + ' ', timetableCredit())
}

/** Bind a direction to the actual points in Valhalla's polyline, when provided. */
export function routeSteps(route, path, label, colour, focus, follow, stages) {
  const fold = document.createElement('details')
  const summary = document.createElement('summary')
  summary.style.setProperty('--person', colour)
  summary.textContent =
    label +
    ' · ' +
    Math.ceil(route.durationMinutes) +
    ' min' +
    (Number.isFinite(route.distanceKm) ? ' · ' + distance(route.distanceKm) : '')
  if (route.legs.some((leg) => leg.ferry)) summary.textContent += ' · Includes a ferry. Check sailings.'
  const gaps = remainingGaps(route, accessGaps(route))
  if (route.firstWalk || route.walk) summary.textContent += ' · ' + walkingNotes(route)
  if (gaps.some(Boolean)) summary.textContent += ' · ' + accessNote(gaps)
  fold.append(summary)
  if (path.length > 1) {
    const all = document.createElement('button')
    all.textContent = 'Show this journey'
    all.className = 'focus-route'
    all.onclick = () => focus(path, colour, all)
    fold.append(all)
    if (follow) {
      const guide = document.createElement('button')
      guide.className = 'follow-route'
      guide.textContent = 'Open journey'
      guide.setAttribute('aria-label', 'Open journey for ' + label)
      guide.onclick = follow
      fold.append(guide)
    }
  }
  const list = document.createElement('ol')
  for (const [i, leg] of route.legs.entries()) {
    const li = document.createElement('li')
    const { beginShapeIndex: a, endShapeIndex: b } = leg
    const shown = Number.isInteger(a) && Number.isInteger(b) && a >= 0 && b >= a && b < path.length
    const stage = stages?.[i]
    const instruction = document.createElement(shown || stage?.length ? 'button' : 'span')
    instruction.textContent =
      route.walk && leg === route.legs.at(-1)
        ? 'Road route ends here. Open journey and select Final walk for the last directions.'
        : gaps[1] && leg === route.legs.at(-1)
          ? roadEnd(gaps[1])
          : leg.instruction || leg.streetNames?.join(' / ') || 'No instruction available'
    if (route.timetable) {
      const timetable = route.timetable
      const { departure, arrival } = timetable.legs[i]
      const wait = i && Math.floor((departure - timetable.legs[i - 1].arrival) / 60000)
      const timing = document.createElement('small')
      timing.textContent =
        scheduledTime(departure, timetable.departure) +
        '–' +
        scheduledTime(arrival, departure) +
        (wait ? ' · ' + duration(wait) + ' wait to board' : '')
      instruction.append(timing)
      if (stage?.length) instruction.onclick = () => focus(stage, colour, instruction)
    }
    if (leg.distanceKm > 0) {
      const length = document.createElement('small')
      length.textContent = distance(leg.distanceKm)
      instruction.append(length)
    }
    if (shown) instruction.onclick = () => focus(path.slice(a, b + 1), colour, instruction)
    li.append(instruction)
    list.append(li)
  }
  fold.append(list)
  return fold
}

/** Use the longest segment to keep the arrow legible through short changes of bearing. */
export function directionArrow(map, highlight, path, colour, className = 'turn-arrow') {
  let start,
    end,
    length = 0
  for (let i = 1; i < path.length; i++) {
    const a = map.project(path[i - 1], 18),
      b = map.project(path[i], 18)
    const distance = a.distanceTo(b)
    if (distance > length) {
      length = distance
      start = a
      end = b
    }
  }
  if (!length) return
  const angle = Math.atan2(end.y - start.y, end.x - start.x) + (map.options.crs.rotation?.angle ?? 0)
  const centre = map.unproject(start.add(end).divideBy(2), 18)
  const icon = L.divIcon({
    className,
    iconSize: [26, 26],
    html:
      '<svg viewBox="0 0 26 26" aria-hidden="true" style="transform:rotate(' +
      angle +
      'rad)"><path d="M3 2L24 13L3 24L8 13Z" stroke="white" stroke-width="3" stroke-linejoin="round" fill="' +
      colour +
      '"/></svg>',
  })
  L.marker(centre, { icon, interactive: false, keyboard: false }).addTo(highlight)
}
