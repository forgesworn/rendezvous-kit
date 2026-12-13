// Compare regional extracts and the country-wide reader, including a border town.
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { buildStreets } from './build-streets.mjs'
import { buildAreas } from './build-search-areas.mjs'
import { regionFor, unpackRegion } from '../docs/regions.js'
import { openDirectory } from '../docs/directory.js'

const here = { lat: 51.99999, lon: 0.99999 }
const across = { lat: 52.00001, lon: 1.00001 }
assert.notEqual(regionFor(here), regionFor(across))
assert.equal(regionFor({ lat: 0, lon: 0 }), null)
const cities = [
  ['One', 'GB', here.lat, here.lon],
  ['Two', 'GB', across.lat, across.lon],
]
const venues = [
  ['Harbour Hall', 'museum', 5199999, 99999],
  ['Harbour Hall', 'theatre', 5201000, 102000],
  ['Harbour Hall', 'theatre', 5530000, 90000],
]
const { streets, numbers } = await buildStreets([
  'Faraway Street\t\t5500000\t-440000',
  'Harbour Street\t\t5199800\t98000',
  'Harbour Street\t\t5209500\t112000',
  'Harbour Street\t\t5520000\t80000',
  'Harbour Street\t42A\t5199990\t99910',
  'Harbour Street\t42A\t5200000\t100000',
  'Harbour Street\t42A\t5710000\t10000',
  'Harbour Street\t999999Z\t5200000\t100000',
])
const dir = mkdtempSync(join(tmpdir(), 'rv-region-'))
try {
  for (const [file, data] of Object.entries({
    'cities.json': JSON.stringify(cities),
    'venues.json': JSON.stringify(venues),
    'streets.bin': streets,
    'numbers.bin': numbers,
  }))
    writeFileSync(join(dir, file + '.gz'), gzipSync(data))
  const regions = await buildAreas(dir, join(dir, 'numbers.bin.gz'), dir)
  assert.equal(Object.keys(regions).length, 2)
  const files = { venues: Buffer.from(JSON.stringify(venues)), streets, numbers }
  for (const centre of [here, across]) {
    const id = regionFor(centre)
    const bytes = readFileSync(join(dir, id + '.bin.gz'))
    const data = await unpackRegion(id, bytes, regions[id])
    const query = { centre, metres: 25000 }
    for (const [kind, file] of Object.entries(files)) {
      const subset = await openDirectory(data[kind], kind)
      const full = await openDirectory(file, kind)
      for (const args of kind === 'venues'
        ? [{ types: ['museum', 'theatre'] }, { query: 'Harbour' }]
        : [
            { query: 'Harbour Street', number: '42A' },
            { query: 'Harbour Street', number: '999999Z' },
          ]) {
        const expected = full({ ...query, ...args })
        assert.ok(expected.length)
        assert.deepEqual(subset({ ...query, ...args }), expected)
      }
      assert.equal(
        subset({ query: kind === 'venues' ? 'Harbour' : 'Harbour Street', number: '42A' }).length,
        2,
      )
    }
    await assert.rejects(unpackRegion(id, bytes.subarray(0, -2), regions[id]))
    bytes[14] ^= 1
    await assert.rejects(unpackRegion(id, bytes, regions[id]))
  }
  console.log('Region boundary, street, house, venue, radius and file integrity checks passed')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
