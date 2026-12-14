import { clearOf, validAreas } from './detours.js'
import { isLaneGuidance } from './lib/index.js'
import { turnDetails, checkTurn } from './turns.js'
import { validAvoid } from './drive.js'
import { prepareTrack } from './map/index.js'
import { distanceFromCoords, initialBearing } from './lib/geohash/geodesy.js'

// Show the following turn early when a short leg can fall between GPS fixes.
const closeTurnMetres = { walk: 20, cycle: 25, drive: 50 }
const compass = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west']

/** Metres between requested pins and road endpoints. Ignore small differences
 * inside the arrival zone. A distance is not evidence of a walkable connection.
 */
export function accessGaps(route) {
  const path = route.geometry?.coordinates ?? []
  const gap = (point, end) => {
    if (!point || !end) return 0
    const metres = distanceFromCoords(point.lat, point.lon, end[1], end[0])
    return metres > 500 ? Math.ceil(metres) : metres > 15 ? Math.round(metres) : 0
  }
  return [gap(route.origin, path[0]), gap(route.destination, path.at(-1))]
}

/** Display the unrouted portions separately from the timed route. */
export function accessNote([start, finish]) {
  const text = [start && start + ' m at start', finish && finish + ' m at finish'].filter(Boolean)
  return text.length ? 'Unrouted · ' + text.join(' · ') + '. Allow extra time.' : ''
}

/** The end of a road shape can be some distance from the destination pin. */
export function roadEnd(metres) {
  return 'Road route ends here. The pin is about ' + metres + ' metres away in a straight line. Check access.'
}

/** Keep only one person's path and directions. No group, live fixes or invitation data. */
export function journeyFor(route, name, mode) {
  const [startGap, endGap] = accessGaps(route)
  return {
    version: 1,
    ...(mode === 'drive' && route.laneGuidance ? { laneGuidance: route.laneGuidance } : {}),
    ...(mode === 'drive' && route.detours ? { detours: route.detours } : {}),
    ...(mode === 'drive' && route.avoid ? { avoid: route.avoid } : {}),
    ...(startGap ? { startGap } : {}),
    ...(endGap ? { endGap } : {}),
    name,
    mode,
    path: route.geometry.coordinates.map(([lon, lat]) => [lat, lon]),
    steps: route.legs.map((leg) => ({
      index: leg.beginShapeIndex,
      ...turnDetails(leg),
      ...(leg.ferry ? { ferry: true } : {}),
      street: typeof leg.streetNames?.[0] === 'string' ? leg.streetNames[0].slice(0, 100) : undefined,
      speech:
        typeof leg.verbalInstruction === 'string'
          ? leg.verbalInstruction.trim().slice(0, 500) || undefined
          : undefined,
      text: leg.instruction || leg.streetNames?.join(' / '),
      minutes: leg.durationMinutes,
    })),
  }
}

