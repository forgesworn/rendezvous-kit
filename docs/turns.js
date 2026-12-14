import { ManoeuvreType as kind } from './lib/index.js'
import { foldName } from './map/names.js'

const reaches = { drive: 145, cycle: 80, walk: 48 }
const exits = new Set([kind.kExitLeft, kind.kExitRight, kind.kRoundaboutEnter, kind.kRoundaboutExit])

/** Only copy the manoeuvre fields that are used when browsing or following. */
export function turnDetails(leg) {
  const { type, roundaboutExit, sign } = leg
  return {
    ...(Number.isInteger(type) && type >= 0 && type <= 38 ? { type } : {}),
    ...(type === kind.kRoundaboutEnter && roundaboutExit !== undefined ? { roundaboutExit } : {}),
    ...(sign ? { sign } : {}),
  }
}

/** Validate optional route decorations when loading a saved journey. */
export function checkTurn({ type, roundaboutExit, sign }) {
  if (type !== undefined && (!Number.isInteger(type) || type < 0 || type > 38))
    throw Error('Invalid turn type')
  if (
    roundaboutExit !== undefined &&
    (type !== kind.kRoundaboutEnter ||
      !Number.isInteger(roundaboutExit) ||
      roundaboutExit < 1 ||
      roundaboutExit > 99)
  )
    throw Error('Invalid roundabout exit')
  if (sign === undefined) return
  if (!sign || typeof sign !== 'object' || Array.isArray(sign)) throw Error('Invalid sign')
  for (const [key, values] of Object.entries(sign)) {
    if (!['exitNumbers', 'branches', 'towards', 'names'].includes(key)) throw Error('Unknown sign')
    if (
      values !== undefined &&
      (!Array.isArray(values) ||
        values.length > 8 ||
        values.some((value) => typeof value !== 'string' || !value.trim() || value.length > 120))
    )
      throw Error('Invalid sign text')
  }
}

function ordinal(n) {
  if (n >= 11 && n <= 13) return n + 'th'
  return n + ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th')
}

/** Keep a roundabout count distinct from a signed junction identifier. */
export function signLines({ type, roundaboutExit, sign }) {
  const join = (list) => list?.join(' · ')
  return [
    type === kind.kRoundaboutEnter && roundaboutExit && ordinal(roundaboutExit) + ' exit',
    sign?.exitNumbers?.length &&
      ([kind.kRoundaboutEnter, kind.kRoundaboutExit].includes(type) ? 'Junction ' : 'Exit ') +
        join(sign.exitNumbers),
    join(sign?.branches),
    join(sign?.towards),
    join(sign?.names),
  ].filter(Boolean)
}

/** Build local search text once for the active stage. Preserve travel order. */
export function turnSearch(steps) {
  const rows = steps.map((step) => ({
    text: foldName([step.text, step.street, ...signLines(step)].filter(Boolean).join(' ')),
    junction: !!step.sign || exits.has(step.type),
  }))
  return (query, junctions) => {
    const words = foldName(query).split(' ').filter(Boolean)
    const matches = []
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]
      if ((!junctions || row.junction) && words.every((word) => row.text.includes(word))) matches.push(i)
    }
    return matches
  }
}

// A long straight can run far beyond the next junction with no intermediate
// vertices. Interpolate the edge at the preview boundary on the unwrapped map.
function section(shape, track, start, delta, limit) {
  const result = []
  const at = track.distanceAt(start)
  for (let i = start + delta; i >= 0 && i < shape.length; i += delta) {
    const d = Math.abs(track.distanceAt(i) - at)
    if (d > limit) {
      const prev = i - delta
      const before = Math.abs(track.distanceAt(prev) - at)
      const t = (limit - before) / (d - before)
      if (t > 0) result.push(shape[prev].map((v, j) => v + (shape[i][j] - v) * t))
      break
    }
    result.push(shape[i])
  }
  return result
}

/** Place the arrow near the turn, even when the following road runs for miles. */
export function departureArrow(shape, guide, start, end, mode) {
  const track = guide.track
  const length = Math.min(reaches[mode], track.distanceAt(end) - track.distanceAt(start))
  return length > 0 ? [shape[start], ...section(shape, track, start, 1, length)] : []
}

// A lane decision between instructions is its own junction on the path.
export function laneFrame(shape, guide, index) {
  return [
    ...section(shape, guide.track, index, -1, reaches.drive).reverse(),
    shape[index],
    ...section(shape, guide.track, index, 1, reaches.drive),
  ]
}

/** Frame the approach and departure together. Include a complete roundabout
 * for either of its paired turns when the two are within 500 metres. */
export function junctionFrame(shape, guide, steps, index, mode) {
  const { track, starts } = guide
  const reach = reaches[mode]
  const enter = steps[index].type === kind.kRoundaboutExit ? index - 1 : index
  const pair =
    steps[enter]?.type === kind.kRoundaboutEnter &&
    steps[enter + 1]?.type === kind.kRoundaboutExit &&
    starts[enter + 1] - starts[enter] <= 500
  const a = steps[pair ? enter : index].index
  const b = steps[pair ? enter + 1 : index].index
  return [
    ...section(shape, track, a, -1, reach).reverse(),
    ...shape.slice(a, b + 1),
    ...section(shape, track, b, 1, reach),
  ]
}
