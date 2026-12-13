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
    ...(startGap ? { startGap } : {}),
    ...(endGap ? { endGap } : {}),
    name,
    mode,
    path: route.geometry.coordinates.map(([lon, lat]) => [lat, lon]),
    steps: route.legs.map((leg) => ({
      index: leg.beginShapeIndex,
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
export function prepareGuide({ version, name, mode, path, steps, startGap, endGap }) {
  if (
    version !== 1 ||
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
  const track = prepareTrack(path)
  const starts = steps.map(({ index, text, minutes, street, speech }, i) => {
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
  let accepted,
    pending,
    reversing = 0,
    arrival = 0
  return {
    track,
    startGap,
    endGap,
    starts,
    times,
    nextTurn(index) {
      if (index + 1 >= last) return null
      const metres = starts[index + 1] - starts[index]
      return metres <= closeTurnMetres[mode] ? { metres, text: steps[index + 1].text } : null
    },
    reset() {
      accepted = pending = undefined
      reversing = arrival = 0
    },
    fix(lat, lon, accuracy) {
      if (!Number.isFinite(accuracy) || accuracy < 0) throw RangeError('Invalid accuracy')
      if (accuracy > 50) {
        accepted = pending = undefined
        reversing = arrival = 0
        return { state: 'uncertain' }
      }
      const pos = track.locate(lat, lon, accepted?.metres)
      if (pos.offsetMetres > Math.max(35, accuracy * 1.5)) {
        accepted = pending = undefined
        reversing = arrival = 0
        const [y, x] = pos.point
        const heading = initialBearing([lon, lat], [x, y])
        return {
          state: 'away',
          offset: pos.offsetMetres,
          point: pos.point,
          direction: compass[Math.round(heading / 45) % 8],
        }
      }
      if (accuracy <= 20 && pos.remainingMetres < arrivalZone && pos.offsetMetres < 16) arrival++
      else arrival = 0
      // A noisy fix can land on the other arm of a hairpin. If a large change
      // along the route covers very little ground, wait for a second match.
      // Never use held progress to infer arrival or to move the location marker.
      const tolerance = Math.min(20, 2 * accuracy)
      // Preview departure once. A fix on a short switchback can match the
      // next leg even though its accuracy circle still contains the start.
      // Only include it when the first turn will be displayed alongside it.
      const startRadius = Math.min(accuracy, 12)
      const departure =
        !accepted &&
        ((pos.metres < starts[1] && pos.metres <= startRadius) ||
          (last > 1 &&
            starts[1] <= closeTurnMetres[mode] &&
            pos.metres > starts[1] + 3 &&
            pos.metres < starts[2] &&
            pos.metres <= Math.min(30, 3 * accuracy) &&
            distanceFromCoords(lat, lon, ...path[0]) < Math.min(startRadius, pos.metres / 1.5)))
      const delta = accepted ? pos.metres - accepted.metres : 0
      const ground = Math.abs(delta) > tolerance ? distanceFromCoords(...accepted.point, ...pos.point) : 0
      const jump = Math.abs(delta) > tolerance && Math.abs(delta) > 1.5 * ground
      const sameArm =
        pending &&
        (Math.abs(pos.metres - pending.metres) <= tolerance ||
          Math.abs(pos.metres - pending.metres) <= 1.5 * distanceFromCoords(...pending.point, ...pos.point))
      // Two noisy fixes on either side of a corner can look far apart along
      // the road. Subtract both snap distances to bound movement on the ground
      // without keeping raw fixes. Three consecutive backward matches confirm a
      // reversal on a bend. A clear reversal needs no extra delay.
      const backwards = delta < -tolerance
      reversing = backwards ? reversing + 1 : 0
      const retracing =
        backwards && (reversing >= 3 || ground - accepted.offsetMetres - pos.offsetMetres > tolerance)
      if ((!jump || sameArm) && (delta >= 0 || retracing)) {
        accepted = pos
        pending = undefined
        reversing = 0
      } else {
        pending = jump ? pos : undefined
      }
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
      return {
        state: arrival >= 2 ? 'arrived' : 'following',
        step,
        until: step === hi ? until : 0,
        minutes,
        pos,
      }
    },
  }
}
