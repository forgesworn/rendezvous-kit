// Pure helpers for trips with stops: wording, ordering and the rules that need
// no screen, so Node can test them. Every time, distance and note on a trip
// comes from the core; this file only words them.

export const maxStops = 4
/** The planned stays on offer, in minutes. */
export const stayOptions = [0, 5, 10, 15, 20, 25, 30, 45, 60, 90, 120]

/** A distance with its unit: metres under a kilometre, otherwise kilometres. */
export const distance = (m) => (m < 1000 ? Math.max(10, Math.round(m / 10) * 10) + ' m' : (m / 1000).toFixed(m < 10000 ? 1 : 0) + ' km')
export const duration = (minutes) => {
  const total = Math.max(1, Math.round(minutes))
  const h = Math.floor(total / 60)
  return h ? h + ' h ' + (total % 60) + ' min' : total + ' min'
}

/** A stay as the planner words it: 0 "No stay", under 60 "n min", whole hours "h h". */
export function stayLabel(minutes) {
  if (!minutes) return 'No stay'
  if (minutes < 60) return minutes + ' min'
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return m ? h + ' h ' + m + ' min' : h + ' h'
}

/** Reversing needs both ends chosen, and never turns a position into a destination. */
export const canReverse = ({ from, to }) => !!(from && to && !from.at)

/** Start and destination swap, the stops run the other way and each keeps its own stay. */
export const reverseTrip = ({ from, to, stops }) => ({ from: to, to: from, stops: [...stops].reverse() })

/** Swap stop `i` with its neighbour (`by` is -1 for earlier, 1 for later); the stay travels with it. */
export function moveStop(stops, i, by) {
  const j = i + by
  if (j < 0 || j >= stops.length) return stops
  const out = [...stops]
  ;[out[i], out[j]] = [out[j], out[i]]
  return out
}

/** The same place to within about a metre. */
export const samePlace = (a, b) => !!a && !!b && Math.abs(a.lat - b.lat) < 1e-5 && Math.abs(a.lon - b.lon) < 1e-5

/**
 * The first problem with a trip's stops, or null. `from` is the start; each stop is
 * `{ place }` with `place` null until chosen. Numbers are the traveller's, from 1.
 */
export function stopProblem(from, stops) {
  let before = from
  for (let i = 0; i < stops.length; i++) {
    const place = stops[i].place
    if (!place) return { index: i, text: 'Choose stop ' + (i + 1) + ' from the list, or remove it.' }
    if (samePlace(place, before)) return { index: i, text: 'This is the same place as the one before it. Choose another, or remove it.' }
    before = place
  }
  return null
}

/** "2 of 3 requests were sent", with no full stop. */
export const sentCount = (sent, legs) => sent + ' of ' + legs + (sent === 1 ? ' requests was sent' : ' requests were sent')

const sentence = (text) => (/[.!?]$/.test(text) ? text : text + '.')

/** What the status says once a leg has failed or the traveller has cancelled. */
export function tripStatus(kind, { leg, legs, sent, host, reason = '' }) {
  const count = sentCount(sent, legs) + '.'
  if (kind === 'cancelled') return 'Cancelled. ' + sentCount(sent, legs) + '; the rest were not.'
  if (kind === 'noRoute') return 'No route for leg ' + leg + ' of ' + legs + ': ' + sentence(reason) + ' ' + count
  if (kind === 'unusable') return 'No usable route for leg ' + leg + ' of ' + legs + '. One of its points is too far from a road. ' + count
  if (kind === 'service') return 'Leg ' + leg + ' of ' + legs + ': ' + sentence(reason) + ' ' + count
  if (kind === 'lost') return 'Leg ' + leg + ' of ' + legs + ' could not reach ' + host + '. ' + count
  if (kind === 'offline') return 'You are offline. Finding a route needs a connection. ' + count
  throw Error('No such status')
}

/** The trip's time line prefix for the stage a session is on, by the core's own fields. */
export function timeLinePrefix(info) {
  if (info.stage === 'firstWalk') return 'First walk ends about '
  if (info.stop) return 'Arrive at stop ' + ((info.part ?? 0) + 1) + ' about '
  return info.next ? 'Road route ends about ' : 'Arrive about '
}

/** Minutes from now to the trip's end while following a stage, or null when the core gives no figure (a ferry still ahead, or no trip). */
export const finishIn = (info, minutes) => (typeof info.afterMinutes === 'number' ? minutes + info.afterMinutes : null)

/** "Start" or "Start leg k of n" for where guidance would resume. */
export const startLabel = (resume, legs) => (resume ? 'Start leg ' + (resume.part + 1) + ' of ' + legs : 'Start')

/** What the status says after Stop, from the session as it stood. */
export function stoppedStatus(info, atStop) {
  if (atStop) return 'Guidance stopped at stop ' + ((info.part ?? 0) + 1) + ' of ' + ((info.parts ?? 1) - 1) + '. Location is off.'
  return 'Guidance stopped on leg ' + ((info.part ?? 0) + 1) + ' of ' + info.parts + '. Location is off.'
}

/**
 * Words for the trip screen from the core's summary: totals, one entry per
 * leg. `choices[k]` is how many options leg k has and `selected[k]` which is
 * chosen; `names[k]` is the leg's destination.
 */
export function describeTrip(summary, { names, choices, selected, traffic = [] }) {
  const n = summary.legs.length
  const out = {
    time: duration(summary.durationMinutes),
    distance: distance(summary.distanceKm * 1000),
    stays: summary.waiting > 0 ? 'Includes ' + stayLabel(summary.waiting) + ' of stays' : null,
    ferry: summary.ferry ? 'Includes a ferry. Check its times before you go.' : null,
    legs: [],
  }
  out.spoken = ['Trip', out.time, out.distance, out.stays ? out.stays.toLowerCase() : null].filter(Boolean).join(', ')
  summary.legs.forEach((leg, k) => {
    const last = k === n - 1
    const where = last ? 'the destination' : 'stop ' + (k + 1)
    const time = duration(leg.minutes)
    const km = distance(leg.km * 1000)
    const detail = km + (leg.stay > 0 ? ' · Stay ' + stayLabel(leg.stay) : '')
    const choice = choices[k] > 1 ? 'Route ' + (selected[k] + 1) + ' of ' + choices[k] + ' · Change' : 'Directions'
    const lines = [leg.walks, leg.access].filter(Boolean)
    const chips = [...(leg.warnings ?? []), ...(traffic[k] ? [traffic[k]] : [])]
    out.legs.push({
      traffic: Boolean(traffic[k]),
      name: names[k],
      time,
      detail,
      lines,
      chips,
      choice,
      label:
        'Leg ' + (k + 1) + ' of ' + n + ', to ' + where + ', ' + names[k] + '. ' + time + ', ' + km + '.' +
        (leg.stay > 0 ? ' Stay ' + stayLabel(leg.stay) + '.' : '') +
        lines.map((l) => ' ' + sentence(l)).join('') +
        (chips.length ? ' ' + chips.join(', ') + '.' : '') +
        ' ' + choice.replace(' · ', '. ') + '.',
    })
  })
  return out
}