/** Build a local turn index and consume fixes without retaining a position history. */
export function prepareGuide({
  version,
  name,
  mode,
  path,
  steps,
  startGap,
  endGap,
  avoid,
  detours,
  laneGuidance,
}) {
  if (
    version !== 1 ||
    (detours !== undefined && (mode !== 'drive' || !validAreas(detours))) ||
    (avoid !== undefined && (mode !== 'drive' || !validAvoid(avoid))) ||
    [startGap, endGap].some(
      (gap) => gap !== undefined && (!Number.isInteger(gap) || gap < 15 || gap > 500),
    ) ||
    typeof name !== 'string' ||
    !name.trim() ||
    name.length > 160 ||
    !['walk', 'cycle', 'drive'].includes(mode) ||
    !Array.isArray(path) ||
    path.length > 100000 ||
    !Array.isArray(steps) ||
    steps.length < 2 ||
    steps.length > 10000 ||
    steps[0].index !== 0 ||
    steps.at(-1).index !== path.length - 1
  )
    throw Error('Incomplete journey')
  if (laneGuidance !== undefined && (mode !== 'drive' || !isLaneGuidance(laneGuidance, path.length)))
    throw Error('Invalid lane markings')
  const track = prepareTrack(path)
  if (detours && !detours.every((point) => clearOf(track, point))) throw Error('Drive crosses a marked area')
  const starts = steps.map(({ index, text, minutes, street, speech }, i) => {
    checkTurn(steps[i])
    if (speech !== undefined && (typeof speech !== 'string' || speech.length > 500))
      throw Error('Invalid spoken directions')
    if (street !== undefined && (typeof street !== 'string' || street.length > 100))
      throw Error('Invalid street name')
    if (
      typeof text !== 'string' ||
      !text.trim() ||
      text.length > 2000 ||
      !Number.isFinite(minutes) ||
      minutes < 0 ||
      minutes > 1440 ||
      (i && index < steps[i - 1].index)
    )
      throw Error('Incomplete directions')
    return track.distanceAt(index)
  })
  const last = starts.length - 1
  // Arrival should never cover a preceding turn or the whole of a short trip.
  const finalStart = starts.findLast((metres) => metres < track.lengthMetres)
  const arrivalZone = Math.min(16, (track.lengthMetres - finalStart) / 2)
  const times = new Float64Array(starts.length)
  for (let i = last - 1; i >= 0; i--) times[i] = times[i + 1] + steps[i].minutes
  // A marked junction can fall anywhere along a long instruction. Keep its
  // position separate so it never advances the turn, speech or arrival clock.
  let step = 0
  const lanes = (laneGuidance ?? []).map((junction, order) => {
    const { index } = junction
    while (step < last - 1 && steps[step + 1].index <= index) step++
    const metres = track.distanceAt(index)
    const span = starts[step + 1] - starts[step]
    const minutes = times[step] - (span ? (steps[step].minutes * (metres - starts[step])) / span : 0)
    return { ...junction, order, step, atTurn: steps[step].index === index, metres, minutes }
  })
  function approaching(pos, accuracy) {
    if (!lanes.length || pos !== accepted || accuracy > 20 || pos.offsetMetres > 15) return
    let lo = 0,
      hi = lanes.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (lanes[mid].metres <= pos.metres) lo = mid + 1
      else hi = mid
    }
    const lane = lanes[lo]
    if (!lane) return
    const until = lane.metres - pos.metres
    const margin = Math.max(4, accuracy, pos.offsetMetres)
    const before = lane.atTurn ? lane.step - 1 : lane.step
    // Avoid showing the next diagram across a turn or an ambiguous fix.
    if (
      until > 400 ||
      until <= margin ||
      pos.metres < starts[before] ||
      (before > 0 && pos.metres - starts[before] <= margin) ||
      (lo && pos.metres - lanes[lo - 1].metres <= margin)
    )
      return
    return { ...lane, until }
  }
  let accepted,
    pending,
    reversing = 0,
    aligned = 0,
    arrival = 0
  return {
    lanes,
    track,
    startGap,
    endGap,
    starts,
    times,
    nextTurn(index) {
      if (index + 1 >= last) return null
      const metres = starts[index + 1] - starts[index]
      const limit = closeTurnMetres[mode]
      if (metres > limit) return null
      const next = { metres, text: steps[index + 1].text }
      // At a tight cluster the next fix can be beyond both following turns.
      // Keep the same total preview distance, and never preview arrival.
      if (index + 2 < last && starts[index + 2] - starts[index] <= limit) {
        next.after = { metres: starts[index + 2] - starts[index + 1], text: steps[index + 2].text }
      }
      return next
    },
    reset() {
      accepted = pending = undefined
      reversing = aligned = arrival = 0
    },
    fix(lat, lon, accuracy) {
      if (!Number.isFinite(accuracy) || accuracy < 0) throw RangeError('Invalid accuracy')
      if (accuracy > 50) {
        accepted = pending = undefined
        reversing = aligned = arrival = 0
        return { state: 'uncertain' }
      }
      const limit = Math.max(35, accuracy * 1.5)
      let pos = track.locate(lat, lon, accepted?.metres, accuracy)
      // A continuity preference is useful for turns. Only the closest
      // distance to the entire route can establish a deviation.
      if (accepted && pos.offsetMetres > limit) pos = track.locate(lat, lon)
      if (pos.offsetMetres > limit) {
        accepted = pending = undefined
        reversing = aligned = arrival = 0
        const [y, x] = pos.point
        const heading = initialBearing([lon, lat], [x, y])
        return {
          state: 'away',
          offset: pos.offsetMetres,
          point: pos.point,
          direction: compass[Math.round(heading / 45) % 8],
        }
      }
      // A noisy fix can land on the other arm of a hairpin. If a large change
      // along the route covers very little ground, wait for a second match.
      // Never use held progress to infer arrival or to move the location marker.
      const tolerance = Math.min(20, 2 * accuracy)
      // A loop can end within a single fix's uncertainty of its start.
      // Don't commit to a distant leg (or announce arrival) on that evidence.
      const startRadius = Math.min(accuracy, 12)
      if (
        (!accepted || accepted.metres === 0) &&
        last > 1 &&
        pos.metres >= starts[1] &&
        distanceFromCoords(lat, lon, ...path[0]) <= startRadius
      ) {
        const distant = pos.metres > 3 * accuracy || pos.metres >= starts[2]
        if (distant || !pending) {
          // Keep the start as the reference for the next fix. A single
          // point just outside this radius can still be on the wrong arm.
          if (distant && !accepted) accepted = track.locate(...path[0], 0, accuracy)
          pending = distant ? undefined : pos
          return {
            state: 'following',
            step: 0,
            until: 0,
            remaining: track.lengthMetres,
            minutes: times[0],
            pos,
          }
        }
      }
      const departure = !accepted && pos.metres < starts[1] && pos.metres <= startRadius
      const delta = accepted ? pos.metres - accepted.metres : 0
      // Confirm a sharp bend once the distance along the road exceeds one
      // accuracy radius. Reversals still have to clear both accuracy circles.
      const ground = Math.abs(delta) > tolerance / 2 ? distanceFromCoords(...accepted.point, ...pos.point) : 0
      const jump = Math.abs(delta) > tolerance / 2 && Math.abs(delta) > 1.5 * ground
      const sameArm =
        pending &&
        (Math.abs(pos.metres - pending.metres) <= tolerance ||
          Math.abs(pos.metres - pending.metres) <= 1.5 * distanceFromCoords(...pending.point, ...pos.point))
      // Two noisy fixes on either side of a corner can look far apart along
      // the road. Subtract both snap distances to bound movement on the ground
      // without keeping raw fixes. On an ambiguous bend, require three
      // consecutive matches within a metre of the line or five if scattered.
      // Clear movement back along the road needs no extra delay.
      const backwards = delta < -tolerance
      reversing = backwards ? reversing + 1 : 0
      aligned = backwards && pos.offsetMetres <= 1 ? aligned + 1 : 0
      const retracing =
        backwards &&
        (aligned >= 3 || reversing >= 5 || ground - accepted.offsetMetres - pos.offsetMetres > tolerance)
      if ((!jump || sameArm) && (delta >= 0 || retracing)) {
        accepted = pos
        pending = undefined
        reversing = aligned = 0
      } else {
        pending = jump ? pos : undefined
      }
      // A short final leg can be narrower than the accuracy radius. Count
      // two actual endpoint matches. One ambiguous fix between them is only
      // tolerable on that same final leg, still within range of the endpoint.
      const shortFinish = finalStart > 0 && arrivalZone < Math.min(accuracy, 16)
      const nearEnd =
        accuracy <= 20 &&
        pos.offsetMetres < 16 &&
        pos.metres > finalStart &&
        (!shortFinish || distanceFromCoords(lat, lon, ...path.at(-1)) <= Math.min(16, accuracy))
      const hit = nearEnd && pos.remainingMetres < arrivalZone
      const arrived = hit && arrival > 0 && (!jump || sameArm)
      // Keep the age of the last hit, dropping it after one ambiguous fix.
      arrival = hit ? 1 : arrival === 1 && shortFinish && nearEnd ? 2 : 0
      const progress = accepted.metres
      let lo = 0,
        hi = last
      while (lo + 1 < hi) {
        const mid = (lo + hi) >>> 1
        if (starts[mid] <= progress) lo = mid
        else hi = mid
      }
      const span = starts[hi] - starts[lo]
      const until = Math.max(0, starts[hi] - progress)
      const minutes = times[hi] + (span ? (steps[lo].minutes * until) / span : 0)
      // Retain a turn at the junction itself. Limit the grace distance on
      // closely spaced turns so there is still time to preview the next one.
      const atTurn = lo > 0 && progress - starts[lo] <= Math.min(3, span / 4)
      const starting = departure || progress < Math.min(8, starts[1] / 2)
      const step = starting ? 0 : atTurn ? lo : hi
      const lane = !arrived && !starting && !atTurn ? approaching(pos, accuracy) : undefined
      return {
        ...(lane ? { lane } : {}),
        state: arrived ? 'arrived' : 'following',
        step,
        until: step === hi ? until : 0,
        minutes,
        remaining: track.lengthMetres - progress,
        confirmed: accepted,
        pos,
      }
    },
  }
}
