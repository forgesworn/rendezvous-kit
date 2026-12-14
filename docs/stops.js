import { visitOrder, schedule } from './lib/itinerary-kit.js'
import { walkingMinutes, walkingKm, walkingNotes, remainingGaps } from './approach.js'
import { accessNote } from './guidance.js'
import { journeyChoices } from './choices.js'

const $ = (id) => document.getElementById(id)
const limit = 4 // At most five sources and five targets in one road matrix.
const labels = ['A', 'B', '1', '2', '3', '4']
const control = (id, label, text) => {
  const b = document.createElement('button')
  b.id = id
  b.textContent = text
  b.setAttribute('aria-label', label)
  b.title = label
  return b
}

/** Reuse the endpoint fields and their accessible search and entrance controls. */
export function stopEditor(change, retime) {
  const rows = []
  const fields = []
  for (let n = 1; n <= limit; n++) {
    const row = document.createElement('div')
    row.className = 'waypoint'
    const id = 'via-' + n
    const input = $('to').parentElement.cloneNode(true)
    const label = input.querySelector('label')
    label.htmlFor = id
    label.querySelector('span').textContent = labels[n + 1]
    label.lastChild.textContent = 'Stop'
    const field = input.querySelector('input')
    field.id = id
    field.setAttribute('aria-label', 'Stop ' + n)
    field.setAttribute('aria-controls', id + '-list')
    field.placeholder = 'Town, street or place'
    field.value = ''
    const list = $('to-list').cloneNode(false)
    list.id = id + '-list'
    list.setAttribute('aria-label', 'Stop ' + n + ' matches')
    const doors = $('to-access').parentElement.cloneNode(true)
    const menu = doors.querySelector('select')
    menu.id = id + '-access'
    menu.setAttribute('aria-label', 'Stop ' + n + ' access point')
    const view = doors.querySelector('button')
    view.id = id + '-view'
    view.setAttribute('aria-label', 'Show stop ' + n + ' entrances')
    const actions = document.createElement('div')
    actions.className = 'stop-actions'
    const caption = document.createElement('label')
    caption.textContent = 'Stay'
    const stay = document.createElement('select')
    stay.id = 'stay-' + n
    stay.setAttribute('aria-label', 'Time at stop ' + n)
    for (const v of [0, 5, 10, 15, 20, 25, 30, 45, 60, 90, 120]) stay.add(new Option(v + ' min', String(v)))
    stay.onchange = retime
    caption.append(stay)
    const up = control('up-' + n, 'Move stop ' + n + ' earlier', '↑')
    const down = control('down-' + n, 'Move stop ' + n + ' later', '↓')
    const remove = control('remove-' + n, 'Remove stop ' + n, '×')
    up.onclick = () => change(n - 1, -1)
    down.onclick = () => change(n - 1, 1)
    remove.onclick = () => change(n - 1, 0)
    actions.append(caption, up, down, remove)
    row.append(input, list, doors, actions)
    row.hidden = true
    $('stops').append(row)
    rows.push({ row, field, stay, up, down })
    fields.push(field)
  }
  return {
    fields,
    read(points) {
      return points
        .slice(2)
        .map((point, i) => ({ point, text: rows[i].field.value, stay: rows[i].stay.value }))
    },
    write(stops) {
      rows.forEach(({ row, field, stay, up, down }, i) => {
        field.value = stops[i]?.text ?? ''
        stay.value = stops[i]?.stay ?? '0'
        row.hidden = i >= stops.length
        up.hidden = down.hidden = stops.length < 2
        up.disabled = i === 0
        down.disabled = i === stops.length - 1
      })
      $('add-stop').hidden = stops.length === limit
      $('reverse').setAttribute(
        'aria-label',
        stops.length ? 'Reverse trip and stops' : 'Swap start and destination',
      )
      $('reverse').title = $('reverse').getAttribute('aria-label')
    },
    stays: (count) => rows.slice(0, count).map((row) => Number(row.stay.value)),
  }
}

/** Convert the rectangular directed road matrix to fixed-endpoint costs.
 * The destination need never be a source, nor the starting point a target.
 */
export async function fasterOrder(service, points, mode, signal) {
  const { entries } = await service.computeRouteMatrix(points.slice(0, -1), points.slice(1), mode, signal)
  signal.throwIfAborted()
  const costs = points.map(() => points.map(() => null))
  for (const { originIndex: i, destinationIndex: j, durationMinutes: t } of entries)
    if (Number.isFinite(t) && t >= 0) costs[i][j + 1] = Math.round(t * 60)
  const best = visitOrder(costs)
  if (!best) return null
  let current = 0
  for (let i = 1; i < points.length; i++) current += costs[i - 1][i] ?? Infinity
  return { order: best.order.slice(1, -1).map((i) => i - 1), saving: current - best.cost }
}

