// Pure helpers for the own-service bundle. No dependencies, no network, no
// file access except the small readers at the end, which take a directory.
import { randomBytes } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

export const KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/
export const INFO_LIMIT = 16 * 1024
export const DEFAULT_PATH = '/rendezvous/'

/** A fresh service key: 32 random bytes as 43 characters of base64url. */
export function generateKey(bytes = randomBytes) {
  const key = Buffer.from(bytes(32)).toString('base64url')
  if (!KEY_PATTERN.test(key)) throw Error('Key generation failed')
  return key
}

export function isKey(value) {
  return typeof value === 'string' && KEY_PATTERN.test(value)
}

/** Accept a bare host name only (no scheme, port, path or address literal). */
export function checkDomain(value) {
  const host = String(value ?? '').trim().toLowerCase()
  if (/^https?:\/\//.test(host)) throw Error('Enter the domain name only, such as nav.example.org. The service is always https.')
  const label = '[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?'
  if (!new RegExp(`^${label}(\\.${label})+$`).test(host) || host.length > 253) throw Error('Enter a domain name, such as nav.example.org.')
  if (/^[0-9.]+$/.test(host)) throw Error('An address of numbers is not accepted. Use a domain name that points at this machine.')
  return host
}

/** The path the apps request under, such as /rendezvous/. */
export function checkServicePath(value = DEFAULT_PATH) {
  const text = String(value)
  if (!/^\/([A-Za-z0-9._~-]+\/)*$/.test(text) || text.split('/').some((p) => p === '.' || p === '..')) {
    throw Error('The service path must start and end with a slash and use plain letters, numbers, dots, dashes or underscores.')
  }
  return text
}

/**
 * The pairing link: https, the key in the fragment (never sent to any server),
 * and the service path only, so a link cannot send its key to another host.
 * Refuses http, credentials, a port-less domain that is not a name, and bad keys.
 */
export function pairingLink({ domain, key, path = DEFAULT_PATH, port }) {
  const text = String(domain ?? '')
  if (/^http:/i.test(text)) throw Error('A pairing link must be https.')
  const host = text.replace(/^https:\/\//i, '').replace(/\/$/, '')
  if (/[/?#@\s]/.test(host)) throw Error('The address must be a domain name only.')
  const name = checkDomain(host.replace(/:\d+$/, ''))
  if (!isKey(key)) throw Error('The key is not complete.')
  const servicePath = checkServicePath(path)
  const origin = 'https://' + name + (port && Number(port) !== 443 ? ':' + Number(port) : '')
  return `${origin}/#pair=${key}&service=${encodeURIComponent(servicePath)}`
}

const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g
function plain(text, max) {
  return String(text ?? '').replace(CONTROL, ' ').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max)
}

export const CREDITS = {
  base: [
    'Map data © OpenStreetMap contributors, ODbL 1.0: https://www.openstreetmap.org/copyright',
    'The routing graph is derived from OpenStreetMap. The method is server/own/build-graph.sh at https://github.com/forgesworn/rendezvous-kit, offered to anyone served.',
  ],
  postcodes: [
    'Postcodes from GeoNames, CC BY 4.0: https://creativecommons.org/licenses/by/4.0/ . Modified: split into area packs. Source https://download.geonames.org/export/zip/',
    'Contains Royal Mail data Royal Mail copyright and database right 2022.',
  ],
  tiles: ['Street and venue tiles from the Protomaps basemap, © OpenStreetMap contributors, ODbL 1.0: https://protomaps.com/'],
  timetable: [
    'Contains Transport for Greater Manchester data and OS data © Crown copyright and database right 2025, under the Open Government Licence v3.0. © OpenStreetMap contributors.',
    'The timetable and walking network are databases under ODbL 1.0: https://opendatacommons.org/licenses/odbl/1-0/',
  ],
  trafficWales: ['Traffic Wales © Crown copyright. The licence of this feed is unconfirmed and access to it may be revoked: https://traffic.wales/'],
  trafficScotland: [
    'Contains public sector information licensed under the Open Government Licence v3.0. Source: Scottish Road Works Register, https://roadworks.scot/',
  ],
}

/** A timetable pack is good for 72 hours; after that the planner treats it as expired. */
export const TIMETABLE_LIFE = 72 * 3600_000

/**
 * The files of the planner that the service serves without the key, as paths
 * under /planner/: every file under docs/ except the maintainers' own tools.
 * The Caddyfile carries this list and a test keeps it in step.
 */
export function plannerFiles(docsDir) {
  const out = []
  const skip = new Set(['regenerate-scenarios.js', 'live.html'])
  const walk = (dir, prefix) => {
    for (const entry of readdirSync(join(dir), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (entry.name.startsWith('.') || entry.name.endsWith('.md') || (!prefix && skip.has(entry.name))) continue
      if (entry.isDirectory()) walk(join(dir, entry.name), prefix + entry.name + '/')
      else out.push(prefix + entry.name)
    }
  }
  walk(docsDir, '')
  return out
}

/** The planner's page as this service serves it: it names its service, so it is allowed to use it. */
export function plannerHtml(html, path = DEFAULT_PATH) {
  const tag = `<meta name="rendezvous-service" content="${checkServicePath(path)}" />`
  if (!/<meta charset="utf-8" \/>/.test(html)) throw Error('The planner page has no charset line to follow')
  return html.replace(/<meta charset="utf-8" \/>/, (m) => m + '\n    ' + tag)
}

function iso(value) {
  if (value === undefined || value === null || value === '' || value === false) return undefined
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return undefined
  return d.toISOString()
}
function day(value) {
  const stamp = iso(value)
  return stamp ? stamp.slice(0, 10) : undefined
}

/** The tile archive's fixed shape, as `evenway.mjs tiles` cuts it. */
export const TILES = { maxzoom: 15, schema: 'protomaps-v4', bounds: [-10.8, 49.5, 2.1, 61.1], batch: 128 }
// Typical bytes per square for a Protomaps cut of the islands; an operator may measure their own archive and put it in stamps/tiles.json.
const MEAN_TILE_BYTES = { 10: 41000, 12: 30000, 14: 22000, 15: 14000 }
const tileMean = (measured) => {
  const out = {}
  for (const z of Object.keys(MEAN_TILE_BYTES)) out[z] = Number.isSafeInteger(measured?.[z]) && measured[z] > 0 && measured[z] <= 2 << 20 ? measured[z] : MEAN_TILE_BYTES[z]
  return out
}

/**
 * Build info.json from what is configured and what the builders and
 * refreshers have stamped. A feature with no data yet is left out, so the
 * apps hide it. Plain text only; refuses to exceed 16 KB.
 *
 * stamps: { graph, postcodes, fullLists, tiles, walks, searchPacks } as dates, { timetable } as a time, { trafficWales, trafficScotland } as
 * the time of the last good snapshot.
 */
export function buildInfo({ name, version, features = {}, stamps = {} }) {
  const out = { api: 1, name: plain(name, 40) || 'My service', software: { name: 'Evenway own service', version: plain(version, 40) || '0' } }
  const credits = [...CREDITS.base]
  const features_ = {}
  const graph = day(stamps.graph)
  if (graph) {
    out.graph = { date: graph }
    features_.routes = true
  }
  const postcodes = features.postcodes && day(stamps.postcodes)
  if (postcodes) {
    features_.postcodes = { date: postcodes }
    credits.push(...CREDITS.postcodes)
  }
  const lists = features.fullLists && day(stamps.fullLists)
  if (lists) features_.fullLists = { date: lists }
  // The planner: its shell is always served. What it needs beyond routes is offered only when it is here.
  if (features_.routes) features_.planner = true
  const tiles = features.tiles && day(stamps.tiles)
  if (tiles) {
    // What an app needs to draw and to fetch a corridor: the schema its style is written for, the area and zoom
    // covered, how many squares one request may name, and the mean bytes of a square at each zoom it fetches.
    features_.tiles = { date: tiles, maxzoom: TILES.maxzoom, schema: TILES.schema, bounds: TILES.bounds, batch: TILES.batch, mean: tileMean(stamps.tilesMean) }
    credits.push(...CREDITS.tiles)
  }
  const when = features.timetable && iso(stamps.timetable)
  const fresh = when && Date.now() - new Date(when).getTime() <= TIMETABLE_LIFE
  if (fresh) {
    features_.timetable = { updated: when }
    credits.push(...CREDITS.timetable)
  }
  const walks = fresh && day(stamps.walks)
  if (walks) features_.walks = { date: walks }
  const packs = day(stamps.searchPacks)
  if (packs) features_.searchPacks = { date: packs }
  const wales = features.trafficWales && iso(stamps.trafficWales)
  if (wales) {
    features_.trafficWales = { updated: wales }
    credits.push(...CREDITS.trafficWales)
  }
  const scotland = features.trafficScotland && iso(stamps.trafficScotland)
  if (scotland) {
    features_.trafficScotland = { updated: scotland }
    credits.push(...CREDITS.trafficScotland)
  }
  out.features = features_
  // The apps read at most 12 lines of 200 characters, so a longer set is a bug here, never a silent cut.
  const unique = [...new Set(credits)].map((line) => plain(line, 1000))
  if (unique.length > 12 || unique.some((line) => line.length > 200)) throw Error('The credits do not fit the 12 lines of 200 characters the apps read')
  out.credits = unique
  const text = JSON.stringify(out)
  if (Buffer.byteLength(text) > INFO_LIMIT) throw Error('info.json would exceed 16 KB')
  return out
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return undefined
  }
}

/** Read the stamps the builders and refreshers leave under a data directory. */
export function readStamps(dataDir) {
  const stamp = (name) => readJson(join(dataDir, 'stamps', name + '.json'))?.date
  const snapshot = (file) => {
    const path = join(dataDir, 'site', 'traffic', file)
    if (!existsSync(path) || statSync(path).size > 8 << 20) return undefined
    const asOf = readJson(path)?.asOf
    return Number.isFinite(asOf) ? asOf : undefined
  }
  return {
    graph: stamp('graph'),
    postcodes: stamp('postcodes'),
    fullLists: stamp('fullLists'),
    tiles: stamp('tiles'),
    tilesMean: readJson(join(dataDir, 'stamps', 'tiles.json'))?.mean,
    timetable: stamp('timetable'),
    walks: stamp('walks'),
    searchPacks: stamp('searchPacks'),
    trafficWales: snapshot('wales-v1.json'),
    trafficScotland: snapshot('scotland-v1.json'),
  }
}

/** info.json for a data directory: config.json plus the live stamps. */
export function infoForDir(dataDir, version) {
  const config = readJson(join(dataDir, 'config.json')) ?? {}
  return buildInfo({ name: config.name, version, features: config.features, stamps: readStamps(dataDir) })
}

/** Dependency-free ASCII QR using half blocks, or undefined if no encoder is present. */
export async function asciiQr(text, encoderUrl) {
  let encode
  try {
    ;({ encode } = await import(encoderUrl))
  } catch {
    return undefined
  }
  let qr
  try {
    qr = encode(text, { ecc: 'L' })
  } catch {
    return undefined
  }
  const dark = (x, y) => x >= 0 && y >= 0 && x < qr.size && y < qr.size && qr.modules[y * qr.size + x] === 1
  const lines = []
  for (let y = -2; y < qr.size + 2; y += 2) {
    let line = ''
    for (let x = -2; x < qr.size + 2; x++) {
      // Dark terminal text on a light background is drawn inverted: light modules are filled.
      const top = !dark(x, y)
      const bottom = !dark(x, y + 1)
      line += top && bottom ? '█' : top ? '▀' : bottom ? '▄' : ' '
    }
    lines.push(line)
  }
  return lines.join('\n')
}

/** Parse a simple KEY=VALUE env file, keeping only safe names and values. */
export function parseEnv(text) {
  const out = {}
  for (const line of String(text).split('\n')) {
    const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim())
    if (m) out[m[1]] = m[2]
  }
  return out
}

export function formatEnv(values) {
  return Object.entries(values).map(([k, v]) => `${k}=${v}`).join('\n') + '\n'
}
