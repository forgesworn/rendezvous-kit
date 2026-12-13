import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { labelBox, lineLabel, overlaps } from './labels.js'

const vectors = readFileSync(new URL('./rust/src/labels-vectors.txt', import.meta.url), 'utf8')
  .trim()
  .split('\n')
const box = ([x, y, w, h, degrees]) => labelBox(x, y, w, h, (degrees * Math.PI) / 180)
for (const line of vectors) {
  const [kind, ...args] = line.split(' ')
  const values = args.map(Number)
  if (kind === 'line') {
    const label = lineLabel(...values.slice(0, 8))
    if (values.length === 8) assert.equal(label, null, line)
    else {
      assert.ok(label && Math.abs(label.x - values[8]) < 1e-8 && Math.abs(label.y - values[9]) < 1e-8, line)
      assert.ok(Math.abs((label.angle * 180) / Math.PI - values[10]) < 1e-8, line)
    }
  } else {
    assert.equal(kind, 'box')
    const a = box(values),
      b = box(values.slice(5))
    assert.equal(overlaps(a, b), !!values[10], line)
    assert.equal(overlaps(b, a), !!values[10], line)
  }
}
assert.equal(lineLabel(NaN, 0, 100, 50, 100, 50, 20, 10), null)
assert.equal(lineLabel(0, 0, 100, 50, Infinity, 50, 20, 10), null)
assert.throws(() => labelBox(0, 0, -1, 4))
assert.throws(() => labelBox(0, 0, 2, 4, Infinity))
console.log('Label clipping and oriented overlaps passed', vectors.length, 'shared cases')