/** Request one pair at a time within a mode. A missing leg excludes the whole mode. */
export async function roadParts(service, points, mode, signal, areas = []) {
  const parts = []
  for (let i = 1; i < points.length; i++) {
    signal.throwIfAborted()
    const routes = await service.computeRoutes(
      points[i - 1],
      points[i],
      mode,
      signal,
      mode === 'drive' ? areas[i - 1] : undefined,
    )
    signal.throwIfAborted()
    const choices = journeyChoices(routes, points[i].name, mode)
    if (!choices.length) return null
    parts.push({ selected: choices[0], choices })
  }
  return parts
}

const minutes = (part) => Math.ceil(part.durationMinutes) + walkingMinutes(part.journey)
const length = (part) => part.distanceKm + walkingKm(part.journey)
const gaps = (part) => part.gaps && remainingGaps(part.journey, part.gaps)

/** Round each moving stage separately and count scheduled stays exactly once. */
export function combineParts(parts, stays) {
  const selected = parts.map((p) => p.selected)
  const { duration } = schedule(selected.map(minutes), stays)
  return {
    parts,
    durationMinutes: duration,
    distanceKm: selected.reduce((sum, p) => sum + length(p), 0),
    waiting: stays.reduce((sum, n) => sum + n, 0),
    ferry: selected.some((p) => p.ferry),
    hasGap: selected.some((p) => gaps(p)?.some(Boolean)),
    warnings: [...new Set(selected.flatMap((p) => p.warnings ?? []))],
  }
}

const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })
const date = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
})

/** Time the selected legs in the device time zone, counting each stay once. */
export function legTimes(trip, stays, at) {
  const timed = !trip.ferry && Number.isFinite(at)
  const { legs, start, end } = schedule(
    trip.parts.map((p) => minutes(p.selected)),
    stays,
    timed ? Math.floor(at / 60000) : undefined,
  )
  const fmt = new Date(start * 60000).toDateString() === new Date(end * 60000).toDateString() ? time : date
  return { legs, fmt }
}

/** Show individual departures and arrivals, route choices and access gaps. */
export function showParts(trip, points, stays, { duration, distance, choose, zoom, open }) {
  const list = $('road-legs')
  list.replaceChildren()
  list.hidden = !trip?.parts
  if (list.hidden) return
  const at = new Date($('solo-time').value).getTime()
  const timed = !trip.ferry && Number.isFinite(at)
  const { legs, fmt } = legTimes(trip, stays, at)
  trip.parts.forEach(({ selected, choices }, i) => {
    const item = document.createElement('li')
    const title = document.createElement('strong')
    const number = i + 1
    title.textContent = (i === stays.length ? 'B' : number) + ' · ' + points[number].name
    const [depart, arrive] = legs[i]
    const span = timed ? fmt.format(depart * 60000) + '–' + fmt.format(arrive * 60000) : ''
    const detail = document.createElement('small')
    detail.textContent = [
      span,
      duration(arrive - depart),
      distance(length(selected)),
      stays[i] ? 'Stay ' + duration(stays[i]) : '',
      ...(selected.warnings ?? []),
      selected.journey?.detours ? 'Detour' : '',
    ]
      .filter(Boolean)
      .join(' · ')
    item.append(title, detail)
    if (selected.journey) {
      const access = [walkingNotes(selected.journey), accessNote(gaps(selected))].filter(Boolean).join(' · ')
      if (access) {
        const note = document.createElement('small')
        note.textContent = access
        item.append(note)
      }
      if (choices.length > 1) {
        const routes = document.createElement('select')
        routes.id = 'part-route-' + number
        routes.setAttribute('aria-label', 'Route for leg ' + number)
        choices.forEach((path, k) => {
          const desc = [
            duration(minutes(path)),
            path.label,
            distance(length(path)),
            ...path.tags,
            ...path.warnings,
          ].join(' · ')
          routes.add(new Option(desc, String(k)))
        })
        routes.selectedIndex = choices.indexOf(selected)
        routes.onchange = () => {
          choose(i, choices[routes.selectedIndex])
          $(routes.id)?.focus({ preventScroll: true })
        }
        // Constrain the native menu's internal text box on narrow WebKit views.
        const menu = document.createElement('div')
        menu.className = 'leg-menu'
        menu.append(routes)
        item.append(menu)
      }
      const tools = document.createElement('div')
      const view = control('part-view-' + number, 'Show leg ' + number + ' on map', 'View on map')
      const go = control('part-open-' + number, 'Open leg ' + number + ' of ' + trip.parts.length, 'Open leg')
      view.onclick = () => zoom(i)
      go.onclick = () => open(i)
      tools.append(view, go)
      item.append(tools)
    }
    list.append(item)
  })
}
