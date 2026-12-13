import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { computeFairnessScore, OfflineEngine } from '../dist/index.js'
const corpus = JSON.parse(readFileSync(new URL(import.meta.resolve('geohash-kit/conformance')), 'utf8'))
assert.equal(corpus.version, 1)
for (const { times, weights, max, total, spread } of corpus.planning) {
  for (const [strategy, expected] of [
    ['min_max', max],
    ['min_total', total],
    ['min_variance', spread],
  ])
    assert.ok(Math.abs(computeFairnessScore(times, strategy, weights) - expected) < 1e-9)
}
for (const [lat, lon, y, x, walk, expected] of corpus.journey) {
  const engine = new OfflineEngine({ speedsKmh: { walk } })
  const matrix = await engine.computeRouteMatrix([{ lat, lon }], [{ lat: y, lon: x }], 'walk')
  assert.ok(Math.abs(matrix.entries[0].durationMinutes - expected) < 1e-8)
}
console.log('Shared weighted scores and offline journeys passed')
