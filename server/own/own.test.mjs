// Run: node --test server/own/own.test.mjs
// No network and no Docker pulls. The Caddy tests need a caddy binary and skip without one;
// the Compose test needs docker and only runs `docker compose config`.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createServer, request as httpRequest } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { decodePolyline6, leftShare, runChecks } from './check-graph.mjs'
import { copyPlanner, copyWeb, main, resources, usePacks, useTiles, writeSetup } from './evenway.mjs'
import { buildInfo, checkDomain, CREDITS, generateKey, infoForDir, INFO_LIMIT, isKey, pairingLink, parseEnv, plannerFiles, plannerHtml } from './lib.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const caddyfile = readFileSync(join(here, 'Caddyfile'), 'utf8')
const compose = readFileSync(join(here, 'compose.yaml'), 'utf8')
const KEY = 'fixture-key-do-not-use-00000000000000000000'
const tmp = () => mkdtempSync(join(tmpdir(), 'evenway-'))
const have = (cmd) => spawnSync(cmd, ['version'], { stdio: 'ignore' }).status === 0 || spawnSync(cmd, ['--version'], { stdio: 'ignore' }).status === 0

test('keys are 43 characters of base64url and differ every time', () => {
  const seen = new Set()
  for (let i = 0; i < 200; i++) {
    const k = generateKey()
    assert.equal(k.length, 43)
    assert.match(k, /^[A-Za-z0-9_-]{43}$/)
    seen.add(k)
  }
  assert.equal(seen.size, 200)
  assert.ok(isKey(KEY))
  assert.ok(!isKey(KEY + '='))
  assert.ok(!isKey(KEY.slice(1)))
  assert.ok(!isKey('a'.repeat(42) + '+'))
  // Exactly the base64url of the 32 bytes given.
  assert.equal(generateKey(() => Buffer.alloc(32, 255)), '_'.repeat(42) + '8')
})

test('pairing link carries the key in the fragment and an encoded path', () => {
  assert.equal(pairingLink({ domain: 'nav.example.org', key: KEY }), `https://nav.example.org/#pair=${KEY}&service=%2Frendezvous%2F`)
  assert.equal(pairingLink({ domain: 'https://nav.example.org/', key: KEY, path: '/a/b/' }), `https://nav.example.org/#pair=${KEY}&service=%2Fa%2Fb%2F`)
  const link = new URL(pairingLink({ domain: 'nav.example.org', key: KEY }))
  assert.equal(link.search, '')
  assert.ok(link.hash.includes(KEY))
  assert.ok(!link.pathname.includes(KEY))
})

test('pairing link refuses http, credentials, queries, bad hosts, bad keys and bad paths', () => {
  assert.throws(() => pairingLink({ domain: 'http://nav.example.org', key: KEY }), /https/)
  assert.throws(() => pairingLink({ domain: 'user:pw@nav.example.org', key: KEY }))
  assert.throws(() => pairingLink({ domain: 'nav.example.org?x=1', key: KEY }))
  assert.throws(() => pairingLink({ domain: 'nav.example.org/path', key: KEY }))
  assert.throws(() => pairingLink({ domain: '192.0.2.1', key: KEY }))
  assert.throws(() => pairingLink({ domain: 'nav.example.org', key: KEY.slice(1) }), /key/)
  assert.throws(() => pairingLink({ domain: 'nav.example.org', key: KEY, path: '/../' }))
  assert.throws(() => pairingLink({ domain: 'nav.example.org', key: KEY, path: 'rendezvous' }))
  assert.throws(() => pairingLink({ domain: 'nav.example.org', key: KEY, path: '/a?b/' }))
  assert.throws(() => checkDomain('localhost'))
})

test('info.json has the contract fields only for what is present', () => {
  const full = buildInfo({
    name: '  Home  ',
    version: '0.1.0',
    features: { postcodes: true, fullLists: true, trafficWales: true, trafficScotland: true },
    stamps: { graph: '2026-12-01', postcodes: '2026-12-02', fullLists: '2026-12-11', trafficWales: Date.UTC(2026, 11, 16, 9, 30), trafficScotland: '2026-12-16T02:40:00Z' },
  })
  assert.deepEqual(Object.keys(full).sort(), ['api', 'credits', 'features', 'graph', 'name', 'software'])
  assert.equal(full.api, 1)
  assert.equal(full.name, 'Home')
  assert.equal(full.software.version, '0.1.0')
  assert.deepEqual(full.graph, { date: '2026-12-01' })
  assert.equal(full.features.routes, true)
  assert.deepEqual(full.features.postcodes, { date: '2026-12-02' })
  assert.deepEqual(full.features.fullLists, { date: '2026-12-11' })
  assert.equal(full.features.trafficWales.updated, '2026-12-16T09:30:00.000Z')
  assert.equal(full.features.trafficScotland.updated, '2026-12-16T02:40:00.000Z')
  assert.ok(full.credits.length <= 12 && full.credits.every((l) => l.length <= 200))
  assert.ok(full.credits.some((l) => /OpenStreetMap/.test(l)) && full.credits.some((l) => /GeoNames/.test(l)) && full.credits.some((l) => /Traffic Wales/.test(l)) && full.credits.some((l) => /Road Works/.test(l)))
  // Chosen but not yet fetched, or not chosen: not offered.
  const bare = buildInfo({ name: 'x', version: '1', features: { postcodes: true, trafficWales: false }, stamps: { graph: '2026-12-01', trafficWales: Date.now() } })
  assert.deepEqual(Object.keys(bare.features), ['routes', 'planner'])
  assert.ok(!bare.credits.some((l) => /GeoNames|Traffic Wales/.test(l)))
  // No graph yet: routes is not claimed.
  assert.equal(buildInfo({ name: 'x', version: '1' }).features.routes, undefined)
})

