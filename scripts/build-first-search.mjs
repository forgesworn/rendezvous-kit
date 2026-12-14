// Each file is identical for all users. The grid is only a build-time filter.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { gzipSync, gunzipSync } from 'node:zlib'
import { centreRadius } from '../docs/places.js'
import { distanceFromCoords } from '../docs/lib/geohash/geodesy.js'
import { foldName } from '../map-kit/names.js'
import { buildStreets } from './build-streets.mjs'

const root = 'docs/map/'
const unpack = (file) => gunzipSync(readFileSync(root + file + '.gz'))
const cities = JSON.parse(unpack('cities.json'))
const venues = JSON.parse(unpack('venues.json'))
const major = new Set([
  'attraction',
  'museum',
  'gallery',
  'marketplace',
  'stadium',
  'music_venue',
  'theatre',
  'station',
  'train_station',
  'railway_station',
  'bus_station',
  'square',
  'pedestrian_area',
  'monument',
  'castle',
  'statue',
  'theme_park',
  'zoo',
  'aquarium',
])
// Keep every exact namesake so distance and entrance selection stay meaningful.
const labels = new Set()
for (const row of venues) {
  if (!major.has(row[1])) continue
  labels.add(foldName(row[0]))
  for (const alias of row[6] ?? []) labels.add(foldName(alias))
}
const landmarks = venues.filter((row) => labels.has(foldName(row[0])))
const grid = new Map()
function bin(y, x) {
  return y * 100000 + x
}
for (const [, code, lat, lon] of cities) {
  if (code !== 'GB' && code !== 'IE') continue
  const radius = centreRadius(cities, { lat, lon })
  // Conservative degree bounds for the data's 49.5–61.1 degree latitude range.
  const a = radius / 110000,
    b = radius / 52000
  for (let y = Math.floor((lat - a) * 100); y <= Math.floor((lat + a) * 100); y++) {
    for (let x = Math.floor((lon - b) * 50); x <= Math.floor((lon + b) * 50); x++) {
      const key = bin(y, x)
      if (!grid.has(key)) grid.set(key, [])
      grid.get(key).push({ lat, lon, radius })
    }
  }
}
async function* nearby() {
  const reader = spawn(
    'cargo',
    [
      'run',
      '--quiet',
      '--locked',
      '--release',
      '--manifest-path',
      'map-kit/rust/Cargo.toml',
      '--example',
      'street_points',
    ],
    { stdio: ['pipe', 'pipe', 'inherit'] },
  )
  const done = once(reader, 'close').catch((error) => {
    console.error(error.message)
    return [1]
  })
  // Cargo reports the cause on stderr if compilation fails before stdin drains.
  reader.stdin.on('error', (error) => {
    if (error.code !== 'EPIPE') throw error
  })
  const lines = createInterface({ input: reader.stdout, crlfDelay: Infinity })
  reader.stdin.end(unpack('streets.bin'))
  for await (const line of lines) {
    const [, , y, x] = line.split('\t')
    const lat = Number(y) / 1e5,
      lon = Number(x) / 1e5
    const cells = grid.get(bin(Math.floor(lat * 100), Math.floor(lon * 50)))
    if (cells?.some((c) => distanceFromCoords(c.lat, c.lon, lat, lon) <= c.radius + 1)) yield line
  }
  if ((await done)[0] !== 0) throw Error('Could not read street index')
}
const { streets, roadCount } = await buildStreets(nearby())
for (const [file, data, n] of [
  ['centres.bin', streets, roadCount],
  ['landmarks.json', JSON.stringify(landmarks), landmarks.length],
]) {
  const target = root + file + '.gz'
  const bytes = Buffer.from(data)
  if (process.argv.includes('--check')) {
    if (!bytes.equals(unpack(file))) throw Error(target + ' is stale')
  } else writeFileSync(target, gzipSync(bytes, { level: 9 }))
  console.log(target, n, 'rows', readFileSync(target).length, 'compressed bytes')
}
