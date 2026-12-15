// Turn glyphs and leg distances. Pure functions, so Node can test them.
// Paths are the planner's own set (docs/turn-list.js) on a 32 x 32 grid.
// Direction comes only from the typed manoeuvre, never from prose or locale.
// Roundabouts show the exit count without inferring circulation.
export const paths = {
  straight: 'M16 28V5M8 13l8-8 8 8',
  right: 'M9 28V16q0-6 6-6h12M21 4l6 6-6 6',
  sharp: 'M7 28V11q0-9 7-4l12 10M25 9l1 8-9 1',
  slight: 'M9 28V17L22 5M13 5h9v9',
  reverse: 'M7 28V13a9 9 0 0 1 18 0v7M19 14l6 6 6-6',
  fork: 'M8 28v-6q0-6 6-10l11-7M15 3l10 2-2 10',
  merge: 'M8 28q0-8 5-11t5-9V4M11 11l7-7 7 7',
  flag: 'M7 29V5h18l-4 6 4 6H7',
  circle: 'M16 29v-3a10 10 0 1 1 .1 0M16 6V3M6 16H3M26 16h3',
  boat: 'M3 26q3 4 7 0 3 4 6 0 4 4 7 0 3 4 6 0M7 21l-3-7 12-4 12 4-3 7M10 11V5h12v6',
  // Not an arrow: `away` gives a compass word and no heading.
  offroute: 'M6 26L13 19M19 13L26 6M10 10L22 22',
}

const table = new Map()
const add = (glyph, mirror, ...types) => types.forEach((t) => table.set(t, { glyph, mirror }))
add('straight', false, 1, 7, 8, 17, 22)
add('slight', false, 2, 9)
add('slight', true, 3, 16)
add('flag', false, 4, 5, 6)
add('right', false, 10)
add('right', true, 15)
add('sharp', false, 11)
add('sharp', true, 14)
add('reverse', false, 12)
add('reverse', true, 13)
add('fork', false, 18, 20, 23)
add('fork', true, 19, 21, 24)
add('circle', false, 26, 27)
add('boat', false, 28, 29)
add('merge', false, 37)
add('merge', true, 38)

/** The glyph for a Valhalla manoeuvre type, or null when none is drawn (0, 25, 30 to 36, absent). */
export function glyphFor(type, roundaboutExit) {
  const hit = table.get(type)
  if (!hit) return null
  return { ...hit, count: type === 26 && Number.isInteger(roundaboutExit) && roundaboutExit > 0 ? roundaboutExit : null }
}

/** Distance of each step: the next step's start less this one's; null on the last. */
export function legs(steps) {
  return steps.map((s, i) => (i + 1 < steps.length ? steps[i + 1].metres - s.metres : null))
}