test('info.json is plain text within 16 KB', () => {
  const nasty = buildInfo({ name: '<b>Home\u0000‮' + 'x'.repeat(100) + '\n', version: '1\u0007', features: {}, stamps: { graph: '2026-12-01' } })
  assert.ok(nasty.name.length <= 40)
  assert.ok(!/[\u0000-\u001f<>‮]/.test(JSON.stringify(nasty).replace(/\\u[0-9a-f]{4}/g, '')))
  assert.ok(!/[<>]/.test(nasty.name))
  assert.equal(nasty.name.includes('\u0000'), false)
  const text = JSON.stringify(buildInfo({ name: 'x'.repeat(1000), version: 'v'.repeat(1000), features: { postcodes: true, fullLists: true, trafficWales: true, trafficScotland: true }, stamps: { graph: 1e12, postcodes: 1e12, fullLists: 1e12, trafficWales: 1e12, trafficScotland: 1e12 } }))
  assert.ok(Buffer.byteLength(text) < INFO_LIMIT)
  assert.deepEqual(buildInfo({ name: '', version: '' }).name, 'My service')
  assert.equal(buildInfo({ name: 'x', version: '1', stamps: { graph: 'not a date' } }).graph, undefined)
})

test('info.json is read live from config and stamps in a data folder', () => {
  const dir = tmp()
  const site = join(dir, 'site', 'traffic')
  mkdirSync(site, { recursive: true })
  mkdirSync(join(dir, 'stamps'))
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ name: 'Flat', features: { trafficWales: true, postcodes: true } }))
  writeFileSync(join(dir, 'stamps', 'graph.json'), '{"date":"2026-12-03"}')
  writeFileSync(join(site, 'wales-v1.json'), JSON.stringify({ asOf: Date.UTC(2026, 11, 16, 8, 0) }))
  const info = infoForDir(dir, '0.1.0')
  assert.equal(info.name, 'Flat')
  assert.equal(info.graph.date, '2026-12-03')
  assert.equal(info.features.trafficWales.updated, '2026-12-16T08:00:00.000Z')
  assert.equal(info.features.postcodes, undefined)
  assert.equal(infoForDir(join(dir, 'missing'), '1').features.routes, undefined)
})

test('setup writes a private env file with a valid key, and refuses http domains', () => {
  const dir = tmp()
  mkdirSync(dir, { recursive: true })
  const { key } = writeSetup(dir, { domain: 'Nav.Example.org', name: 'Home', features: { postcodes: true, trafficWales: true }, graph: 'build', uid: 1000, gid: 1000 })
  assert.ok(isKey(key))
  assert.equal(statSync(join(dir, '.env')).mode & 0o777, 0o600)
  const env = parseEnv(readFileSync(join(dir, '.env'), 'utf8'))
  assert.equal(env.EVENWAY_DOMAIN, 'nav.example.org')
  assert.equal(env.EVENWAY_KEY, key)
  assert.equal(env.FEED_WALES, '1')
  assert.equal(env.FEED_SCOTLAND, '0')
  assert.match(env.VALHALLA_TAG, /^\d+\.\d+\.\d+$/)
  const config = JSON.parse(readFileSync(join(dir, 'data', 'config.json'), 'utf8'))
  assert.deepEqual(config.features, { postcodes: true, fullLists: false, trafficWales: true, trafficScotland: false, tiles: false, timetable: false })
  assert.ok(!readFileSync(join(dir, 'data', 'config.json'), 'utf8').includes(key))
  assert.throws(() => writeSetup(tmp(), { domain: 'http://nav.example.org', features: {} }), /https/)
  assert.throws(() => writeSetup(tmp(), { domain: 'nav.example.org', features: {}, servicePath: '/other/' }))
})

test('the web app is copied into the bundle from a build, and a missing build is an error', () => {
  const dir = tmp()
  writeSetup(dir, { domain: 'nav.example.org', features: {}, graph: 'later' })
  const dist = tmp()
  writeFileSync(join(dist, 'index.html'), 'x')
  copyWeb(dir, dist)
  assert.equal(readFileSync(join(dir, 'data', 'web', 'index.html'), 'utf8'), 'x')
  assert.throws(() => copyWeb(dir, join(dist, 'none')), /No built web app/)
})

test('pair prints the link and rotate-key changes the key', async () => {
  const dir = tmp()
  writeSetup(dir, { domain: 'nav.example.org', name: 'Home', features: {}, graph: 'later' }, { key: KEY })
  const lines = []
  const log = console.log
  console.log = (...a) => lines.push(a.join(' '))
  const path = process.env.PATH
  try {
    await main(['pair'], dir)
    assert.ok(lines.some((l) => l.includes(`https://nav.example.org/#pair=${KEY}&service=%2Frendezvous%2F`)))
    process.env.PATH = '' // no docker: rotate-key must still rewrite the key and say how to restart
    await main(['rotate-key'], dir)
  } finally {
    console.log = log
    process.env.PATH = path
  }
  const key = parseEnv(readFileSync(join(dir, '.env'), 'utf8')).EVENWAY_KEY
  assert.ok(isKey(key) && key !== KEY)
  assert.ok(lines.some((l) => l.includes('Restart') || l.includes('recreate')))
  assert.ok(lines.some((l) => l.includes(`#pair=${key}`)))
})

