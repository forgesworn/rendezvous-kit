#!/usr/bin/env node
// Setup and day-to-day commands for your own Evenway service. No dependencies.
//   node evenway.mjs setup [--domain d] [--name n] [--features a,b] [--graph build|import|later] [--yes]
//   node evenway.mjs pair          print the pairing link again (and a QR if possible)
//   node evenway.mjs rotate-key    new key; every paired device must pair again
//   node evenway.mjs info          print the info.json the service will serve
//   node evenway.mjs lists         copy the full place lists from this checkout
//   node evenway.mjs sync-versions  copy versions.env into .env after updating the bundle
//   node evenway.mjs web           copy the built web app (navigation/dist) into the bundle
//   node evenway.mjs planner       copy the route planner (docs/) into the bundle, for /planner/
//   node evenway.mjs tiles FILE    use a Protomaps archive of the islands for the map tiles
//   node evenway.mjs packs DIR     copy search packs and the walking network built elsewhere
//   node evenway.mjs postcodes     download and split the GeoNames postcodes (uses Docker)
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statfsSync, writeFileSync } from 'node:fs'
import { totalmem } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  asciiQr, checkDomain, checkServicePath, DEFAULT_PATH, formatEnv, generateKey, infoForDir, isKey, pairingLink, parseEnv,
  plannerFiles, plannerHtml,
} from './lib.mjs'

const here = dirname(fileURLToPath(import.meta.url))
export const FEATURES = {
  postcodes: 'Postcode lookup',
  fullLists: 'Full place lists (venues and streets)',
  trafficWales: 'Welsh traffic reports (polls Traffic Wales every 5 minutes)',
  trafficScotland: 'Scottish road works (twice a day)',
  tiles: 'Map tiles for the planner (you supply a Protomaps archive; see the guide)',
  timetable: 'Greater Manchester timetable for the planner (fetched daily from Transport for Greater Manchester)',
}

const today = () => new Date().toISOString().slice(0, 10)

function write(path, text, mode) {
  writeFileSync(path, text, { mode })
  if (mode) chmodSync(path, mode)
}

export function loadEnv(dir) {
  const path = join(dir, '.env')
  if (!existsSync(path)) throw Error('Not set up yet. Run: node evenway.mjs setup')
  return parseEnv(readFileSync(path, 'utf8'))
}

function readConfig(dir) {
  return JSON.parse(readFileSync(join(dir, 'data', 'config.json'), 'utf8'))
}

/** Write config, key, env file and the data folders. Returns what was written. */
export function writeSetup(dir, { domain, name, features, graph, servicePath = DEFAULT_PATH, uid, gid }, { key = generateKey() } = {}) {
  const host = checkDomain(domain)
  const path = checkServicePath(servicePath)
  if (path !== DEFAULT_PATH) throw Error('This version serves the apps at ' + DEFAULT_PATH + ' only.')
  const chosen = Object.fromEntries(Object.keys(FEATURES).map((k) => [k, Boolean(features?.[k])]))
  const data = join(dir, 'data')
  for (const sub of ['web', 'planner', 'tiles', 'site/postal', 'site/map', 'site/traffic', 'site/timetable', 'site/search', 'stamps', 'graph', 'tls', 'caddy']) mkdirSync(join(data, sub), { recursive: true })
  const config = { name: String(name || '').slice(0, 40), domain: host, path, graph: graph || 'later', features: chosen }
  write(join(data, 'config.json'), JSON.stringify(config, null, 2) + '\n')
  const versions = parseEnv(readFileSync(join(here, 'versions.env'), 'utf8'))
  const env = {
    ...versions,
    EVENWAY_DOMAIN: host,
    EVENWAY_KEY: key,
    FEED_WALES: chosen.trafficWales ? '1' : '0',
    FEED_SCOTLAND: chosen.trafficScotland ? '1' : '0',
    FEED_TIMETABLE: chosen.timetable ? '1' : '0',
    COMPOSE_PROFILES: chosen.tiles ? 'tiles' : '',
    EVENWAY_UID: String(uid ?? process.getuid?.() ?? 1000),
    EVENWAY_GID: String(gid ?? process.getgid?.() ?? 1000),
  }
  write(join(dir, '.env'), formatEnv(env), 0o600)
  return { config, key }
}

