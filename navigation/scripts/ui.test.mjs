// Unit tests for the web's pure helpers: glyph choice and leg distances.
import assert from 'node:assert/strict'
import { glyphFor, laneArrows, laneKind, laneMarks, legs, paths } from '../web/glyphs.js'
import { across, fitIsles, nearWords, projection, usableAcross } from '../web/picker.js'

const none = [0, 25, 30, 31, 32, 33, 34, 35, 36]
for (let type = 0; type <= 38; type++) {
  const g = glyphFor(type)
  if (none.includes(type)) assert.equal(g, null, 'type ' + type + ' draws nothing')
  else assert.ok(g && paths[g.glyph], 'type ' + type + ' has a glyph')
}
assert.equal(glyphFor(undefined), null)
assert.equal(glyphFor(10).mirror, false)
assert.equal(glyphFor(15).glyph, 'right')
assert.equal(glyphFor(15).mirror, true)
assert.equal(glyphFor(7).glyph, 'straight')
assert.deepEqual(glyphFor(26, 2), { glyph: 'circle', mirror: false, count: 2 })
assert.equal(glyphFor(27, 2).count, null, 'an exit shows no count')
assert.equal(glyphFor(25), null, 'merge with no side has no glyph')

// The core's cumulative distances for bayDrives route 0.
const cumulative = [0, 269.6, 1036.2, 1717.6, 2325.8, 2434.4]
const rounded = (m) => Math.max(10, Math.round(m / 10) * 10)
assert.deepEqual(
  legs(cumulative.map((metres) => ({ metres }))).map((m) => (m === null ? null : rounded(m))),
  [270, 770, 680, 610, 110, null],
)
console.log('Glyph map (types 0 to 38) and leg distances passed')

// The picker's projection and its inverse agree, so a pin lands where it is shown:
// Cardiff Castle seen from the Senedd, at three zooms and two screen sizes.
for (const k of [20, 2000, 200000])
  for (const [width, height] of [[390, 700], [1280, 800]]) {
    const p = projection({ lat: 51.4643, lon: -3.1631, k }, width, height)
    assert.ok(Math.abs(p.lon(p.x(-3.1812)) + 3.1812) < 1e-9, 'longitude round trip at ' + k)
    assert.ok(Math.abs(p.lat(p.y(51.4822)) - 51.4822) < 1e-9, 'latitude round trip at ' + k)
    assert.equal(p.x(-3.1631), width / 2, 'the centre is the middle of the view')
    assert.equal(p.y(51.4643), height / 2)
  }
assert.equal(Math.round(across(111320, 390)), 390, 'a metre a pixel at 111,320 pixels a degree')
assert.ok(usableAcross <= 5000, 'the pin is placed only when a pixel is a few metres')
for (const [width, height] of [[390, 600], [390, 2000], [1280, 600], [800, 200]]) {
  const p = projection({ lat: 55.35, lon: -4.4, k: fitIsles(width, height) }, width, height)
  const inside = (v, most) => v >= -1e-9 && v <= most + 1e-9
  assert.ok(inside(p.x(-10.6), width) && inside(p.x(1.8), width) && inside(p.y(60.9), height) && inside(p.y(49.8), height), 'the widest view fits the isles in ' + width + 'x' + height)
}
console.log('Map picker projection passed')

// Lane tiles: the way to follow last and at full weight, left arrows mirrored.
assert.deepEqual(laneMarks({ directions: ['straight', 'left'], active: true, selected: 'left' }), [
  { shape: 'straight', mirror: false, thin: true },
  { shape: 'right', mirror: true, thin: false },
])
assert.deepEqual(laneMarks({ directions: [], active: false }), [{ shape: 'none', mirror: false, thin: false }])
assert.deepEqual(laneMarks({ directions: ['slight left', 'uturn'], active: false }).map((m) => m.shape), ['slight right', 'uturn'])
assert.deepEqual([{ active: true, selected: 'left' }, { active: false, selected: 'left' }, { active: false }].map(laneKind), ['preferred', 'possible', 'other'])
for (const d of ['sharp left', 'left', 'slight left', 'straight', 'slight right', 'right', 'sharp right', 'uturn'])
  assert.ok(laneArrows[d.replace('left', 'right')], d)
for (const d of Object.values(laneArrows)) assert.match(d, /^(?:[MLQC][-\d. ]+)+$/, 'Absolute M, L, Q and C only, for the native parsers: ' + d)
console.log('Lane tiles passed')

// The picker's readout names at most the two drawn places nearest the pin.
assert.equal(nearWords([]), '')
assert.equal(nearWords(['Butetown']), 'Near Butetown')
assert.equal(nearWords(['Butetown', 'Atlantic Wharf', 'Grangetown']), 'Near Butetown and Atlantic Wharf')
console.log('Picker nearest names passed')