test('setup recommends building only on a large machine', () => {
  assert.equal(resources('.', 16 * 2 ** 30, 100 * 2 ** 30).recommend, 'build')
  assert.equal(resources('.', 8 * 2 ** 30, 100 * 2 ** 30).recommend, 'import')
  assert.equal(resources('.', 32 * 2 ** 30, 10 * 2 ** 30).recommend, 'import')
})

test('the Caddyfile serves only the fixed shell without the key and checks the key before everything else', () => {
  const check = caddyfile.indexOf('respond @nokey 401')
  assert.ok(check > 0)
  assert.match(caddyfile, /@nokey not header Authorization "Bearer \{\$EVENWAY_KEY\}"/)
  const shellAt = caddyfile.indexOf('handle @shell')
  assert.ok(shellAt > caddyfile.indexOf('route {') && shellAt < check)
  const shellBlock = caddyfile.slice(shellAt, caddyfile.indexOf('@nokey not'))
  // The one thing before the check: static files from the web copy, nothing proxied or written.
  assert.match(shellBlock, /root \* \/data\/web\n\s+file_server/)
  assert.ok(!/reverse_proxy|respond|rewrite|php|exec/.test(shellBlock))
  assert.match(caddyfile, /@shell \{\s+method GET HEAD\s[\s\S]*?not expression [^\n]*contains\('\.\.'\)[^\n]*\n\s+path \//)
  // Everything else comes after the check, inside the same route block.
  for (const word of ['handle_path', 'reverse_proxy', 'respond 404', 'request_body']) {
    for (const m of caddyfile.matchAll(new RegExp('\\b' + word + '\\b', 'g'))) assert.ok(m.index > check, word + ' before the key check')
  }
  // The Evenway shell and the planner shell: two static roots, nothing else.
  assert.equal([...caddyfile.slice(0, check).matchAll(/file_server/g)].length, 2)
  assert.equal(caddyfile.match(/^\{\$EVENWAY_DOMAIN\} \{/m)?.length, 1)
  assert.ok(!/^\s*log\b/m.test(caddyfile), 'no log directive')
  assert.ok(!/Access-Control/.test(caddyfile))
  assert.ok(!/http:\/\//.test(caddyfile))
  assert.equal([...caddyfile.matchAll(/reverse_proxy/g)].length, 3)
  assert.equal([...caddyfile.matchAll(/header_up -Authorization/g)].length, 3)
  assert.match(caddyfile, /max_size 8KB/)
  assert.match(caddyfile, /method POST\s+path \/api\/route \/api\/isochrone \/api\/sources_to_targets \/api\/extract \/api\/tiles/)
  // Every planner data path is behind the key: they all sit after the check, under /rendezvous/.
  for (const word of ['@api', '@tiles', '@postal', '@packs', '@timetable', 'handle /map.json', 'handle /traffic/wales-v1.json', 'handle /traffic/scotland-v1.json']) {
    assert.ok(caddyfile.indexOf(word) > check, word + ' must come after the key check')
  }
  // The shell's headers.
  assert.match(shellBlock, /Content-Security-Policy "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'/)
  assert.match(shellBlock, /Referrer-Policy no-referrer/)
  assert.match(shellBlock, /X-Content-Type-Options nosniff/)
  assert.match(shellBlock, /Cache-Control no-cache/)
  // The planner: its own policy, a different root, the same strictness otherwise.
  const plannerBlock = caddyfile.slice(caddyfile.indexOf('handle @planner'), check)
  assert.match(plannerBlock, /uri strip_prefix \/planner\n\s+root \* \/data\/planner\n\s+file_server/)
  assert.ok(!/reverse_proxy|respond|rewrite|php|exec/.test(plannerBlock))
  assert.match(plannerBlock, /connect-src 'self' https: blob:/)
  assert.match(plannerBlock, /frame-ancestors 'none'/)
  assert.match(plannerBlock, /Referrer-Policy no-referrer/)
  assert.ok(!/no-store/.test(shellBlock), 'a stored-never rule would break the service worker update check')
})

test('the public shell list is exactly the app\'s offline files plus its service worker', () => {
  const sw = readFileSync(join(here, '..', '..', 'navigation', 'web', 'sw.js'), 'utf8')
  const offline = [...sw.matchAll(/'\.(\/[^']*)'/g)].map((m) => m[1]).filter((p) => !p.startsWith('/navigation'))
  const listed = caddyfile.match(/path (\/ \/index\.html[^\n]*)/)[1].split(' ')
  assert.deepEqual([...new Set([...offline, '/sw.js'])].sort(), [...listed].sort())
  // The page's own CSP, kept in step with the header.
  const html = readFileSync(join(here, '..', '..', 'navigation', 'web', 'index.html'), 'utf8')
  const meta = html.match(/Content-Security-Policy"\s+content="([^"]+)"/)[1]
  assert.ok(caddyfile.includes(meta), 'the header carries the page\'s own policy')
})

test('the planner shell list is exactly the files under docs/, behind /planner/', () => {
  const listed = caddyfile.match(/@planner \{[\s\S]*?\n\t\t\tpath (\/planner\/ [^\n]*)/)[1].split(' ')
  const files = plannerFiles(join(here, '..', '..', 'docs'))
  assert.deepEqual(['/planner/', ...files.map((f) => '/planner/' + f)].sort(), [...listed].sort())
  assert.ok(files.includes('index.html') && files.includes('credits.txt') && files.includes('data.html') && files.includes('own.js') && files.includes('service-ui.js'))
  assert.ok(!files.some((f) => /\.md$|^regenerate-scenarios|^live\.html$/.test(f)), 'maintainers\' tools and notes are not served')
  // The page names its service only in the copy a service serves.
  const html = readFileSync(join(here, '..', '..', 'docs', 'index.html'), 'utf8')
  assert.ok(!/rendezvous-service/.test(html), 'the published page has no service')
  assert.match(plannerHtml(html), /<meta name="rendezvous-service" content="\/rendezvous\/" \/>/)
  assert.throws(() => plannerHtml('<html></html>'))
})

test('no file the planner ships names a service of the makers', () => {
  for (const f of plannerFiles(join(here, '..', '..', 'docs'))) {
    if (!/\.(js|html|css|txt|json)$/.test(f) || f === 'offline.js') continue
    const text = readFileSync(join(here, '..', '..', 'docs', f), 'utf8')
    assert.ok(!/\bdl\.[a-z]+\.dev\b|Hetzner/.test(text), f)
  }
})

test('info.json adds planner features and attribution without breaking the Evenway contract', () => {
  const now = Date.now()
  const everything = buildInfo({
    name: 'Home',
    version: '1',
    features: { postcodes: true, fullLists: true, trafficWales: true, trafficScotland: true, tiles: true, timetable: true },
    stamps: { graph: '2026-12-01', postcodes: '2026-12-02', fullLists: '2026-12-11', trafficWales: now, trafficScotland: now, tiles: '2026-12-10', timetable: new Date(now - 3600_000).toISOString(), walks: '2026-12-12', searchPacks: '2026-12-12' },
  })
  // Evenway fields are unchanged; the planner's are additions.
  for (const k of ['routes', 'postcodes', 'fullLists', 'trafficWales', 'trafficScotland']) assert.ok(k in everything.features, k)
  assert.deepEqual(Object.keys(everything).sort(), ['api', 'credits', 'features', 'graph', 'name', 'software'])
  assert.equal(everything.api, 1)
  assert.equal(everything.features.planner, true)
  assert.deepEqual(everything.features.tiles, { date: '2026-12-10', maxzoom: 15, schema: 'protomaps-v4', bounds: [-10.8, 49.5, 2.1, 61.1], batch: 128, mean: { 10: 41000, 12: 30000, 14: 22000, 15: 14000 } })
  assert.deepEqual(everything.features.walks, { date: '2026-12-12' })
  assert.deepEqual(everything.features.searchPacks, { date: '2026-12-12' })
  assert.ok(everything.features.timetable.updated)
  // The full set fits the 12 lines of 200 characters the apps read, with nothing cut.
  assert.ok(everything.credits.length <= 12 && everything.credits.every((l) => l.length <= 200))
  const all = Object.values(CREDITS).flat()
  assert.ok(all.every((l) => l.length <= 200), 'every credit line fits')
  assert.equal(everything.credits.length, new Set(all).size, 'no line was dropped')
  const text = everything.credits.join('\n')
  assert.match(text, /ODbL 1\.0/)
  assert.match(text, /build-graph\.sh/, 'the offer of the method')
  assert.match(text, /CC BY 4\.0: https:\/\/creativecommons\.org\/licenses\/by\/4\.0\//)
  assert.match(text, /Modified/)
  assert.match(text, /Contains public sector information licensed under the Open Government Licence v3\.0\. Source: Scottish Road Works Register/)
  assert.match(text, /Traffic Wales[^\n]*unconfirmed[^\n]*revoked/)
  // A stale timetable is withdrawn, and so is its walking network.
  const stale = buildInfo({ name: 'x', version: '1', features: { timetable: true }, stamps: { graph: '2026-12-01', timetable: new Date(now - 4 * 86400_000).toISOString(), walks: '2026-12-12' } })
  assert.equal(stale.features.timetable, undefined)
  assert.equal(stale.features.walks, undefined)
  // Not chosen, or no data yet: not offered. Its credit goes too.
  const none = buildInfo({ name: 'x', version: '1', features: { tiles: true }, stamps: { graph: '2026-12-01' } })
  assert.equal(none.features.tiles, undefined)
  assert.ok(!none.credits.some((l) => /Protomaps/.test(l)))
  // An operator's own measure of a square's size is kept where it is sane; the rest keep the typical figure.
  const measured = buildInfo({ name: 'x', version: '1', features: { tiles: true }, stamps: { graph: '2026-12-01', tiles: '2026-12-10', tilesMean: { 12: 31000, 14: -5, 15: 'big', 10: 3 << 20 } } })
  assert.deepEqual(measured.features.tiles.mean, { 10: 41000, 12: 31000, 14: 22000, 15: 14000 })
})

test('the packs and tiles commands copy fixed files and date them', async () => {
  const dir = tmp()
  writeSetup(dir, { domain: 'nav.example.org', name: 'Home', features: { tiles: true }, graph: 'later', uid: 1, gid: 1 })
  const env = parseEnv(readFileSync(join(dir, '.env'), 'utf8'))
  assert.equal(env.COMPOSE_PROFILES, 'tiles')
  const source = tmp()
  mkdirSync(join(source, 'search', '20261212', 'areas'), { recursive: true })
  writeFileSync(join(source, 'search', '20261212', 'numbers.bin.gz'), 'n')
  writeFileSync(join(source, 'search', '20261212', 'areas', '07.bin.gz'), 'a')
  writeFileSync(join(source, 'search', '20261212', 'other.txt'), 'no')
  assert.equal(usePacks(dir, source), 2)
  assert.equal(readFileSync(join(dir, 'data', 'site', 'search', '20261212', 'numbers.bin.gz'), 'utf8'), 'n')
  assert.equal(existsSync(join(dir, 'data', 'site', 'search', '20261212', 'other.txt')), false)
  assert.throws(() => usePacks(dir, tmp()), /No search packs/)
  const archive = join(tmp(), 'islands.pmtiles')
  writeFileSync(archive, 'tiles')
  useTiles(dir, archive)
  const map = JSON.parse(readFileSync(join(dir, 'data', 'site', 'map.json'), 'utf8'))
  assert.deepEqual(map.tiles, ['https://nav.example.org/rendezvous/tiles/islands/{z}/{x}/{y}.mvt'])
  assert.throws(() => useTiles(dir, join(dir, 'missing.pmtiles')))
  const info = infoForDir(join(dir, 'data'), '1')
  assert.deepEqual(info.features.searchPacks && Object.keys(info.features.searchPacks), ['date'])
  assert.ok(info.features.tiles)
  // The planner is copied with its page naming the service.
  copyPlanner(dir)
  assert.match(readFileSync(join(dir, 'data', 'planner', 'index.html'), 'utf8'), /rendezvous-service/)
  assert.ok(existsSync(join(dir, 'data', 'planner', 'map', 'tiles.wasm')))
})

test('the timetable feed works beside its target, so the final rename stays on one disk', { skip: !have('python3') }, () => {
  const data = tmp()
  const harness = `
import importlib.util, sys
from pathlib import Path
spec = importlib.util.spec_from_file_location('ft', sys.argv[1])
ft = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ft)
class Response:
    status = 200
    headers = {'Last-Modified': 'Wed, 16 Dec 2026 03:00:00 GMT'}
    def read(self, n): return b'zip'
    def __enter__(self): return self
    def __exit__(self, *a): return False
class Opener:
    def open(self, url, timeout=0):
        assert url.startswith('https://odata.tfgm.com/')
        return Response()
ft.build_opener = lambda *a: Opener()
calls = []
def fake(cmd, check):
    calls.append(cmd)
    Path(cmd[-2]).write_bytes(b'edition')
ft.subprocess.run = fake
ft.main(sys.argv[2])
target = Path(sys.argv[2]) / 'site' / 'timetable'
assert (target / 'greater-manchester-v1.json.gz').read_bytes() == b'edition'
assert Path(calls[0][3]).parent.parent == target, 'the work folder must be inside the target'
assert Path(calls[0][2]).name == 'manchester.py' and Path(calls[0][2]).exists()
assert not Path(calls[0][3]).parent.exists(), 'the work folder is removed'
assert (Path(sys.argv[2]) / 'stamps' / 'timetable.json').exists()
print('ok')
`
  const r = spawnSync('python3', ['-B', '-c', harness, join(here, 'fetch-timetable.py'), data], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /ok/)
})

test('compose pins images, keeps the services private and logs nothing', () => {
  for (const m of compose.matchAll(/^\s+image: (\S+)/gm)) {
    assert.match(m[1], /:\$\{[A-Z_]+_TAG:\?/, m[1] + ' must come from a pinned tag')
  }
  const pins = parseEnv(readFileSync(join(here, 'versions.env'), 'utf8'))
  for (const k of ['VALHALLA_TAG', 'CADDY_TAG', 'NODE_TAG', 'PYTHON_TAG', 'PMTILES_TAG']) assert.match(pins[k], /^v?\d+\.\d+(\.\d+)?/, k)
  assert.ok(!Object.values(pins).some((v) => /latest/.test(v)))
  assert.match(compose, /graph must be rebuilt with the same Valhalla version on every\s+# upgrade/)
  assert.deepEqual([...compose.matchAll(/^\s+- "(\d+:\d+(?:\/udp)?)"/gm)].map((m) => m[1]), ['80:80', '443:443', '443:443/udp'])
  const block = (name) => compose.split(new RegExp(`^  ${name}:`, 'm'))[1].split(/^  \S/m)[0]
  for (const name of ['gateway', 'valhalla', 'info', 'feeds']) assert.match(block(name), /driver: none/, name)
  for (const name of ['gateway', 'valhalla', 'info']) assert.match(block(name), /networks: \[internal\]/, name)
  assert.match(compose, /internal:\n\s+internal: true/)
  assert.match(block('feeds'), /networks: \[egress\]/)
  assert.ok(!/analytics|telemetry|sentry/i.test(compose.replace(/No telemetry/g, '')))
  assert.match(compose, /EVENWAY_KEY: \$\{EVENWAY_KEY:\?/)
  // Caddy's own messages go to Docker's logs, so Docker's log files are bounded.
  assert.match(block('caddy'), /driver: json-file\n\s+options:\n\s+max-size: "1m"\n\s+max-file: "3"/)
  assert.match(compose, /Caddy's own start-up, certificate and error messages go to Docker's\s+# logs/)
  // The tiles service runs only when chosen, and only on the internal network.
  assert.match(block('tiles'), /profiles: \[tiles\]/)
  assert.match(block('tiles'), /networks: \[internal\]/)
  assert.match(block('tiles'), /driver: none/)
  // Every outbound contact is listed.
  for (const who of ['certificate authority', 'image registries', 'GitHub', 'Geofabrik', 'GeoNames', 'Traffic Wales', 'Scottish Road Works Register', 'Transport for Greater Manchester']) assert.ok(compose.includes(who), who)
})

test('docker compose accepts the file', { skip: !have('docker') }, () => {
  const dir = tmp()
  writeFileSync(join(dir, 'env'), `CADDY_TAG=1\nNODE_TAG=1\nPYTHON_TAG=1\nVALHALLA_TAG=1\nPMTILES_TAG=1\nEVENWAY_DOMAIN=nav.example.org\nEVENWAY_KEY=${KEY}\n`)
  const r = spawnSync('docker', ['compose', '-f', join(here, 'compose.yaml'), '--env-file', join(dir, 'env'), 'config', '-q'], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
})

test('caddy accepts the Caddyfile', { skip: !have('caddy') }, () => {
  const r = spawnSync('caddy', ['validate', '--config', join(here, 'Caddyfile'), '--adapter', 'caddyfile'], {
    encoding: 'utf8',
    env: { ...process.env, EVENWAY_DOMAIN: 'nav.example.org', EVENWAY_KEY: KEY, XDG_DATA_HOME: tmp(), XDG_CONFIG_HOME: tmp() },
  })
  assert.equal(r.status, 0, r.stderr)
})

test('caddy refuses every path without the key and forwards with it', { skip: !have('caddy') }, async () => {
  const dir = tmp()
  mkdirSync(join(dir, 'site', 'postal'), { recursive: true })
  mkdirSync(join(dir, 'site', 'map'), { recursive: true })
  mkdirSync(join(dir, 'site', 'traffic'), { recursive: true })
  writeFileSync(join(dir, 'site', 'postal', 'AB.json.gz'), 'postal')
  writeFileSync(join(dir, 'site', 'map', 'venues.json.gz'), 'venues')
  writeFileSync(join(dir, 'site', 'traffic', 'wales-v1.json'), '{}')
  mkdirSync(join(dir, 'site', 'timetable'), { recursive: true })
  mkdirSync(join(dir, 'site', 'search', '20261212'), { recursive: true })
  writeFileSync(join(dir, 'site', 'timetable', 'greater-manchester-v1.json.gz'), 'timetable')
  writeFileSync(join(dir, 'site', 'search', '20261212', 'numbers.bin.gz'), 'numbers')
  writeFileSync(join(dir, 'site', 'map.json'), '{"tilejson":"3.0.0"}')
  mkdirSync(join(dir, 'planner', 'map'), { recursive: true })
  writeFileSync(join(dir, 'planner', 'index.html'), '<!doctype html>PLANNER-INDEX')
  writeFileSync(join(dir, 'planner', 'planner.js'), 'planner:js')
  writeFileSync(join(dir, 'planner', 'not-listed.js'), 'PLANNER-EXTRA')
  writeFileSync(join(dir, 'site', 'secret.txt'), 'nope')
  mkdirSync(join(dir, 'web', 'shared'), { recursive: true })
  writeFileSync(join(dir, 'web', 'index.html'), '<!doctype html>SHELL-INDEX')
  for (const f of ['app.css', 'app.js', 'core.js', 'host.js', 'map.js', 'street.js', 'style.js', 'glyphs.js', 'picker.js', 'core.wasm', 'manifest.webmanifest', 'icon.svg', 'sw.js', 'shared/cities.json.gz', 'shared/landmarks.json.gz', 'shared/centres.bin.gz', 'shared/land.json']) writeFileSync(join(dir, 'web', f), 'shell:' + f)
  writeFileSync(join(dir, 'web', 'extra-not-listed.js'), 'EXTRA')
  writeFileSync(join(dir, 'web', '.env'), 'DOTENV-IN-WEB')
  writeFileSync(join(dir, '.env'), 'DOTENV-OUTSIDE')
  writeFileSync(join(dir, 'outside.txt'), 'OUTSIDE-SECRET')
  const seen = []
  const stub = (label) =>
    createServer((req, res) => {
      const chunks = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => {
        seen.push({ label, method: req.method, url: req.url, auth: req.headers.authorization, cookie: req.headers.cookie, ip: req.headers['x-real-ip'] })
        res.writeHead(200, { 'content-type': 'application/json' }).end('{"stub":"' + label + '"}')
      })
    })
  const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)))
  const gateway = stub('gateway'), info = stub('info'), tiles = stub('tiles')
  const gp = await listen(gateway), ip = await listen(info), tp = await listen(tiles)
  const spare = createServer()
  const port = await listen(spare)
  await new Promise((r) => spare.close(r))
  const file = join(dir, 'Caddyfile')
  writeFileSync(file, caddyfile.replace('info:18573', '127.0.0.1:' + ip).replace('gateway:18571', '127.0.0.1:' + gp).replace('tiles:18570', '127.0.0.1:' + tp).replaceAll('/data/planner', join(dir, 'planner')).replaceAll('/data/site', join(dir, 'site')).replaceAll('/data/web', join(dir, 'web')).replace('import /etc/caddy/tls/*.caddy', '').replace('admin off', 'admin off\n\tauto_https off'))
  const proc = spawn('caddy', ['run', '--config', file, '--adapter', 'caddyfile'], {
    env: { ...process.env, EVENWAY_DOMAIN: 'http://127.0.0.1:' + port, EVENWAY_KEY: KEY, XDG_DATA_HOME: join(dir, 'd'), XDG_CONFIG_HOME: join(dir, 'c') },
    stdio: 'ignore',
  })
  try {
    const base = 'http://127.0.0.1:' + port
    for (let i = 0; i < 50; i++) {
      if (await fetch(base + '/').then(() => true, () => false)) break
      await new Promise((r) => setTimeout(r, 100))
    }
    const get = (path, key, init = {}) => fetch(base + path, { ...init, headers: { ...(key ? { authorization: 'Bearer ' + key } : {}), ...(init.headers || {}) } })
    const paths = ['/rendezvous/', '/rendezvous/info.json', '/rendezvous/api/route', '/rendezvous/postal/AB.json.gz', '/rendezvous/map/venues.json.gz', '/rendezvous/map/streets.bin.gz', '/rendezvous/traffic/wales-v1.json', '/rendezvous/traffic/scotland-v1.json', '/rendezvous/tiles/islands/15/16000/10000.mvt', '/rendezvous/search/20261212/numbers.bin.gz', '/rendezvous/timetable/greater-manchester-v1.json.gz', '/rendezvous/map.json', '/rendezvous/api/isochrone', '/rendezvous/api/extract', '/rendezvous/api/tiles', '/rendezvous/api/sources_to_targets', '/secret.txt', '/rendezvous/secret.txt', '/anything/else']
    for (const p of paths) {
      for (const method of ['GET', 'POST']) {
        assert.equal((await get(p, undefined, { method })).status, 401, method + ' ' + p + ' without a key')
        assert.equal((await get(p, KEY.slice(0, -1) + 'x', { method })).status, 401, method + ' ' + p + ' with a wrong key')
        assert.equal((await get(p, KEY + 'x', { method })).status, 401)
      }
      assert.equal((await fetch(base + p, { headers: { authorization: KEY } })).status, 401, 'key without Bearer')
      assert.equal((await fetch(base + p, { headers: { authorization: 'Basic ' + KEY } })).status, 401)
    }
    assert.equal(seen.length, 0, 'nothing reached a backend without the key')
    // The shell: public, GET and HEAD only, with the strict headers.
    const shellPaths = ['/', '/index.html', '/app.css', '/app.js', '/core.js', '/host.js', '/map.js', '/glyphs.js', '/picker.js', '/core.wasm', '/manifest.webmanifest', '/icon.svg', '/sw.js', '/shared/cities.json.gz', '/shared/landmarks.json.gz', '/shared/centres.bin.gz', '/shared/land.json']
    for (const p of shellPaths) {
      for (const method of ['GET', 'HEAD']) {
        for (const key of [undefined, 'wrongwrongwrongwrongwrongwrongwrongwrong1']) {
          const r = await get(p, key, { method })
          assert.equal(r.status, 200, method + ' ' + p)
          assert.match(r.headers.get('content-security-policy'), /^default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'/)
          assert.equal(r.headers.get('referrer-policy'), 'no-referrer')
          assert.equal(r.headers.get('x-content-type-options'), 'nosniff')
          assert.equal(r.headers.get('cache-control'), 'no-cache')
        }
      }
      for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) assert.equal((await get(p, undefined, { method, body: '{}' })).status, 401, method + ' ' + p)
    }
    // The planner shell: public, GET and HEAD only, its own policy, and only the listed files.
    for (const p of ['/planner/', '/planner/index.html', '/planner/planner.js']) {
      for (const method of ['GET', 'HEAD']) {
        const r = await get(p, undefined, { method })
        assert.equal(r.status, 200, method + ' ' + p)
        assert.match(r.headers.get('content-security-policy'), /connect-src 'self' https: blob:/)
        assert.equal(r.headers.get('cache-control'), 'no-cache')
      }
      assert.equal((await get(p, undefined, { method: 'POST', body: '{}' })).status, 401)
    }
    assert.match(await (await get('/planner/', undefined)).text(), /PLANNER-INDEX/)
    assert.equal(await (await get('/planner/planner.js', undefined)).text(), 'planner:js')
    for (const p of ['/planner/not-listed.js', '/planner/../.env', '/planner/%2e%2e/.env', '/planner', '/planner/map/']) {
      const r = await get(p, undefined)
      assert.ok([401, 404].includes(r.status), p + ' answered ' + r.status)
    }
    assert.match(await (await get('/', undefined)).text(), /SHELL-INDEX/)
    assert.equal(await (await get('/sw.js', undefined)).text(), 'shell:sw.js')
    // Anything else is not a file from the shell directory, or anywhere.
    const raw = (path) => new Promise((resolve, reject) => {
      const req = httpRequest({ host: '127.0.0.1', port, path, method: 'GET' }, (res) => {
        const parts = []
        res.on('data', (c) => parts.push(c))
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(parts).toString() }))
      })
      req.on('error', reject)
      req.end()
    })
    for (const p of ['/admin', '/.env', '/extra-not-listed.js', '/shared/', '/shared', '/shared/other.js', '/index.html/', '/app.js/x', '/../', '/../.env', '/..%2f.env', '/%2e%2e/.env', '/%2e%2e%2foutside.txt', '/shared/../.env', '/shared/%2e%2e/.env', '/rendezvous/../.env', '/rendezvous/%2e%2e/%2e%2e/outside.txt', '/app.js%00', '//etc/passwd', '/\\..\\.env', '/rendezvous/api/route', '/rendezvous/info.json']) {
      const r = await raw(p)
      assert.ok([400, 401, 404].includes(r.status), p + ' answered ' + r.status)
      assert.ok(!/DOTENV|OUTSIDE|EXTRA|nope|root:/.test(r.body), p + ' leaked a file')
    }
    assert.equal(seen.length, 0, 'still nothing reached a backend')
    assert.equal((await get('/rendezvous/info.json', KEY)).status, 200)
    const r = await get('/rendezvous/api/route', KEY, { method: 'POST', body: '{"a":1}', headers: { 'content-type': 'application/json', cookie: 'x=1' } })
    assert.equal(r.status, 200)
    const hit = seen.find((s) => s.label === 'gateway')
    assert.equal(hit.url, '/route')
    assert.equal(hit.auth, undefined, 'the key is not forwarded')
    assert.equal(hit.cookie, undefined)
    assert.equal(hit.ip, '127.0.0.1')
    assert.equal((await get('/rendezvous/api/route', KEY)).status, 404, 'GET is not a route')
    for (const action of ['isochrone', 'sources_to_targets', 'extract', 'tiles']) {
      seen.length = 0
      assert.equal((await get('/rendezvous/api/' + action, KEY, { method: 'POST', body: '{}' })).status, 200, action)
      assert.equal(seen[0].url, '/' + action)
      assert.equal(seen[0].auth, undefined)
      assert.equal((await get('/rendezvous/api/' + action, undefined, { method: 'POST', body: '{}' })).status, 401, action + ' needs the key')
    }
    assert.equal((await get('/rendezvous/api/other', KEY, { method: 'POST', body: '{}' })).status, 404, 'other gateway actions are not exposed')
    assert.equal((await get('/rendezvous/api/route', KEY, { method: 'POST', body: 'x'.repeat(9000) })).status, 413)
    assert.equal(await (await get('/rendezvous/postal/AB.json.gz', KEY)).text(), 'postal')
    assert.equal((await get('/rendezvous/postal/ab.json.gz', KEY)).status, 404)
    assert.equal((await get('/rendezvous/secret.txt', KEY)).status, 404)
    assert.equal((await get('/.env', KEY)).status, 404)
    assert.equal((await get('/extra-not-listed.js', KEY)).status, 404)
    assert.equal((await get('/secret.txt', KEY)).status, 404)
    assert.equal((await get('/rendezvous/map/venues.json.gz', KEY)).headers.get('cache-control'), 'no-store')
    assert.equal(await (await get('/rendezvous/map/venues.json.gz', KEY)).text(), 'venues')
    assert.equal(await (await get('/rendezvous/timetable/greater-manchester-v1.json.gz', KEY)).text(), 'timetable')
    assert.equal(await (await get('/rendezvous/search/20261212/numbers.bin.gz', KEY)).text(), 'numbers')
    assert.match(await (await get('/rendezvous/map.json', KEY)).text(), /tilejson/)
    seen.length = 0
    assert.equal((await get('/rendezvous/tiles/islands/15/16000/10000.mvt', KEY)).status, 200)
    assert.deepEqual([seen[0].label, seen[0].url, seen[0].auth], ['tiles', '/islands/15/16000/10000.mvt', undefined])
    assert.equal((await get('/rendezvous/tiles/islands/16/1/1.mvt', KEY)).status, 404)
  } finally {
    proc.kill('SIGTERM')
    gateway.close()
    info.close()
    tiles.close()
  }
})

// Polyline6 encoder, only to build fixtures.
function encodePolyline6(points) {
  let out = '', pl = 0, po = 0
  const put = (v) => {
    v = v < 0 ? ~(v << 1) : v << 1
    while (v >= 32) { out += String.fromCharCode((32 | (v & 31)) + 63); v >>= 5 }
    out += String.fromCharCode(v + 63)
  }
  for (const [la, lo] of points) {
    const a = Math.round(la * 1e6), o = Math.round(lo * 1e6)
    put(a - pl); put(o - po); pl = a; po = o
  }
  return out
}
const line = (lon, from, to, n = 120) => Array.from({ length: n }, (_, i) => [from + ((to - from) * i) / (n - 1), lon])

test('polyline6 round trips', () => {
  const pts = [[51.5074, -0.1278], [51.51, -0.13], [53.4808, -2.2426]]
  const back = decodePolyline6(encodePolyline6(pts))
  back.forEach((p, i) => { assert.ok(Math.abs(p[0] - pts[i][0]) < 1e-6 && Math.abs(p[1] - pts[i][1]) < 1e-6) })
})

test('the driving-side check passes left-hand traffic and fails right-hand traffic', () => {
  // Northbound on the west carriageway, southbound on the east one: left-hand traffic.
  const north = line(-1.0000, 52.0, 52.5)
  const southEast = line(-0.9998, 52.5, 52.0)
  assert.ok(leftShare(north, southEast).share > 0.95)
  // Mirror image: right-hand traffic.
  const northEast = line(-0.9998, 52.0, 52.5)
  const southWest = line(-1.0000, 52.5, 52.0)
  assert.ok(leftShare(northEast, southWest).share < 0.05)
  // A single carriageway gives no samples, so the check cannot pass by default.
  assert.equal(leftShare(north, north).total, 0)
})

test('the graph checks run against a router and report failure honestly', async () => {
  const fwd = encodePolyline6(line(-1.0, 51.5, 53.5, 400))
  const back = encodePolyline6(line(-0.9998, 53.5, 51.5, 400))
  let calls = 0
  const fetcher = async (url, init) => {
    calls++
    const body = JSON.parse(init.body)
    assert.ok(url.endsWith('/route'))
    assert.equal(body.costing, 'auto')
    assert.ok(body.locations.every((l) => l.search_cutoff === 500))
    const south = body.locations[0].lat > body.locations[1].lat
    const avoid = body.costing_options.auto.use_highways === 0
    const detour = Boolean(body.exclude_polygons)
    const shape = detour ? encodePolyline6(line(-0.5, 51.5, 53.5, 400)) : south ? back : fwd
    return { ok: true, json: async () => ({ trip: { summary: { length: avoid ? 380 : 330, has_highway: !avoid }, legs: [{ shape }] } }) }
  }
  const results = await runChecks('http://valhalla:8002', fetcher)
  assert.equal(results.length, 4)
  assert.ok(results.every((r) => r.ok), JSON.stringify(results))
  const bad = await runChecks('http://valhalla:8002', async () => ({ ok: false, status: 500 }))
  assert.equal(bad.length, 1)
  assert.equal(bad[0].ok, false)
})

test('shell scripts parse', () => {
  for (const f of ['build-graph.sh', 'feeds.sh', 'systemd/install.sh', 'systemd/build-graph-native.sh']) {
    assert.equal(spawnSync('sh', ['-n', join(here, f)]).status, 0, f)
  }
})
