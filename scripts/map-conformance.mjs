import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { lineLabel, labelBox, overlaps } from '../map-kit/labels.js'
import { tileAt, createMapper, projectFraction } from '../map-kit/index.js'
const vectors = JSON.parse(readFileSync('map-kit/vectors.json'))
const mapper = await createMapper(readFileSync('map-kit/tiles.wasm'))
let seed = 724
function rand() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return seed / 2 ** 32
}
for (let i = 0; i < 1024; i++) {
  const lat = rand() * 180 - 90,
    lon = rand() * 360 - 180,
    z = i % 25
  vectors.push([lat, lon, z, ...tileAt(lat, lon, z)])
}
for (const [lat, lon, z, x, y] of vectors) {
  assert.deepEqual(tileAt(lat, lon, z), [x, y])
  assert.deepEqual(mapper.tileAt(lat, lon, z), [x, y])
}
console.log('JS and Rust/Wasm agree on', vectors.length, 'tiles')
const road = [
  [0, 180, 0, 179.99, 0, -179.99],
  [0, 0, 0, 0, 0, 0],
  [1, 0, 0, 0, 1, 0],
  [0, 0, 1, 0, 2, 0],
]
for (let i = 0; i < 1024; i++) {
  const lat = rand() * 160 - 80,
    lon = rand() * 358 - 179
  road.push([lat + rand() / 100, lon + rand() / 100, lat, lon, lat + rand() / 100, lon + rand() / 100])
}
for (const row of road) {
  const f = projectFraction(...row)
  assert.ok(Math.abs(mapper.projectFraction(...row) - f) < 1e-9)
  row.push(f)
}
assert.throws(() => mapper.projectFraction(NaN, 0, 0, 0, 0, 0))
console.log('JS and Rust/Wasm agree on', road.length, 'road projections')
// The native boundary carries only scalar values, including the label centre
// as a fraction along the original segment. Negative values mean no fit.
const {
  instance: { exports: geometry },
} = await WebAssembly.instantiate(readFileSync('map-kit/tiles.wasm'))
const labels = []
for (let i = 0; i < 1024; i++) {
  const position = () => rand() * 800 - 100
  const a = [position(), position(), position(), position(), 600, 600, 20 + rand() * 100, 20]
  const label = lineLabel(...a)
  const fraction = geometry.map_label_fraction(...a)
  if (!label) assert.equal(fraction, -1)
  else {
    assert.ok(Math.abs(a[0] + (a[2] - a[0]) * fraction - label.x) < 1e-8)
    assert.ok(Math.abs(a[1] + (a[3] - a[1]) * fraction - label.y) < 1e-8)
  }
  labels.push([...a, fraction])
  const box = () => [rand() * 150, rand() * 150, rand() * 100 + 5, rand() * 30 + 5, Math.PI * rand()]
  const left = box(),
    right = box()
  const hit = Number(overlaps(labelBox(...left), labelBox(...right)))
  assert.equal(geometry.map_labels_overlap(...left, ...right), hit)
  labels.push([...left, ...right, hit])
}
assert.equal(geometry.map_label_fraction(0, 0, 20, 30, 40, 50, NaN, 10), -1)
assert.equal(geometry.map_labels_overlap(1, 1, 5, 6, 0, 0, 0, 0, 0, 0), -1)
console.log('JS and Rust/Wasm agree on', labels.length, 'label placements and overlaps')
if (process.argv.includes('--mobile')) {
  const out = 'map-kit/rust/target'
  for (const [cmd, args] of [
    ['java', ['-Djava.library.path=' + out + '/release', '-jar', out + '/map-check.jar']],
    [out + '/swift-check', []],
  ]) {
    const input =
      vectors
        .concat(road, labels)
        .map((v) => v.join(' '))
        .join('\n') + '\n'
    const result = execFileSync(cmd, args, { input, encoding: 'utf8' })
    assert.equal(+result.trim(), vectors.length + road.length + labels.length)
    console.log(cmd, result.trim(), 'Rust native tile, road and label checks via mobile binding')
  }
}
