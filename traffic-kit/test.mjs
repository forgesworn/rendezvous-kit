// Runs the shared vectors and the binding's own checks against traffic.wasm,
// or against TRAFFIC_WASM when set.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createTraffic } from './index.js'

const wasm = readFileSync(process.env.TRAFFIC_WASM ?? new URL('./traffic.wasm', import.meta.url))
assert.ok(!/\/Users\/|\/home\/|[A-Z]:\\Users\\/.test(wasm.toString('latin1')), 'traffic.wasm names a local path')
const traffic = await createTraffic(wasm)
const vectors = JSON.parse(readFileSync(new URL('./vectors.json', import.meta.url)))
const expand = (v) =>
  Array.isArray(v) ? v.map(expand)
  : v && typeof v === 'object' ? ('$repeat' in v ? Array(v.$repeat).fill(v.item) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, expand(x)])))
  : v

for (const c of vectors.cases) {
  const route = vectors.routes[c.route]
  const run = () => traffic.match(c.source, expand(c.snapshot), route, c.now)
  if (c.expect.error) {
    assert.throws(run, { message: c.expect.error }, c.name)
    continue
  }
  const got = run()
  assert.equal(got.source, c.source, c.name)
  assert.equal(got.reports, c.expect.reports, c.name)
  assert.equal(got.expires, c.expect.expires, c.name)
  assert.equal(got.nextChange ?? null, c.expect.nextChange, c.name)
  assert.deepEqual(got.alerts.map((a) => a.title), c.expect.alerts, c.name)
  if (Array.isArray(c.expect.coverage)) assert.ok(got.coverage >= c.expect.coverage[0] && got.coverage <= c.expect.coverage[1], c.name + ': ' + got.coverage)
  else assert.equal(got.coverage, c.expect.coverage, c.name)
}

// The binding refuses what the vectors cannot express.
const first = vectors.cases[0]
const snapshot = expand(first.snapshot)
const cardiff = vectors.routes.cardiff
assert.throws(() => traffic.match('england', snapshot, cardiff, first.now), /Unknown traffic source/)
for (const now of [NaN, Infinity, undefined]) assert.throws(() => traffic.match('wales', snapshot, cardiff, now), RangeError)
for (const route of [[], [[51.48, -3.18]], [[51.48]], [['51.48', -3.18], [51.49, -3.18]], [[91, 0], [0, 0]], {}])
  assert.throws(() => traffic.match('wales', snapshot, route, first.now), String(JSON.stringify(route)))
assert.throws(() => traffic.match('wales', '{"version":1', cardiff, first.now))
assert.throws(() => traffic.match('wales', new Uint8Array([0xff, 0xfe]), cardiff, first.now))
// Text, bytes and objects are read alike, and repeated calls release memory.
const text = JSON.stringify(snapshot)
assert.deepEqual(traffic.match('wales', text, cardiff, first.now), traffic.match('wales', new TextEncoder().encode(text), cardiff, first.now))
for (let i = 0; i < 2000; i++) traffic.match('wales', text, cardiff, first.now)

console.log(vectors.cases.length + ' shared vectors and the binding checks passed')
