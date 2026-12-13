import { prepareTrack } from './map/index.js'
import { initialBearing } from './lib/geohash/geodesy.js'

const compass = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west']

/** Keep only one person's path and directions. No group, live fixes or invitation data. */
export function journeyFor(route, name, mode) {
  return {
    version: 1,
    name,
    mode,
    path: route.geometry.coordinates.map(([lon, lat]) => [lat, lon]),
    steps: route.legs.map((leg) => ({
      index: leg.beginShapeIndex,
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
export function prepareGuide({ version, name, mode, path, steps }) {
  if (
    version !== 1 ||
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
  let previous,
    arrival = 0
  return {
    track,
    starts,
    times,
    reset() {
      previous = undefined
      arrival = 0
    },
    fix(lat, lon, accuracy) {
      if (!Number.isFinite(accuracy) || accuracy < 0) throw RangeError('Invalid accuracy')
      if (accuracy > 50) {
        arrival = 0
        return { state: 'uncertain' }
      }
      const pos = track.locate(lat, lon, previous)
      if (pos.offsetMetres > Math.max(35, accuracy * 1.5)) {
        arrival = 0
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
      previous = pos.metres
      let lo = 0,
        hi = last
      while (lo + 1 < hi) {
        const mid = (lo + hi) >>> 1
        if (starts[mid] <= pos.metres) lo = mid
        else hi = mid
      }
      const span = starts[hi] - starts[lo]
      const until = Math.max(0, starts[hi] - pos.metres)
      const minutes = times[hi] + (span ? (steps[lo].minutes * until) / span : 0)
      // Retain a turn at the junction itself. Limit the grace distance on
      // closely spaced turns so there is still time to preview the next one.
      const atTurn = lo > 0 && pos.metres - starts[lo] <= Math.min(3, span / 4)
      const starting = pos.metres < Math.min(8, starts[1] / 2)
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
