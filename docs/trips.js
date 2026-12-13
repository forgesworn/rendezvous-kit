const $ = (id) => document.getElementById(id)
const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })
const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' })
const distance = (km) => (km >= 1 ? km.toFixed(1) + ' km' : Math.round(km * 1000) + ' m')

/** Keep only the approved matrix in memory. Replays have no access to the router. */
export function recordMatrix() {
  const matrices = new Map()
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
    capture(live) {
      return {
        async computeRouteMatrix(from, to, mode, signal) {
          const matrix = await live.computeRouteMatrix(from, to, mode, signal)
          signal.throwIfAborted()
          matrices.set(key(mode, from, to), matrix)
          return matrix
        },
      }
    },
  }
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
    const minutes = Math.ceil(Math.max(times[i], route?.durationMinutes ?? 0))
    sub.textContent = [
      modes[p.mode],
      Number.isFinite(route?.distanceKm) ? distance(route.distanceKm) : '',
      minutes + ' min',
    ]
      .filter(Boolean)
      .join(' · ')
    name.append(title, sub)
    row.append(label, name)
    if (dated) {
      const start = new Date(arrival.getTime() - minutes * 60000)
      const leave = document.createElement('time')
      leave.dateTime = start.toISOString()
      leave.textContent = clock.format(start)
      const text = document.createElement('small')
      text.textContent = start.toDateString() === arrival.toDateString() ? 'Leave by' : day.format(start)
      leave.prepend(text)
      row.append(leave)
    }
    board.append(row)
  }
  $('timing-note').textContent =
    (dated ? 'Departures in your time zone. ' : 'Set a time to see when to leave. ') +
    (points.some((p) => p.mode === 'public_transit')
      ? 'Check timetables before leaving.'
      : routed || routes?.every(Boolean)
        ? 'Road estimates exclude live traffic.'
        : 'Straight-line estimates ignore roads and barriers.')
}

/** Bind a direction to the actual points in Valhalla's polyline, when provided. */
export function routeSteps(route, path, label, colour, focus) {
  const fold = document.createElement('details')
  const summary = document.createElement('summary')
  summary.style.setProperty('--person', colour)
  summary.textContent =
    label +
    ' · ' +
    Math.ceil(route.durationMinutes) +
    ' min' +
    (Number.isFinite(route.distanceKm) ? ' · ' + distance(route.distanceKm) : '')
  fold.append(summary)
  if (path.length > 1) {
    const all = document.createElement('button')
    all.textContent = 'Show this journey'
    all.className = 'focus-route'
    all.onclick = () => focus(path, colour, all)
    fold.append(all)
  }
  const list = document.createElement('ol')
  for (const leg of route.legs) {
    const li = document.createElement('li')
    const { beginShapeIndex: a, endShapeIndex: b } = leg
    const shown = Number.isInteger(a) && Number.isInteger(b) && a >= 0 && b >= a && b < path.length
    const instruction = document.createElement(shown ? 'button' : 'span')
    instruction.textContent = leg.instruction || leg.streetNames?.join(' / ') || 'No instruction available'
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
