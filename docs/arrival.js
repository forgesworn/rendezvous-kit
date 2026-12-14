import { schedule } from './lib/itinerary-kit.js'
import { walkTime } from './approach.js'

/** Display whole minutes for short journeys and hours with any remaining
 * minutes for longer ones. Ignore rounding noise from adding step times. */
export function duration(minutes) {
  const n = Math.max(0, Math.ceil(minutes - 1e-9))
  return n < 60 ? n + ' min' : Math.floor(n / 60) + ' h' + (n % 60 ? ' ' + (n % 60) + ' min' : '')
}

// Segments already checked by prepareGuide. A stored journey only has step
// durations. Do this once per preview, independently of the number of fixes.
function timing(part) {
  let road = 0
  for (let i = 0; i < part.steps.length - 1; i++) road += part.steps[i].minutes
  // Ignore floating-point noise when adding fractional minutes from the steps.
  road = Math.ceil(road - 1e-9)
  const last = walkTime(part.walk)
  return {
    road,
    last,
    total: walkTime(part.firstWalk) + road + last,
    startGap: !!part.startGap && !part.firstWalk,
    endGap: !!part.endGap && !part.walk,
    ferry: part.steps.some((s) => s.ferry),
  }
}

/** Project remaining legs in elapsed seconds. A new fix replaces the current
 * stage only. The stops following it keep their planned stays. */
export function arrivalPlan(parts, stays, index) {
  const [current, ...next] = parts.slice(index).map(timing)
  const travel = next.map((t) => t.total * 60)
  const breaks = stays.slice(index).map((n) => n * 60)
  const gaps = next.some((t) => t.startGap || t.endGap)
  const crossing = next.some((t) => t.ferry)
  return (now, stage, minutes, { reached, ferry, gap } = {}) => {
    const resting = stage === 'stop'
    if (crossing || ferry || (stage === 'firstWalk' && current.ferry)) return null
    const pauses = breaks.slice()
    if (resting) pauses[0] = Math.max(0, pauses[0] - Math.max(0, Math.floor((now - reached) / 1000)))
    let remaining = resting ? 0 : Math.ceil(minutes * 60 - 1e-9)
    if (stage === 'firstWalk') remaining += current.road * 60
    if (stage === 'firstWalk' || stage === 'road') remaining += current.last * 60
    const plan = schedule([remaining, ...travel], pauses)
    const times = plan.legs.map(([begin, end]) => [now + begin * 1000, now + end * 1000])
    if (resting) times.shift()
    return {
      finish: now + plan.duration * 1000,
      times,
      leave: resting ? reached + breaks[0] * 1000 : undefined,
      gaps: gaps || !!gap || (!resting && current.endGap),
    }
  }
}

const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })
const date = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' })
// Match the planner's whole-minute arrival promise. Round the projected
// instant once, retaining seconds while moving between minute boundaries.
const round = (stamp) => Math.ceil(Math.floor(stamp / 1000) / 60) * 60000
function clock(now, stamp) {
  const value = round(stamp)
  return (
    (new Date(now).toDateString() === new Date(value).toDateString() ? '' : date.format(value) + ' ') +
    time.format(value)
  )
}
function difference(finish, target) {
  if (!Number.isFinite(target)) return ''
  const delta = (round(finish) - round(target)) / 60000
  if (!delta) return 'On time'
  const n = Math.abs(delta)
  const span = n < 1440 ? duration(n) : Math.floor(n / 1440) + ' d'
  return span + (delta > 0 ? ' late' : ' early')
}

const $ = (id) => document.getElementById('guide-' + id)
const write = (node, value) => {
  if (node.textContent !== value) node.textContent = value
}

/** A local arrival board for the current journey dialog. Recording a stop
 * keeps only its start time until the user changes leg or closes the dialog. */
export function arrivalBoard(parts, stays, index, target, signal) {
  const panel = $('eta'),
    list = $('timeline')
  let calculate = arrivalPlan(parts, stays, index)
  let timer, reached, rendered
  function clear() {
    clearTimeout(timer)
    reached = rendered = undefined
    panel.hidden = true
    panel.open = false
    for (const id of ['end', 'next-time', 'delta']) $(id).textContent = ''
    list.replaceChildren()
  }
  signal.addEventListener('abort', clear, { once: true })
  function show(now, result) {
    if (!result) {
      panel.hidden = true
      return
    }
    const { finish, times, gaps } = result
    const first = index + Number(reached !== undefined)
    const key = [first, new Date(now).toDateString(), gaps, ...times.map(([, end]) => round(end))].join('|')
    if (rendered === key && !panel.hidden) return
    rendered = key
    const stop = first < parts.length - 1 ? 'Stop ' + (first + 1) + ' · ' + clock(now, times[0][1]) : ''
    const note = gaps ? 'Access time extra' : difference(finish, target)
    const text = 'Finish ' + clock(now, finish)
    panel.hidden = false
    write($('end'), text)
    write($('next-time'), stop)
    write($('delta'), note)
    $('delta').classList.toggle('late', !gaps && round(finish) > round(target))
    const rows = times.map(([, end], i) => {
      const n = first + i
      const li = document.createElement('li'),
        name = document.createElement('span'),
        at = document.createElement('strong')
      name.textContent = parts[n].name
      at.textContent = clock(now, end)
      li.append(name, at)
      if (stays[n]) {
        const pause = document.createElement('small')
        pause.textContent = 'Stay ' + duration(stays[n]) + ' · Leave ' + clock(now, times[i + 1][0])
        li.append(pause)
      }
      return li
    })
    const noteRow = document.createElement('li')
    noteRow.textContent =
      (Number.isFinite(target) ? 'Arrive by ' + clock(now, target) + ' · ' : '') +
      'Estimates exclude live traffic' +
      (gaps ? ' and access gaps.' : '.')
    list.replaceChildren(...rows, noteRow)
  }
  function refresh() {
    clearTimeout(timer)
    if (reached === undefined || document.hidden || signal.aborted) return
    const now = Date.now()
    const delay = stays[index] * 60000
    const leave = reached + delay
    const left = Math.max(0, Math.ceil((leave - now) / 60000))
    write($('left'), delay ? 'Leave ' + clock(now, leave) : 'No planned stay')
    write($('time'), delay ? ' · ' + (left ? duration(left) + ' left' : 'Stay complete') : '')
    show(now, calculate(now, 'stop', 0, { reached }))
    const remaining = leave - now
    const wait = remaining > 0 ? ((remaining - 1) % 60000) + 1 : 60000 - ((now - 1000) % 60000)
    timer = setTimeout(refresh, wait + 20)
  }
  document.addEventListener('visibilitychange', refresh, { signal })
  return {
    clear,
    change(part) {
      clear()
      parts[index] = part
      calculate = arrivalPlan(parts, stays, index)
    },
    follow(stage, minutes, flags) {
      const now = Date.now()
      show(now, calculate(now, stage, minutes, flags))
    },
    rest() {
      reached = Date.now()
      refresh()
    },
  }
}