export function resources(dir, memory = totalmem(), free) {
  let bytes = free
  if (bytes === undefined) {
    try {
      const s = statfsSync(dir)
      bytes = s.bavail * s.bsize
    } catch {
      bytes = 0
    }
  }
  const gib = (n) => Math.floor(n / 2 ** 30)
  const canBuild = gib(memory) >= 14 && gib(bytes) >= 40
  return { memoryGiB: gib(memory), freeGiB: gib(bytes), recommend: canBuild ? 'build' : 'import' }
}

export function copyLists(dir, from) {
  const source = resolve(from || join(here, '..', '..', 'docs', 'map'))
  for (const file of ['venues.json.gz', 'streets.bin.gz']) {
    if (!existsSync(join(source, file))) throw Error('Missing ' + join(source, file))
    copyFileSync(join(source, file), join(dir, 'data', 'site', 'map', file))
  }
  let date = today()
  try {
    const out = execFileSync('git', ['log', '-1', '--format=%cs', '--', 'docs/map/venues.json.gz'], { cwd: source, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    if (/^\d{4}-\d\d-\d\d$/.test(out)) date = out
  } catch {}
  write(join(dir, 'data', 'stamps', 'fullLists.json'), JSON.stringify({ date }))
  return date
}

/** Copy the built web app into data/web, building it first if this checkout has no dist. */
export function copyWeb(dir, from, build = true) {
  const source = resolve(from || join(here, '..', '..', 'navigation', 'dist'))
  if (!existsSync(join(source, 'index.html')) && build && !from) {
    execFileSync(process.execPath, [join(here, '..', '..', 'navigation', 'scripts', 'build.mjs')], { stdio: 'inherit' })
  }
  if (!existsSync(join(source, 'index.html'))) throw Error('No built web app at ' + source + '. Build it with: node navigation/scripts/build.mjs')
  // Only the fixed shell files are ever served; copy the whole build so the offline list stays whole.
  cpSync(source, join(dir, 'data', 'web'), { recursive: true })
  return source
}

/** Copy the planner (docs/) into data/planner, naming the service in its page. Only the listed files are served. */
export function copyPlanner(dir, from) {
  const source = resolve(from || join(here, '..', '..', 'docs'))
  if (!existsSync(join(source, 'index.html'))) throw Error('No planner at ' + source)
  const target = join(dir, 'data', 'planner')
  mkdirSync(target, { recursive: true })
  for (const file of plannerFiles(source)) {
    mkdirSync(dirname(join(target, file)), { recursive: true })
    if (file === 'index.html') write(join(target, file), plannerHtml(readFileSync(join(source, file), 'utf8'), DEFAULT_PATH))
    else copyFileSync(join(source, file), join(target, file))
  }
  return source
}

/** Use a Protomaps archive for the tiles: copy it in, and write the tile description the planner reads. */
export function useTiles(dir, file) {
  const from = resolve(file || '')
  if (!file || !existsSync(from) || !/\.pmtiles$/.test(from)) throw Error('Give the path of a .pmtiles archive of the islands.')
  const env = loadEnv(dir)
  copyFileSync(from, join(dir, 'data', 'tiles', 'islands.pmtiles'))
  const tilejson = {
    tilejson: '3.0.0',
    name: 'Streets',
    attribution: '© OpenStreetMap contributors · Protomaps',
    bounds: [-10.8, 49.5, 2.1, 61.1],
    minzoom: 0,
    maxzoom: 15,
    tiles: ['https://' + env.EVENWAY_DOMAIN + DEFAULT_PATH + 'tiles/islands/{z}/{x}/{y}.mvt'],
  }
  write(join(dir, 'data', 'site', 'map.json'), JSON.stringify(tilejson, null, 2) + '\n')
  write(join(dir, 'data', 'stamps', 'tiles.json'), JSON.stringify({ date: today() }))
}

/** Copy search packs and the walking network that were built elsewhere, and date them. */
export function usePacks(dir, from) {
  const source = resolve(from || '')
  const site = join(dir, 'data', 'site')
  let copied = 0
  const take = (relative) => {
    const file = join(source, relative)
    if (!existsSync(file)) return false
    mkdirSync(dirname(join(site, relative)), { recursive: true })
    copyFileSync(file, join(site, relative))
    copied++
    return true
  }
  const searchDir = join(source, 'search')
  if (existsSync(searchDir)) {
    for (const entry of readdirSync(searchDir, { recursive: true })) if (/^[0-9]{8}\/(numbers|areas\/[0-9]{2})\.bin\.gz$/.test(String(entry))) take('search/' + entry)
    write(join(dir, 'data', 'stamps', 'searchPacks.json'), JSON.stringify({ date: today() }))
  }
  if (take('timetable/greater-manchester-walks-v1.bin.gz')) write(join(dir, 'data', 'stamps', 'walks.json'), JSON.stringify({ date: today() }))
  if (!copied) throw Error('No search packs or walking network found in ' + source)
  return copied
}

async function printPairing(dir) {
  const env = loadEnv(dir)
  if (!isKey(env.EVENWAY_KEY)) throw Error('The key in .env is not complete.')
  const link = pairingLink({ domain: env.EVENWAY_DOMAIN, key: env.EVENWAY_KEY, path: readConfig(dir).path })
  const qr = await asciiQr(link, pathToFileURL(join(here, '..', '..', 'docs', 'lib', 'qr', 'encode.js')).href)
  console.log('\nPairing link (treat it like a password; send it only by a private message):\n')
  console.log('  ' + link + '\n')
  if (qr) console.log(qr + '\n')
  console.log('Open it on the phone, check the address shown is yours, then choose Connect.')
  const planner = new URL(link)
  planner.pathname = '/planner/'
  console.log('\nThe route planner is at the same address under /planner/. Open it with this link, or paste the one above into its Your service setting:\n')
  console.log('  ' + planner.href + '\n')
}

function parseArgs(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--yes') out.yes = true
    else if (a.startsWith('--')) out[a.slice(2)] = argv[++i]
    else out._.push(a)
  }
  return out
}

async function setup(dir, args) {
  if (existsSync(join(dir, '.env'))) throw Error('Already set up. Use "rotate-key" to change the key, or move .env and data/config.json aside to start again.')
  const rl = args.yes ? undefined : createInterface({ input: process.stdin, output: process.stdout })
  const ask = async (q, fallback) => (args.yes ? fallback : (await rl.question(q + (fallback ? ` [${fallback}]` : '') + ' ')).trim() || fallback)
  try {
    const domain = checkDomain(args.domain || (await ask('Domain name that points at this machine (such as nav.example.org):')))
    const name = args.name ?? (await ask('A name for this service (shown in the app, up to 40 characters):', 'My service'))
    const chosen = {}
    const list = args.features === undefined ? undefined : args.features.split(',').map((s) => s.trim())
    for (const [key, label] of Object.entries(FEATURES)) {
      const on = list ? list.includes(key) : /^y/i.test(await ask(`Include ${label}? (y/n)`, ['trafficWales', 'trafficScotland', 'tiles', 'timetable'].includes(key) ? 'n' : 'y'))
      chosen[key] = on
    }
    const unknown = (list || []).filter((k) => k && !(k in FEATURES))
    if (unknown.length) throw Error('Unknown feature: ' + unknown.join(', '))
    const res = resources(dir)
    console.log(`\nThis machine has about ${res.memoryGiB} GiB of memory and ${res.freeGiB} GiB free disk. Building the map needs about 16 GiB of memory and 40 GiB of disk.`)
    const graph = args.graph || (await ask(`Build the map here, or import one built elsewhere? (build/import/later)`, res.recommend))
    if (!['build', 'import', 'later'].includes(graph)) throw Error('Choose build, import or later.')
    writeSetup(dir, { domain, name, features: chosen, graph })
    copyWeb(dir)
    console.log('Copied the web app, served without the key so the pairing link can open.')
    copyPlanner(dir)
    console.log('Copied the route planner, served without the key at /planner/.')
    if (chosen.fullLists) console.log('Copied the full place lists, dated ' + copyLists(dir))
    console.log('\nWritten: .env (holds your key; keep it private) and data/config.json.')
    await printPairing(dir)
    console.log('\nNext:')
    if (graph === 'build') console.log('  1. sh build-graph.sh build        (downloads the UK map from Geofabrik, then builds and checks it)')
    if (graph === 'import') console.log('  1. sh build-graph.sh import DIR   (DIR is a graph built on another machine with: sh build-graph.sh build)')
    if (graph === 'later') console.log('  1. Build or import the graph with build-graph.sh when ready.')
    if (chosen.postcodes) console.log('  2. node evenway.mjs postcodes     (downloads the GeoNames postcodes)')
    if (chosen.tiles) console.log('  2b. node evenway.mjs tiles FILE   (FILE is a Protomaps .pmtiles archive of the islands; see the guide)')
    console.log('  3. docker compose up -d')
    console.log('Ports 80 and 443 must reach this machine, and the domain must point at it.')
  } finally {
    rl?.close()
  }
}

async function rotate(dir) {
  const env = loadEnv(dir)
  const key = generateKey()
  write(join(dir, '.env'), formatEnv({ ...env, EVENWAY_KEY: key }), 0o600)
  console.log('The key has changed. Every paired device now needs the new link.')
  try {
    execFileSync('docker', ['compose', 'up', '-d', '--force-recreate', 'caddy'], { cwd: dir, stdio: 'inherit' })
  } catch {
    console.log('Restart the web front end to apply it: docker compose up -d --force-recreate caddy')
  }
  await printPairing(dir)
}

export async function main(argv, dir = here) {
  const args = parseArgs(argv)
  const [cmd] = args._
  if (cmd === 'setup') return setup(dir, args)
  if (cmd === 'pair') return printPairing(dir)
  if (cmd === 'rotate-key') return rotate(dir)
  if (cmd === 'info') return console.log(JSON.stringify(infoForDir(join(dir, 'data'), loadEnv(dir).SERVICE_VERSION), null, 2))
  if (cmd === 'sync-versions') {
    const env = loadEnv(dir)
    write(join(dir, '.env'), formatEnv({ ...env, ...parseEnv(readFileSync(join(here, 'versions.env'), 'utf8')) }), 0o600)
    return console.log('Versions updated. Rebuild the graph if VALHALLA_TAG changed (sh build-graph.sh build), then: docker compose up -d')
  }
  if (cmd === 'web') return console.log('Copied the web app from ' + copyWeb(dir, args.from))
  if (cmd === 'planner') return console.log('Copied the planner from ' + copyPlanner(dir, args.from))
  if (cmd === 'tiles') return (useTiles(dir, args._[1]), console.log('Tiles ready. Run: docker compose up -d'))
  if (cmd === 'packs') return console.log('Copied ' + usePacks(dir, args._[1]) + ' file(s).')
  if (cmd === 'lists') return console.log('Copied the full place lists, dated ' + copyLists(dir, args.from))
  if (cmd === 'postcodes') {
    execFileSync('docker', ['compose', 'run', '--rm', '--no-deps', 'feeds', 'python3', '-B', '/app/own/fetch-postcodes.py', '/data'], { cwd: dir, stdio: 'inherit' })
    return console.log('Postcodes updated.')
  }
  console.log('Usage: node evenway.mjs setup | pair | rotate-key | info | lists | web | planner | tiles | packs | postcodes | sync-versions')
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message)
    process.exit(1)
  })
}
