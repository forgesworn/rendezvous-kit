import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { gunzipSync } from 'node:zlib'
const tmp = mkdtempSync(join(tmpdir(), 'venue-index-'))
try {
  const path = join(tmp, 'venues.json.gz')
  execFileSync(process.execPath, ['scripts/build-venues.mjs', 'docs/map/harrogate.pmtiles', path])
  const rows = JSON.parse(gunzipSync(readFileSync(path)))
  assert.ok(rows.length >= 100)
  assert.equal(new Set(rows.map((r) => r.join('|'))).size, rows.length)
  assert.ok(rows.some(([name, type]) => name.includes('Nutrition Joe') && type === 'restaurant'))
  for (const [i, [name, type, lat, lon]] of rows.entries()) {
    assert.ok(name.length && name.length <= 100 && type.length)
    assert.ok(lat > 5390000 && lat < 5410000 && lon > -170000 && lon < -140000)
    if (i) assert.ok(lat >= rows[i - 1][2])
  }
  const sources = join(tmp, 'sources.json.gz')
  execFileSync(process.execPath, [
    'scripts/build-venues.mjs',
    'docs/map/harrogate.pmtiles',
    sources,
    '--sources',
  ])
  const tagged = JSON.parse(gunzipSync(readFileSync(sources)))
  assert.deepEqual(
    tagged.map((row) => row.slice(0, 4)),
    rows,
  )
  assert.ok(
    tagged.some((row) => /^w[1-9]\d*$/.test(row[4])),
    'Expected OpenStreetMap way identifiers',
  )
  assert.ok(tagged.every((row) => row[4] === null || /^[nwr][1-9]\d*$/.test(row[4])))
  assert.ok(rows.every((row) => row.length === 4))
  console.log('Sorted local venue index from the town archive passed')
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
