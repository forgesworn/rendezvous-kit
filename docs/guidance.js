import { prepareTrack } from './map/index.js'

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
  const starts = steps.map(({ index, text, minutes, street }, i) => {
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
        return { state: 'away', offset: pos.offsetMetres }
      }
      if (accuracy <= 20 && pos.remainingMetres < 16 && pos.offsetMetres < 16) arrival++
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
      const step = pos.metres < Math.min(8, starts[1]) ? 0 : hi
      return { state: arrival >= 2 ? 'arrived' : 'following', step, until: step ? until : 0, minutes, pos }
    },
  }
}
