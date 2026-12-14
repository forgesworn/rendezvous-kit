// Unit tests for the web's pure helpers: glyph choice and leg distances.
import assert from 'node:assert/strict'
import { glyphFor, legs, paths } from '../web/glyphs.js'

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
