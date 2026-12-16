// Builds the Android app with the SDK's own tools (aapt2, d8, zipalign and
// apksigner): no Gradle and no third-party build plugin. The APK is signed
// with a throwaway debug key kept in navigation/native/build, never a release
// key, and the application id is a placeholder.
//
//   node navigation/scripts/android-app.mjs [--service URL] [--check [--gallery]]
//
// With no options this is a public build: no service is built in, and the
// person connects one inside the app, over HTTPS only. --service URL, or the
// untracked navigation/local/service.json, makes a test build that seeds that
// service once on its first launch (the key comes from the file).
// --check installs the app on the device or emulator ANDROID_SERIAL names,
// and only that one, then drives it with adb against a mocked service on
// this machine: the journey from search to arrival, and the privacy
// contract; with --gallery it then walks the design states in the check build
// (portrait and landscape, light and dark, two font sizes, phone and tablet)
// and writes a screenshot of each. It refuses a physical phone, since it grants location, sends fake
// positions and changes the dark-mode setting; it puts that setting and the
// location switch back, and uninstalls the app, afterwards. The check's APK
// is kept apart from the normal one, as it calls the mocked service.
import { execFile, execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import assert from 'node:assert/strict'
import { leakedPaths } from './build.mjs'
import { bayDrives, bayLanes, bayStops, bayStopsBulletin, bulletin, castle, metres, scottishWorks, senedd, trip } from './fixtures.mjs'
import { prepareTrack } from '../../map-kit/index.js'
import { galleryFixtures, routerErrors } from './gallery-fixtures.mjs'
import { answerTile, tileBytes, tilesAt, zooms } from './tile-fixtures.mjs'
import { everything, fixtureKey, info as serviceInfo, keyed, partial, rotatedKey } from './service-fixtures.mjs'
import { localService } from './local-service.mjs'
import { loadCore } from '../web/core.js'
import { describeTrip, distance, duration } from '../web/stops.js'
import { gzipSync } from 'node:zlib'

const here = fileURLToPath(new URL('..', import.meta.url))
const app = resolve(here, 'native/android')
const out = resolve(here, 'native/build/android-app')
const args = process.argv.slice(2)
const check = args.includes('--check')
const gallery = args.includes('--gallery')
if (gallery && !check) throw Error('--gallery runs only with --check')
const named = args.indexOf('--service') >= 0 ? args[args.indexOf('--service') + 1] : undefined
if (args.length !== Number(check) + Number(gallery) + (named === undefined ? 0 : 2)) throw Error('usage: android-app.mjs [--service URL] [--check [--gallery]]')
if (check && named) throw Error('--check uses its own mocked service')
const run = (cmd, argv, options = {}) => execFileSync(cmd, argv, { stdio: 'inherit', ...options })
const newest = (dir) => readdirSync(dir).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).at(-1)

const sdk = process.env.ANDROID_HOME ?? join(homedir(), 'Library/Android/sdk')
const tools = join(sdk, 'build-tools', newest(join(sdk, 'build-tools')))
const androidJar = join(sdk, 'platforms', newest(join(sdk, 'platforms')), 'android.jar')
const PACKAGE = 'dev.forgesworn.navigation.placeholder'
// The map libraries, fetched and checked by vendor-maplibre.mjs and kept out of git. Their archives hold resources
// as well as classes, so each library with resources is compiled and linked with the app's, and the R classes the
// libraries expect are generated for their own packages.
const vendorDir = resolve(here, 'native/vendor/android')
const vendored = ['maplibre', 'geojson', 'turf', 'gestures', 'gson', 'okhttp', 'okio', 'timber', 'coroutines', 'annotation', 'collection', 'core', 'interpolator']
const withResources = ['maplibre', 'gestures', 'core']

// The mocked service must be listening before the build names its port.
const calls = []
let server
let release
const held = new Promise((done) => (release = done))
// A new route asked for off route: failed on request, else one that rejoins the first drive.
const reroutes = { fail: false, made: null }
// Walking routes made for walk checks, in the order asked.
const walked = []
// A trip with two stops, each leg planned on its own. A route request that matches a leg by both of its ends is
// answered with that leg; `fail` answers one leg with a router error and `hold` keeps one leg's answer back until its
// gate opens, so a request can be pending. `peak` is the most route requests open at once.
const stopsFix = bayStops()
const legMock = { fail: null, hold: null, open: 0, peak: 0, traffic: false }
// The mocked service answers as the real front door does: the exact key, else 401 before anything else.
const mockState = { key: fixtureKey, features: everything, infoStatus: 200, redirectTo: null }
// The street map's tiles: `fail` answers every batch with that status, `redirect` sends a tile elsewhere, `keyRefused` answers tiles 401.
const tileMock = { fail: null, redirect: null, keyRefused: false }
if (check) {
  if (!process.env.ANDROID_SERIAL) throw Error('Set ANDROID_SERIAL to the emulator to check on')
  // The bay drives, the first with lane diagrams from the gateway's lane pass.
  const { response } = bayLanes()
  server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const entry = { path: req.url, method: req.method, headers: req.headers, body: Buffer.concat(chunks).toString(), authorized: keyed(req.headers, mockState.key) }
    calls.push(entry)
    if (!entry.authorized) return res.writeHead(401, { 'WWW-Authenticate': 'Bearer' }).end()
    if (mockState.redirectTo && (req.url === '/rendezvous/api/route' || req.url === '/rendezvous/info.json')) return res.writeHead(302, { Location: mockState.redirectTo }).end()
    if (req.url === '/rendezvous/info.json' && req.method === 'GET')
      return mockState.infoStatus === 200
        ? res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(serviceInfo({ features: mockState.features })))
        : res.writeHead(mockState.infoStatus).end()
    // Held until the check releases it, so it can rebuild the screen while the app waits.
    if (req.url === '/rendezvous/api/route' && req.method === 'POST') {
      await held
      const json = (value) => res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(value))
      const sent = JSON.parse(Buffer.concat(chunks).toString())
      const [from] = sent.locations
      // A leg of the trip with stops, found by both of its ends.
      const here = (a, b) => metres([a.lat, a.lon], [b.lat, b.lon]) < 5
      const leg = sent.costing === 'auto' ? stopsFix.legs.findIndex((l) => here(l.request.from, sent.locations[0]) && here(l.request.to, sent.locations[1])) : -1
      if (leg >= 0) {
        legMock.peak = Math.max(legMock.peak, ++legMock.open)
        try {
          if (legMock.hold?.leg === leg) {
            await legMock.hold.gate
            legMock.hold.passed = true
          }
          const fail = legMock.fail?.leg === leg ? legMock.fail.answer : null
          if (fail) return res.writeHead(fail.status, { 'Content-Type': 'application/json' }).end(JSON.stringify(fail.body))
          return json(stopsFix.legs[leg].response)
        } finally {
          legMock.open--
        }
      }
      // A walk check: one walking route between its two points, with a dog-leg.
      if (sent.costing === 'pedestrian' && !sent.alternates) {
        const to = sent.locations[1]
        const walk = trip(
          [[from.lat, from.lon], [(from.lat + to.lat) / 2, from.lon + 0.0004], [to.lat, to.lon]],
          [
            { type: 1, text: 'Walk south on the footway.' },
            { type: 10, text: 'Turn right onto the footway.' },
            { type: 4, text: 'You have arrived at your destination.' },
          ],
          { speed: 1.4 },
        )
        walked.push(walk.path)
        return json({ trip: walk.trip })
      }
      if (metres([from.lat, from.lon], [castle.lat, castle.lon]) > 400) {
        if (reroutes.fail) return res.writeHead(503).end()
        reroutes.made = trip(
          [[from.lat, from.lon], [51.476, -3.17], [51.47, -3.168], [51.4651, -3.1641], [51.4643, -3.1632]],
          [
            { type: 2, text: 'Head west to rejoin Bute Street.', street: 'Bute Street' },
            { type: 15, text: 'Turn left onto Bute Place.', street: 'Bute Place' },
            { type: 8, text: 'Continue onto Pierhead Street.', street: 'Pierhead Street' },
            { type: 8, text: 'Continue.', street: 'Pierhead Street' },
            { type: 4, text: 'You have arrived at your destination.' },
          ],
        )
        return json({ trip: reroutes.made.trip })
      }
      return json(response)
    }
    // The two shared traffic files, as the planner serves them.
    const file = (value) => res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(value))
    if (req.url === '/rendezvous/traffic/wales-v1.json' && req.method === 'GET') return file(legMock.traffic ? bayStopsBulletin(Date.now() - 60000) : bulletin(Date.now() - 60000))
    if (req.url === '/rendezvous/traffic/scotland-v1.json' && req.method === 'GET') return file(scottishWorks(Date.now() - 4 * 3600000))
    // The planner's full lists, whole, so the bounds and memory are those of the real files.
    if (['/rendezvous/map/venues.json.gz', '/rendezvous/map/streets.bin.gz'].includes(req.url) && req.method === 'GET')
      return res.writeHead(200, { 'Content-Type': 'application/gzip' }).end(readFileSync(resolve(here, '../docs/map', req.url.split('/').at(-1))))
    const tile = req.url.startsWith('/rendezvous/') ? answerTile(req.url.slice('/rendezvous/'.length), req.method, entry.body) : null
    if (tile) {
      if (tileMock.keyRefused && req.url.includes('/tiles/')) return res.writeHead(401).end()
      if (tileMock.redirect && req.url.includes('/tiles/')) return res.writeHead(302, { Location: tileMock.redirect }).end()
      if (tileMock.fail && req.url.endsWith('/api/tiles')) return res.writeHead(tileMock.fail).end()
      return res.writeHead(tile.status, { 'Content-Type': tile.type, 'Cache-Control': 'no-store' }).end(tile.body)
    }
    res.writeHead(404).end()
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
}
// What the first launch seeds: the check's mocked service with the fixture key, a test build's own service, or
// nothing at all (a public build carries no service).
const seed = check ? { address: 'http://127.0.0.1:' + server.address().port + '/rendezvous/', key: fixtureKey } : localService(named)
const service = seed?.address ?? ''

// ---------- Build ----------
// Five minutes and half an hour; seconds in the check's own build, so it can
// test both rules.
const limits = check ? { stale: 10_000, idle: 8_000 } : { stale: 5 * 60_000, idle: 30 * 60_000 }
run('node', [resolve(here, 'scripts/native.mjs'), 'android'])
if (!existsSync(join(vendorDir, 'jars/maplibre.jar'))) throw Error('The map libraries are not here yet: run node navigation/scripts/vendor-maplibre.mjs --fetch android --unpack')
run('node', [resolve(here, 'scripts/map-style.mjs'), '--check'])
for (const dir of ['gen', 'assets', 'dex', 'stage/lib/arm64-v8a', 'stage/lib/x86_64', 'rgen', 'rclasses']) mkdirSync(join(out, dir), { recursive: true })
writeFileSync(
  join(out, 'gen/Config.kt'),
  `package dev.forgesworn.navigation.app\n\n/** Fixed when the app is built. */\ninternal object Config {\n` +
    `    /** The service a test or check build starts with, once; empty in a public build. */\n` +
    `    const val SEED_SERVICE = ${JSON.stringify(service)}\n` +
    `    const val SEED_KEY = ${JSON.stringify(seed?.key ?? '')}\n` +
    `    /** Where the setup guide is read; empty hides the link. */\n    const val GUIDE_URL = ${JSON.stringify(process.env.GUIDE_URL ?? 'https://github.com/forgesworn/rendezvous-kit/blob/main/navigation/docs/own-service.md')}\n` +
    `    /** Plain http to this device itself: the check build alone. */\n    const val LOOPBACK = ${check}\n` +
    `    /** A start from the device's position is refused after this long. */\n    const val STALE_START_MS = ${limits.stale}L\n` +
    `    /** After this long in the background, the next return starts a new visit. */\n    const val IDLE_VISIT_MS = ${limits.idle}L\n` +
    `    /** The debug state gallery: true only in the check's own build. */\n    const val GALLERY = ${gallery}\n}\n`,
)
// The street map's glyphs, drawn from the app's own files; no font is ever requested.
mkdirSync(join(out, 'assets/glyphs'), { recursive: true })
for (const file of readdirSync(resolve(here, '../docs/map/glyphs'))) copyFileSync(resolve(here, '../docs/map/glyphs', file), join(out, 'assets/glyphs', file))
for (const file of ['cities.json.gz', 'landmarks.json.gz', 'centres.bin.gz']) copyFileSync(resolve(here, '../docs/map', file), join(out, 'assets', file))
writeFileSync(join(out, 'assets/land.json.gz'), gzipSync(readFileSync(resolve(here, '../docs/map/land.json')), { level: 9 }))
// Fixture data for the gallery goes into the check build's assets only.
const galleryFile = join(out, 'assets/gallery.json')
if (gallery) {
  writeFileSync(galleryFile, JSON.stringify(galleryFixtures()))
  // The gallery draws the street map from these squares, on the device, with nothing requested.
  for (const z of zooms) for (const [x, y] of tilesAt(z)) {
    mkdirSync(join(out, 'assets/tiles', String(z), String(x)), { recursive: true })
    writeFileSync(join(out, 'assets/tiles', String(z), String(x), y + '.mvt'), tileBytes(z, x, y))
  }
}
// A build without the gallery never carries its data: move an earlier file aside.
else if (existsSync(galleryFile)) renameSync(galleryFile, join(homedir(), '.Trash', 'gallery-' + Date.now() + '.json'))
run(join(tools, 'aapt2'), ['compile', '--dir', join(app, 'res'), '-o', join(out, 'res.zip')])
const libraryRes = withResources.map((id) => {
  run(join(tools, 'aapt2'), ['compile', '--dir', join(vendorDir, id, 'res'), '-o', join(out, 'res-' + id + '.zip')])
  return join(out, 'res-' + id + '.zip')
})
const libraryPackages = withResources.map((id) => readFileSync(join(vendorDir, id, 'AndroidManifest.xml'), 'utf8').match(/package="([^"]+)"/)[1])
// The check build alone overlays a network config that allows plain http to this device itself.
if (check) run(join(tools, 'aapt2'), ['compile', '--dir', join(app, 'res-check'), '-o', join(out, 'res-check.zip')])
run(join(tools, 'aapt2'), ['link', '-o', join(out, 'unsigned.apk'), '-I', androidJar, '--manifest', join(app, 'AndroidManifest.xml'),
  '-A', join(out, 'assets'), '--min-sdk-version', '26', '--target-sdk-version', '35',
  // The check's own build is debuggable, so run-as can read the app's private folders; no other build is.
  '--auto-add-overlay', '--java', join(out, 'rgen'), '--extra-packages', libraryPackages.join(':'), '--non-final-ids',
  ...(check ? ['--debug-mode', '-R', join(out, 'res-check.zip')] : []), join(out, 'res.zip'), ...libraryRes])
// The libraries were built against their own R classes; make them from the linked resources.
run('javac', ['--release', '11', '-nowarn', '-d', join(out, 'rclasses'), ...readdirSync(join(out, 'rgen'), { recursive: true }).filter((f) => String(f).endsWith('R.java')).map((f) => join(out, 'rgen', String(f)))])
run('jar', ['cf', join(out, 'rclasses.jar'), '-C', join(out, 'rclasses'), '.'])
const libraryJars = vendored.map((id) => join(vendorDir, 'jars', id + '.jar'))
const sources = [resolve(here, 'native/kotlin/NavCore.kt'), ...readdirSync(join(app, 'src/dev/forgesworn/navigation/app')).map((f) => join(app, 'src/dev/forgesworn/navigation/app', f)), join(out, 'gen/Config.kt')]
run('kotlinc', ['-nowarn', '-no-jdk', '-jvm-target', '11', '-cp', [androidJar, ...libraryJars, join(out, 'rclasses.jar')].join(':'), '-include-runtime', '-d', join(out, 'classes.jar'), ...sources])
// Quiet: it warns about Kotlin metadata newer than it knows, which a dex does not need.
run(join(tools, 'd8'), ['--release', '--min-api', '26', '--lib', androidJar, '--output', join(out, 'dex'), join(out, 'classes.jar'), join(out, 'rclasses.jar'), ...libraryJars], { stdio: ['ignore', 'ignore', 'pipe'], maxBuffer: 256 << 20 })
for (const abi of ['arm64-v8a', 'x86_64']) {
  copyFileSync(resolve(here, 'native/build/android', abi, 'libnavjni.so'), join(out, 'stage/lib', abi, 'libnavjni.so'))
  copyFileSync(join(vendorDir, 'jni', abi, 'libmaplibre.so'), join(out, 'stage/lib', abi, 'libmaplibre.so'))
}
// -X: no owner or extra timestamps from this machine in the entries.
const dexFiles = readdirSync(join(out, 'dex')).filter((f) => f.endsWith('.dex')).map((f) => join(out, 'dex', f))
run('zip', ['-q', '-X', '-j', join(out, 'unsigned.apk'), ...dexFiles])
// Stored, so Android maps the libraries from the APK at 16 KB pages.
run('zip', ['-q', '-X', '-0', '-r', join(out, 'unsigned.apk'), 'lib'], { cwd: join(out, 'stage') })
run(join(tools, 'zipalign'), ['-f', '-P', '16', '4', join(out, 'unsigned.apk'), join(out, 'aligned.apk')])
const keystore = join(out, 'debug.keystore')
if (!existsSync(keystore))
  run('keytool', ['-genkeypair', '-keystore', keystore, '-storepass', 'android', '-keypass', 'android', '-alias', 'debug', '-keyalg', 'RSA',
    '-keysize', '2048', '-validity', '3650', '-dname', 'CN=Android Debug,O=Android,C=US'], { stdio: 'ignore' })
const apk = join(out, check ? 'navigate-check.apk' : 'navigate-debug.apk')
run(join(tools, 'apksigner'), ['sign', '--ks', keystore, '--ks-pass', 'pass:android', '--out', apk, join(out, 'aligned.apk')])
run(join(tools, 'apksigner'), ['verify', apk])
// Our own code and native library only: the map library's prebuilt binary carries its publisher's build paths.
for (const file of [...dexFiles, join(out, 'stage/lib/arm64-v8a/libnavjni.so'), join(out, 'stage/lib/x86_64/libnavjni.so')]) {
  const leaks = leakedPaths(readFileSync(file))
  if (leaks.length) throw Error(file + ' names local paths: ' + leaks.join(', '))
}
console.log('Android app: ' + apk.replace(here, 'navigation/') + ', ' + Math.round(readFileSync(apk).length / 1024) + ' KB, ' + (seed && !check ? 'seeds its own service once' : check ? 'mocked service' : 'no service built in'))
if (!check) process.exit(0)

// ---------- Check on the emulator ----------
const exec = promisify(execFile)
const adb = async (...argv) => (await exec(join(sdk, 'platform-tools/adb'), ['-s', process.env.ANDROID_SERIAL, ...argv], { maxBuffer: 64 << 20 })).stdout
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const decode = (s) => s.replace(/&#10;/g, '\n').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
async function screen() {
  const xml = await adb('exec-out', 'uiautomator', 'dump', '/dev/tty').catch(() => '')
  return [...xml.matchAll(/<node ([^>]*?)\/?>/g)].map(([, attrs]) => Object.fromEntries([...attrs.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, k, v]) => [k, decode(v)])))
}
async function waitFor(test, what, timeout = 20000) {
  let nodes = []
  for (const end = Date.now() + timeout; Date.now() < end; await sleep(400)) {
    nodes = await screen()
    const hit = nodes.find(test)
    if (hit) return hit
    // An emulator on a busy host can stall the system UI; the dialog is the host's, not the app's, so wait on.
    const stalled = nodes.find((n) => n.text === "System UI isn't responding") && nodes.find((n) => n.text === 'Wait')
    if (stalled) await tap(stalled)
  }
  throw Error('Timed out waiting for ' + what + '. On screen: ' + nodes.map((n) => n.text).filter(Boolean).join(' | '))
}
const withText = (text) => (n) => n.text === text
// Consent buttons are verbs now; the positive one is always the dialog's first button.
const isYes = (n) => n['resource-id'] === 'android:id/button1'
const withBack = (n) => n['content-desc'] === 'Back'
const containing = (text) => (n) => n.text?.includes(text)
const dialogTitled = (text) => (n) => n['resource-id'] === 'android:id/alertTitle' && n.text === text
const isNo = (n) => n['resource-id'] === 'android:id/button2'
// The Then row also names the next instruction, so the panel's own text is matched from its start.
const startsWith = (text) => (n) => n.text?.startsWith(text)
async function tap(node) {
  const [x1, y1, x2, y2] = node.bounds.match(/\d+/g).map(Number)
  await adb('shell', 'input', 'tap', String((x1 + x2) >> 1), String((y1 + y2) >> 1))
}
/** Put the keyboard away if it is up, so a control it covers can be tapped, not a key over it. */
async function keyboardDown() {
  if (!/mInputShown=true/.test(await adb('shell', 'dumpsys', 'input_method'))) return
  await adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
  for (let i = 0; i < 10 && /mInputShown=true/.test(await adb('shell', 'dumpsys', 'input_method')); i++) await sleep(200)
}
/** Scroll the screen up until [test] is on it. */
async function scrolled(test, what) {
  for (let i = 0; i < 8; i++) {
    const hit = (await screen()).find(test)
    if (hit) return hit
    await adb('shell', 'input', 'swipe', '540', '1500', '540', '700', '300')
  }
  return waitFor(test, what, 3000)
}
// The saved route's file in the app's private no-backup folder, read as the app itself, or null.
const savedFile = () => adb('shell', 'run-as', PACKAGE, 'cat', 'no_backup/saved-journey.json').then((t) => t, () => null)
const listed = (dir) => adb('shell', 'run-as', PACKAGE, 'ls', dir).then((t) => t.trim().split(/\s+/).filter(Boolean), () => [])
const service_calls = () => calls.filter((c) => c.path.startsWith('/rendezvous/'))
// The app's location requests, from the location service's event log: the
// ones still open, keyed by provider and listener, and every provider it
// used. Events are matched by this install's uid, which no earlier install
// shares, so the device clock is not needed.
let uid = ''
/** The title and text of the app's guidance notification, or null when none is shown. */
async function notified() {
  const records = (await adb('shell', 'dumpsys', 'notification', '--noredact')).split('NotificationRecord(')
  const ours = records.find((r) => r.includes('pkg=' + PACKAGE) && r.includes('android.title='))
  if (!ours) return null
  const field = (name) => ours.match(new RegExp('android\\.' + name + '=String \\((.*)\\)'))?.[1] ?? ''
  return field('title') + ' · ' + field('text')
}

async function registrations() {
  const events = (await adb('shell', 'dumpsys', 'location'))
    .split('\n')
    .map((l) => l.trim().match(/^\S+ \S+: (\w+) provider ([+-])registration (\d+)\/([\w.]+)\/(\w+)/))
    .filter((m) => m && m[3] === uid && m[4] === PACKAGE)
  const open = new Set()
  const providers = new Set()
  for (const [, provider, sign, , , listener] of events) {
    providers.add(provider)
    if (sign === '+') open.add(provider + '/' + listener)
    else open.delete(provider + '/' + listener)
  }
  return { open: [...open], providers: [...providers], events: events.length }
}
const port = String(server.address().port)

// A screenshot of each stage, for reading the layout; kept in the build folder.
const shots = join(out, 'screens')
mkdirSync(shots, { recursive: true })
const shot = async (name) =>
  writeFileSync(join(shots, name + '.png'), (await exec(join(sdk, 'platform-tools/adb'), ['-s', process.env.ANDROID_SERIAL, 'exec-out', 'screencap', '-p'], { encoding: 'buffer', maxBuffer: 64 << 20 })).stdout)
const results = []
const pass = (text) => (results.push(text), console.log('  ok  ' + text))
// An emulator only, and its settings as they were before.
if ((await adb('shell', 'getprop', 'ro.kernel.qemu')).trim() !== '1' && (await adb('shell', 'getprop', 'ro.boot.qemu')).trim() !== '1')
  throw Error(process.env.ANDROID_SERIAL + ' is not an emulator; the check runs only on one')
const wasNight = (await adb('shell', 'cmd', 'uimode', 'night')).trim().replace(/^Night mode: /, '')
// The network as it was before the offline step, put back after it (null when not offline).
let airplane = null
const online = async ({ wifi, data }) => {
  await adb('shell', 'cmd', 'connectivity', 'airplane-mode', 'disable')
  if (wifi !== '0') await adb('shell', 'svc', 'wifi', 'enable')
  if (data !== '0') await adb('shell', 'svc', 'data', 'enable')
}
const wasLocation = (await adb('shell', 'cmd', 'location', 'is-location-enabled')).trim()
const night = async (on) => {
  await adb('shell', 'cmd', 'uimode', 'night', on ? 'yes' : 'no')
  await sleep(1500)
}
// ---------- Design gallery (--gallery) ----------
// Every state is built by the app itself from fixture bytes given to the real
// core (Gallery.kt), then photographed in each shape. Settings the walk
// changes are read first and put back, whatever happens.
async function runGallery() {
  const calling = calls.length
  const dir = join(out, 'gallery')
  mkdirSync(dir, { recursive: true })
  const states = (process.env.GALLERY_STATES ?? 'plan,plan-matches,plan-places,plan-error,plan-saved,plan-offline-saved,consent-route,consent-follow,consent-postcode,consent-location,consent-reroute,consent-walk,consent-save,consent-traffic,consent-lists,picker-wide,picker-ready,routes-1,routes-2,routes-3,routes-gap,routes-walks,routes-traffic,routes-traffic-stale,routes-saved,delete-confirm,guide-waiting,guide-following,guide-then,guide-roundabout,guide-lanes,guide-uncertain,guide-away,guide-rerouting,guide-rerouted,guide-arrived,guide-arrived-gap,guide-first-walk-end,guide-road-end,privacy,plan-stops,plan-stops-full,plan-stops-error,consent-stops,plan-stops-finding,plan-stops-failed,plan-stops-cancelled,routes-stops,routes-stops-leg,routes-stops-traffic,routes-stops-traffic-leg,routes-stops-leg-walk,consent-walk-stop,routes-stops-stopped,consent-save-stops,plan-saved-stops,routes-saved-stops,delete-confirm-stops,guide-stop-leg,guide-stop-end,guide-stop-end-gap,guide-stop-end-gap-long,guide-trip-arrived,consent-reroute-stop,plan-no-service,plan-no-service-find,plan-no-service-saved,plan-no-service-postcode,plan-postcode-not-offered,plan-key-refused,service-none,service-form,service-form-error,service-form-address,service-clipboard,service-connected,service-partial,service-stale,service-long,service-tested,service-test-failed,service-change,forget-confirm,consent-connect,consent-connect-replace,consent-traffic-wales,routes-no-traffic,privacy-no-service,plan-no-service-moved,routes-saved-no-service,guide-away-no-service,routes-traffic-wales,service-form-keyboard').split(',')
  const devices = (process.env.GALLERY_DEVICES ?? 'phone,tablet').split(',')
  const scales = (process.env.GALLERY_SCALES ?? '1.0,2.0').split(',')
  const modes = (process.env.GALLERY_MODES ?? 'light,dark').split(',')
  const orients = (process.env.GALLERY_ORIENTS ?? 'portrait,landscape').split(',')
  const setting = async (ns, key) => (await adb('shell', 'settings', 'get', ns, key)).trim()
  const was = { scale: await setting('system', 'font_scale'), accel: await setting('system', 'accelerometer_rotation'), rotation: await setting('system', 'user_rotation') }
  const density = Number((await adb('shell', 'wm', 'density')).match(/(?:Override|Physical) density: (\d+)/g).at(-1).match(/\d+/)[0])
  const targets = []
  const covered = []
  const clipped = []
  let shape = [0, 0]
  const written = []
  // The navigation bar's frame in pixels, read once per shape from the window manager.
  const bars = new Map()
  const barFrame = async (key) => {
    if (!bars.has(key)) {
      const text = await adb('shell', 'dumpsys', 'window')
      const m = text.match(/type=(?:ITYPE_)?navigationBars[^\n]*?frame=\[(\d+),(\d+)\]\[(\d+),(\d+)\]/)
      bars.set(key, m ? m.slice(1).map(Number) : null)
    }
    return bars.get(key)
  }
  const png = async (name) => {
    const bytes = (await exec(join(sdk, 'platform-tools/adb'), ['-s', process.env.ANDROID_SERIAL, 'exec-out', 'screencap', '-p'], { encoding: 'buffer', maxBuffer: 64 << 20 })).stdout
    // The shot must be the shape its name says: a tall "landscape" shot is a fault in the walk.
    const wide = bytes.readUInt32BE(16) > bytes.readUInt32BE(20)
    const wanted = name.includes('-landscape-')
    if (!name.endsWith('-rtl') && wide !== wanted) throw Error(name + ' is ' + bytes.readUInt32BE(16) + 'x' + bytes.readUInt32BE(20) + ' but is labelled ' + (wanted ? 'landscape' : 'portrait'))
    shape = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)]
    writeFileSync(join(dir, name + '.png'), bytes)
    written.push(name + '.png')
  }
  const open = async (state) => {
    await adb('shell', 'am', 'force-stop', PACKAGE)
    await adb('logcat', '-c')
    await adb('shell', 'am', 'start', '-W', '-n', PACKAGE + '/dev.forgesworn.navigation.app.MainActivity', '--es', 'gallery', state)
    await sleep(1800)
    // A street map state is shot once its roads have been drawn; the fallback states are shot as they stand.
    if (/street-map|map-heading-up|map-north-up/.test(state)) {
      let drawn = false
      for (const end = Date.now() + 25000; !drawn && Date.now() < end; await sleep(500)) drawn = /"seen":true/.test(await adb('logcat', '-d', '-s', 'NavMap:I'))
      if (!drawn) throw Error('The street map was not drawn in ' + state)
      await sleep(600)
    }
    // A cold start opens the place lists before the first search shows.
    if (state === 'plan-places') await waitFor(withText('Cardiff Castle'), 'the place matches')
    // The picker reads the town names before it opens.
    if (state.startsWith('picker-')) await waitFor((n) => /^Choose the (destination|start)$/.test(n.text ?? ''), 'the map picker')
    // A trip being found settles through the worker; its status sits below the form, so the lists scroll down to it.
    if (/^(plan-stops-(finding|failed|cancelled)|routes-stops-traffic(-leg)?)$/.test(state)) {
      await sleep(1800)
      for (const n of (await screen()).filter((n) => n.scrollable === 'true' && n.bounds)) {
        const [x1, y1, x2, y2] = n.bounds.match(/\d+/g).map(Number)
        // Well inside the list: a swipe from its foot starts in the gesture bar on an edge-to-edge screen, which goes home.
        const from = Math.round(y1 + (y2 - y1) * 0.7)
        const to = Math.round(y1 + (y2 - y1) * 0.25)
        for (let i = 0; i < 3; i++) await adb('shell', 'input', 'swipe', String((x1 + x2) >> 1), String(from), String((x1 + x2) >> 1), String(to), '250')
      }
    }
    if (state === 'guide-lanes') await waitFor((n) => /^Lanes? [\d–, ]+ of \d+$/.test(n.text ?? ''), 'the lane diagram')
  }
  try {
    await adb('shell', 'settings', 'put', 'system', 'accelerometer_rotation', '0')
    for (const device of devices) {
      if (device === 'tablet') {
        // The display's natural orientation is portrait, so rotation 1 is the wide one.
        await adb('shell', 'wm', 'size', '1600x2560')
        await adb('shell', 'wm', 'density', '320')
      }
      for (const orient of orients) {
        await adb('shell', 'settings', 'put', 'system', 'user_rotation', orient === 'landscape' ? '1' : '0')
        for (const scale of scales) {
          await adb('shell', 'settings', 'put', 'system', 'font_scale', scale)
          for (const mode of modes) {
            await night(mode === 'dark')
            for (const state of states) {
              await open(state)
              await png(`${state}-${orient}-${mode}-${scale}-${device}`)
              // Targets: no clickable node under 48 dp, in any state (measured once per shape),
              // and none under the navigation bar. Guidance nodes are also kept for the contrast script.
              const keep = device === 'phone' && scale === '1.0' && state.startsWith('guide-')
              if (mode === 'light' || keep) {
                const dpi = device === 'tablet' ? 320 : density
                const all = await screen()
                const nodes = all.filter((n) => !n.package || n.package === PACKAGE)
                // The keyboard's top edge, when one is up: a control it cuts is scrolled, not undersized.
                const imeTop = Math.min(Infinity, ...all.filter((n) => /inputmethod|latin/i.test(n.package ?? '') && n.bounds).map((n) => Number(n.bounds.match(/\d+/g)[1])))
                const lists = nodes.filter((n) => n.scrollable === 'true' && n.bounds).map((n) => n.bounds.match(/\d+/g).map(Number))
                const frame = await barFrame(device + orient)
                if (keep) writeFileSync(join(dir, `${state}-${orient}-${mode}-${scale}-${device}.nodes.json`), JSON.stringify(nodes))
                for (const n of nodes) {
                  if (n.clickable !== 'true' || !n.bounds) continue
                  const [x1, y1, x2, y2] = n.bounds.match(/\d+/g).map(Number)
                  const w = ((x2 - x1) * 160) / dpi
                  const h = ((y2 - y1) * 160) / dpi
                  const what = `${state} ${orient} ${device}: ${n.class} "${n.text || n['content-desc']}"`
                  // Cut by the screen's edge, the keyboard or the edge of a scrolling list: part of a control in view.
                  const cut = y1 <= 0 || x1 <= 0 || y2 >= shape[1] || x2 >= shape[0] || Math.abs(y2 - imeTop) <= 2 ||
                    lists.some(([lx1, ly1, lx2, ly2]) => x1 >= lx1 && x2 <= lx2 && y1 >= ly1 && y2 <= ly2 && (y1 - ly1 <= 2 || ly2 - y2 <= 2))
                  if (scale === '1.0' && (w < 47.5 || h < 47.5)) (cut ? clipped : targets).push(`${what} ${w.toFixed(0)}x${h.toFixed(0)} dp`)
                  // Only controls pinned in place must clear the navigation bar; a list scrolls clear of it.
                  const pinned = /^(Start( .+)?|Stop|Done|Save for offline)$/.test(n.text ?? '') || n['content-desc'] === 'Back' || /android:id\/button\d/.test(n['resource-id'] ?? '')
                  if (pinned && frame && Math.min(x2, frame[2]) > Math.max(x1, frame[0]) && Math.min(y2, frame[3]) > Math.max(y1, frame[1]))
                    covered.push(`${state} ${orient} ${mode} ${scale} ${device}: ${n.class} "${n.text || n['content-desc']}" ${n.bounds} meets the navigation bar [${frame}]`)
                }
              }
            }
          }
        }
      }
      if (device === 'tablet') {
        await adb('shell', 'wm', 'size', 'reset')
        await adb('shell', 'wm', 'density', 'reset')
      }
    }
    // A right-to-left locale, set for this app only: the glyph must still point right.
    await adb('shell', 'settings', 'put', 'system', 'user_rotation', '0')
    await adb('shell', 'settings', 'put', 'system', 'font_scale', '1.0')
    await night(false)
    await adb('shell', 'cmd', 'locale', 'set-app-locales', PACKAGE, '--locales', 'ar').catch(() => {})
    await open('guide-following')
    await png('guide-following-portrait-light-1.0-phone-rtl')
  } finally {
    await adb('shell', 'cmd', 'locale', 'set-app-locales', PACKAGE, '--locales', '').catch(() => {})
    await adb('shell', 'wm', 'size', 'reset').catch(() => {})
    await adb('shell', 'wm', 'density', 'reset').catch(() => {})
    await adb('shell', 'settings', 'put', 'system', 'font_scale', was.scale === 'null' ? '1.0' : was.scale).catch(() => {})
    await adb('shell', 'settings', 'put', 'system', 'user_rotation', was.rotation === 'null' ? '0' : was.rotation).catch(() => {})
    await adb('shell', 'settings', 'put', 'system', 'accelerometer_rotation', was.accel === 'null' ? '1' : was.accel).catch(() => {})
  }
  writeFileSync(join(dir, 'navbar.txt'), covered.length ? covered.join('\n') + '\n' : 'No clickable node meets the navigation bar in any shot checked (' + [...bars].map(([k, f]) => k + ' ' + (f ? '[' + f + ']' : 'no frame found')).join(', ') + ').\n')
  writeFileSync(join(dir, 'targets.txt'), (targets.length ? targets.join('\n') + '\n' : 'No clickable node under 48 dp in any state.\n') + (clipped.length ? '\nCut by the screen edge, the keyboard or the edge of a scrolling list (not undersized; ' + clipped.length + '):\n' + clipped.join('\n') + '\n' : ''))
  console.log('Gallery: ' + written.length + ' screenshots in ' + dir.replace(here, 'navigation/') + '; ' + (targets.length ? targets.length + ' targets under 48 dp (see targets.txt)' : 'every target is 48 dp or more') + '; ' + (covered.length ? covered.length + ' controls meet the navigation bar (see navbar.txt)' : 'no control meets the navigation bar'))
  // The guidance colours, read back from this run's pixels; a pair under 7:1 fails the run.
  if (written.some((f) => f.startsWith('guide-') && existsSync(join(dir, f.replace(/\.png$/, '.nodes.json'))))) {
    writeFileSync(join(out, 'gallery-shots.txt'), written.join('\n') + '\n')
    execFileSync('node', [join(here, 'scripts', 'contrast-guidance.mjs'), 'android', dir, join(dir, 'contrast-guidance.txt'), join(out, 'gallery-shots.txt')], { stdio: 'inherit' })
  }
  for (const file of written) console.log('  ' + file)
  assert.deepEqual(targets, [], 'Every control is 48 dp or more (see targets.txt)')
  assert.deepEqual(covered, [], 'No pinned control meets the navigation bar (see navbar.txt)')
  assert.equal(calls.length, calling, 'The gallery sent nothing to the service')
}

try {
  await adb('reverse', 'tcp:' + port, 'tcp:' + port)
  await adb('uninstall', PACKAGE).catch(() => {})
  await adb('install', '-t', apk)
  await adb('shell', 'cmd', 'location', 'set-location-enabled', 'true').catch(() => {})
  uid = (await adb('shell', 'cmd', 'package', 'list', 'packages', '-U', PACKAGE)).match(/uid:(\d+)/)?.[1] ?? ''
  assert.match(uid, /^\d+$/, 'The installed app has a uid')
  await adb('shell', 'am', 'start', '-W', '-n', PACKAGE + '/dev.forgesworn.navigation.app.MainActivity')

  // Launch: our screen, no permission prompt, no request, no location granted.
  // A shade left open by an earlier run would hide it.
  await adb('shell', 'cmd', 'statusbar', 'collapse')
  const nodes = await waitFor(withText('Find routes'), 'the plan screen').then(() => screen())
  assert.ok(nodes.every((n) => !n.package || n.package === PACKAGE), 'Only the app is on screen at launch, with no permission prompt')
  assert.equal(calls.length, 0, 'Nothing is requested at launch')
  assert.match(await adb('shell', 'dumpsys', 'package', PACKAGE), /ACCESS_FINE_LOCATION: granted=false/)
  assert.equal((await registrations()).events, 0, 'No location request at launch')
  await shot('1-plan')
  pass('launch shows the plan screen with no request and no location prompt')

  // Destination and start, typed as coordinates and chosen from the matches.
  // Fields move as matches appear, so each is found afresh before it is tapped.
  const field = async (i) => (await screen()).filter((n) => n.class === 'android.widget.EditText')[i]
  const clear = async (i) => {
    await tap(await field(i))
    await adb('shell', 'input', 'keyevent', 'KEYCODE_MOVE_END', ...Array(40).fill('67'))
  }
  // Landmarks and town-centre streets come from lists in the app: typing sends nothing.
  await tap(await field(0))
  await adb('shell', 'input', 'text', 'British%sMuseum')
  await tap(await waitFor(containing('museum · near'), 'the landmark match'))
  await waitFor((n) => n.class === 'android.widget.EditText' && n.text === 'British Museum · Main entrance', 'the main entrance, chosen and named')
  await clear(0)
  await adb('shell', 'input', 'text', 'Queen%sStreet,%sCardiff')
  await waitFor(withText('Places © OpenStreetMap contributors'), 'the credit under local matches')
  await shot('1-search')
  await tap(await waitFor(containing('Street pin'), 'the street match'))
  await waitFor((n) => n.class === 'android.widget.EditText' && n.text === 'Queen Street, Cardiff', 'the chosen street')
  await clear(0)
  await adb('shell', 'input', 'text', 'Senedd%sCymru%sQuayside')
  await waitFor(containing('Not in the built-in lists'), 'the empty state')
  await clear(0)
  assert.equal(calls.length, 0, 'Searching landmarks and streets sends nothing')
  pass('landmarks and town-centre streets are matched on the device, with a main entrance and a credit')

  await tap(await field(0))
  await adb('shell', 'input', 'text', `${senedd.lat},${senedd.lon}`)
  await tap(await waitFor(containing('Typed coordinates'), 'the destination match'))
  await waitFor((n) => n.class === 'android.widget.EditText' && n.text === '51.46430, -3.16310', 'the chosen destination')
  await tap(await field(1))
  await adb('shell', 'input', 'text', `${castle.lat},${castle.lon}`)
  await tap(await waitFor(containing('Typed coordinates'), 'the start match'))
  pass('typed coordinates are matched on the device')

  // Routes are asked for only after consent.
  await keyboardDown()
  await tap(await waitFor(withText('Find routes'), 'Find routes'))
  await waitFor(withText('Find routes online'), 'the route consent')
  await shot('2-consent')
  assert.equal(service_calls().length, 0, 'Nothing is sent before consent')
  await tap(await waitFor(isYes, 'Continue'))
  // Rebuild the screen while the answer is on its way: the routes must still arrive.
  // Find routes stays disabled while the request is out; the status line may be below the fold.
  const waiting = (n) => n.text === 'Finding routes…' && n.enabled === 'false'
  await waitFor(waiting, 'the request in progress')
  await night(true)
  await waitFor(waiting, 'the request still in progress on the rebuilt screen')
  release()
  await waitFor(containing('Routes to '), 'the routes on the rebuilt screen')
  await shot('3-routes-dark')
  await night(false)
  await waitFor(containing('Routes to '), 'the routes screen')
  const sent = service_calls()
  assert.equal(sent.length, 1, 'One route request')
  assert.equal(sent[0].path, '/rendezvous/api/route')
  const body = JSON.parse(sent[0].body)
  assert.deepEqual(body.locations, [{ lat: castle.lat, lon: castle.lon }, { lat: senedd.lat, lon: senedd.lon }], 'Only the two points are sent')
  // Every header, pinned: none may vary with the device, its language or its user.
  const { host, 'content-length': length, ...headers } = sent[0].headers
  assert.deepEqual(headers, {
    'user-agent': 'Navigate',
    authorization: 'Bearer ' + fixtureKey,
    'content-type': 'application/json',
    connection: 'Keep-Alive',
    'accept-encoding': 'gzip',
  }, 'Only fixed headers are sent')
  assert.equal(Number(length), Buffer.byteLength(sent[0].body))
  const options = (await screen()).filter((n) => n.checkable === 'true' && /^\d+ min, /.test(n.text ?? ''))
  assert.equal(options.length, 2, 'Both routes are offered, one node each')
  assert.equal(options.filter((n) => n.checked === 'true').length, 1, 'Exactly one is checked')
  assert.equal(options[0].class, 'android.widget.RadioButton')
  await shot('3-routes')
  pass('the routes arrive on a screen rebuilt while they were requested, in light and dark')
  pass('one route request after consent, carrying only the two points, and every header is a fixed value')

  // Traffic reports: asked once a visit. Refusing sends nothing. After consent, exactly the two
  // shared files are fetched, with no body and fixed headers; chips appear on the covered cards and
  // the chosen route's reports are listed. Reports never change a time, an order or a reason.
  const cards = async () => (await screen()).filter((n) => n.checkable === 'true' && /^\d+ min, /.test(n.text ?? '')).map((n) => n.text)
  const toTop = async () => {
    for (let i = 0; i < 3; i++) await adb('shell', 'input', 'swipe', '540', '1000', '540', '2100', '300')
  }
  const plain = await cards()
  const beforeTraffic = calls.length
  await tap(await scrolled(withText('Check traffic reports'), 'Check traffic reports'))
  await waitFor(dialogTitled('Check traffic reports'), 'the traffic consent')
  await shot('3-consent-traffic')
  await tap(await waitFor(isNo, 'Not now'))
  await scrolled(withText('Not checked. Routes are compared without reports.'), 'the refusal note')
  await sleep(800)
  assert.equal(calls.length, beforeTraffic, 'Refusing the traffic check sends nothing')
  await tap(await scrolled(withText('Check traffic reports'), 'Check traffic reports, again'))
  await waitFor(dialogTitled('Check traffic reports'), 'the traffic consent, asked again after a refusal')
  assert.equal(calls.length, beforeTraffic, 'Nothing is sent while the question is open')
  await tap(await waitFor(isYes, 'Check reports'))
  await toTop()
  await waitFor((n) => n.checkable === 'true' && /1 report nearby$/.test(n.text ?? ''), 'the traffic chip on the first route')
  await waitFor((n) => n.checkable === 'true' && /No reports nearby$/.test(n.text ?? ''), 'the traffic chip on the second route')
  const traffic = calls.slice(beforeTraffic)
  assert.deepEqual(traffic.map((c) => c.path).sort(), ['/rendezvous/traffic/scotland-v1.json', '/rendezvous/traffic/wales-v1.json'], 'Exactly the two shared files')
  for (const c of traffic) {
    assert.equal(c.method, 'GET')
    assert.equal(c.body, '', 'No body')
    const { host: h, ...fixed } = c.headers
    assert.deepEqual(fixed, { 'user-agent': 'Navigate', authorization: 'Bearer ' + fixtureKey, connection: 'Keep-Alive', 'accept-encoding': 'gzip' }, 'Only fixed headers are sent')
  }
  const tagged = await cards()
  tagged.forEach((text, i) => assert.ok(text.startsWith(plain[i] + ', '), 'A report changes no time, order or reason: ' + text))
  assert.match(tagged[0], /, 1 report nearby$/)
  assert.match(tagged[1], /, No reports nearby$/)
  await scrolled(containing('Bute Street: lane closed for resurfacing'), "the chosen route's report")
  await scrolled((n) => /^Roadworks · [\d.]+ k?m along/.test(n.text ?? ''), 'its label and distance along')
  await shot('3-routes-traffic')
  await toTop()
  // Checking again in the same visit asks nothing; the second route lists no reports.
  await tap(await scrolled(withText('Check again'), 'Check again'))
  await toTop()
  await waitFor((n) => n.checkable === 'true' && /1 report nearby$/.test(n.text ?? ''), 'the chips after checking again')
  assert.ok(!(await screen()).some((n) => n['resource-id'] === 'android:id/alertTitle'), 'Asked once a visit')
  assert.equal(calls.length, beforeTraffic + 4, 'Four traffic requests in all, and nothing else')
  pass('traffic: refusing sends nothing; after consent exactly the two shared files are fetched, with no body and fixed headers; chips and the chosen route reports appear, and no time, order or reason changes')

  // Saving is asked about every time. Refusing writes nothing and sends nothing;
  // a save lands in the app's no-backup folder, and saving again says what it replaces.
  // The destination was typed as coordinates, so that is its name.
  const dest = '51.46430, -3.16310'
  const beforeSave = calls.length
  await tap(await waitFor(withText('Save for offline'), 'Save for offline'))
  await waitFor(dialogTitled('Save for offline use'), 'the save consent')
  assert.ok(!(await screen()).some(withText('Replaces')), 'Nothing is replaced when nothing is saved')
  await shot('3-consent-save')
  await tap(await waitFor(isNo, 'Not now'))
  await sleep(800)
  assert.equal(await savedFile(), null, 'Refusing the save writes nothing')
  assert.deepEqual(await listed('no_backup'), [], 'No file at all in the no-backup folder')
  assert.equal(calls.length, beforeSave, 'Refusing the save sends nothing')
  await tap(await waitFor(withText('Save for offline'), 'Save for offline, again'))
  await waitFor(dialogTitled('Save for offline use'), 'the save consent, asked again')
  assert.equal(await savedFile(), null, 'Nothing is written while the question is open')
  await tap(await waitFor(isYes, 'Save'))
  await waitFor(containing('Saved on this device. Open it from the start screen'), 'the saved status')
  const file = await savedFile()
  assert.ok(file, 'The saved route is in the no-backup folder, and only there')
  const kept = JSON.parse(file)
  assert.equal(JSON.parse(kept.journey).name, `${dest}`, 'The file holds the chosen route, with its name')
  assert.ok(Number.isFinite(kept.savedAt))
  assert.deepEqual(await listed('no_backup'), ['saved-journey.json'], 'The route is in the no-backup folder, and only it')
  assert.ok(!(await listed('files')).includes('saved-journey.json'), 'Not in the backed-up files folder')
  assert.equal(calls.length, beforeSave, 'Saving sends nothing')
  await tap(await waitFor(withText('Save for offline'), 'Save for offline, a third time'))
  await waitFor(dialogTitled('Save for offline use'), 'the save consent, asked every time')
  await waitFor(withText('Replaces'), 'the Replaces fact')
  await waitFor(withText(`Your saved route to ${dest}`), 'what it replaces')
  await shot('3-consent-save-replaces')
  await tap(await waitFor(isNo, 'Not now, keeping the saved route'))
  pass('saving asks every time; refusing writes and sends nothing; the file lands in no_backup; a second save names what it replaces')

  // Guidance asks for consent, then for location, and follows the drive.
  await tap(await waitFor(withText('Start'), 'Start'))
  await waitFor(withText('Follow with your location'), 'the guidance consent')
  await tap(await waitFor(isYes, 'Continue'))
  await tap(await waitFor((n) => /permission_allow_foreground_only_button|permission_allow_one_time_button/.test(n['resource-id'] ?? ''), 'the location permission prompt'))
  // Refuse notifications this time: guidance must then pause out of sight.
  await tap(await waitFor((n) => /permission_deny_button$/.test(n['resource-id'] ?? ''), 'the notification permission prompt'))
  await waitFor(containing('Waiting for your position'), 'the guidance screen')
  const track = prepareTrack(bayDrives().paths[0])
  const fix = async ([lat, lon]) => {
    await adb('emu', 'geo', 'fix', String(lon), String(lat))
    await sleep(1100)
  }
  // The first turn is about 270 m along; then the roundabout.
  for (let m = 0; m <= 150; m += 30) await fix(track.pointAt(m))
  // Lanes for the first junction, read at once (a cue lasts 5 s from its position), as one image to TalkBack.
  const atLanes = await screen()
  assert.ok(atLanes.some(withText('Lanes 2–3 of 3')), 'The lanes for the first junction')
  assert.ok(atLanes.some((n) => n['content-desc'] === 'From left to right. Lane 1 outside route straight. Lane 2 preferred right. Lane 3 preferred right'), 'The lane diagram is read as one image')
  assert.ok(!atLanes.some((n) => /^In \d/.test(n.text ?? '')), "These lanes are at the turn, so the turn's own distance says when")
  await shot('4-guidance')
  await waitFor(startsWith('Turn right onto Westgate Street'), 'the turn onto Westgate Street')
  await waitFor((n) => /^\d+ m$/.test(n.text ?? ''), 'the distance to the turn')
  await waitFor(containing(' left'), 'the remaining distance')
  // A diagram lasts 5 s from its position. The emulator's GPS may repeat its last fix every
  // second while an app listens, so first see whether positions are still arriving.
  const gpsFix = async () => ((await adb('shell', 'dumpsys', 'location')).match(/last location=Location\[gps[^\n]*/) ?? [''])[0]
  const fixBefore = await gpsFix()
  await sleep(2500)
  const repeating = fixBefore !== '' && (await gpsFix()) !== fixBefore
  if (repeating) {
    assert.ok((await screen()).some(withText('Lanes 2–3 of 3')), 'With positions still arriving the lane diagram stays')
    console.log('  note  the emulator repeats its last position, so the 5 s lane expiry is not exercised here')
  } else {
    let lanesGone = false
    for (const end = Date.now() + 9000; !lanesGone && Date.now() < end; await sleep(400)) lanesGone = !(await screen()).some(withText('Lanes 2–3 of 3'))
    assert.ok(lanesGone, 'The lane diagram goes 5 s after the last position')
  }
  // Rebuilding the screen mid-guidance must neither lose the guidance nor
  // leave location tied to the old screen.
  await night(true)
  await waitFor(startsWith('Turn right onto Westgate Street'), 'the guidance after switching to dark mode')
  await shot('4-guidance-dark')
  for (let m = 180; m <= 330; m += 30) await fix(track.pointAt(m))
  await waitFor(startsWith('Enter the roundabout'), 'the roundabout on the rebuilt screen')
  assert.ok(!(await screen()).some(withText('Lanes 2–3 of 3')), 'Past the junction the lane diagram goes')
  await night(false)
  await waitFor(startsWith('Enter the roundabout'), 'the guidance after switching back')
  const following = await registrations()
  assert.deepEqual(following.providers, ['gps'], 'Satellite positioning only')
  assert.equal(following.open.length, 1, 'One location request while following, across screen rebuilds')
  pass('guidance follows positions and names the next turn and its lanes, through screen rebuilds')
  // Without notifications, leaving the app pauses location; returning resumes it.
  await adb('shell', 'input', 'keyevent', 'KEYCODE_HOME')
  await sleep(1500)
  assert.deepEqual((await registrations()).open, [], 'No location out of sight without the notification')
  assert.equal(await notified(), null, 'No notification without permission')
  await adb('shell', 'am', 'start', '-W', '-n', PACKAGE + '/dev.forgesworn.navigation.app.MainActivity')
  await waitFor(startsWith('Enter the roundabout'), 'the guidance on returning')
  assert.equal((await registrations()).open.length, 1, 'Location resumes on returning')
  pass('without notifications, leaving the app pauses location, and returning resumes guidance')
  // Paused guidance does not outlive a long absence (8 seconds in the check's
  // build): it ends, rather than taking location again, and consent is asked afresh.
  await adb('shell', 'input', 'keyevent', 'KEYCODE_HOME')
  await sleep(9500)
  await adb('shell', 'am', 'start', '-W', '-n', PACKAGE + '/dev.forgesworn.navigation.app.MainActivity')
  await waitFor(containing('Guidance ended after a long time away'), 'paused guidance ending after a long absence')
  assert.deepEqual((await registrations()).open, [], 'No location after a long absence')
  await tap(await waitFor(withText('Start'), 'Start after the absence'))
  await tap(await waitFor(isYes, 'Continue, asked again'))
  await waitFor(withText('Stop'), 'guidance again')
  assert.equal((await registrations()).open.length, 1, 'Following again')
  pass('paused guidance ends after a long absence, and consent is asked again')

  // Off route, a new route is offered and asked about every time. Refusing
  // sends nothing; a failure keeps guidance and location running; the answer
  // replaces the route, starting from the last position.
  const before = calls.length
  const [lat0, lon0] = track.pointAt(420)
  const away = Array.from({ length: 6 }, (_, k) => [lat0, lon0 + (250 + k * 10) / 69000])
  for (const p of away) await fix(p)
  await waitFor(withText('Off route'), 'off route')
  const offer = withText('New route from here')
  await tap(await waitFor(offer, 'the new-route button'))
  await waitFor(dialogTitled('New route from here'), 'the new-route consent')
  await tap(await waitFor(isNo, 'Not now'))
  await sleep(1000)
  assert.equal(calls.length, before, 'Following, going off route and refusing a new route send nothing')
  reroutes.fail = true
  await tap(await waitFor(offer, 'the new-route button again'))
  await waitFor(dialogTitled('New route from here'), 'the new-route consent, asked again')
  await tap(await waitFor(isYes, 'Find new route'))
  await waitFor(containing(' had a problem (503). Try again later.'), 'the failed new route, in the service error words')
  await fix(away.at(-1))
  await waitFor(containing(' had a problem (503). Try again later.'), 'the failure, still shown after the next position')
  assert.equal((await registrations()).open.length, 1, 'Location keeps running after a failed new route')
  reroutes.fail = false
  await tap(await waitFor(offer, 'the new-route button after the failure'))
  await waitFor(dialogTitled('New route from here'), 'the new-route consent, asked every time')
  await tap(await waitFor(isYes, 'Find new route again'))
  await waitFor(containing('New route ready'), 'the new route')
  await waitFor(startsWith('Head west to rejoin Bute Street'), "the new route's first instruction")
  assert.equal(calls.length, before + 2, 'Two new-route requests, both after consent')
  const asked = JSON.parse(calls.at(-1).body)
  assert.equal(asked.locations.length, 2)
  assert.deepEqual(Object.keys(asked.locations[0]).sort(), ['lat', 'lon'], 'The start carries only its two numbers')
  assert.ok(Math.abs(asked.locations[0].lat - away.at(-1)[0]) < 1e-5 && Math.abs(asked.locations[0].lon - away.at(-1)[1]) < 1e-5, 'The new route starts from the last position')
  const end = bayDrives().paths[0].at(-1)
  assert.ok(Math.abs(asked.locations[1].lat - end[0]) < 1e-6 && Math.abs(asked.locations[1].lon - end[1]) < 1e-6, "The new route ends at the route's end")
  assert.equal(asked.costing, 'auto', 'By the same mode')
  assert.equal(asked.alternates, undefined, 'One new route, with no alternatives asked for')
  assert.equal((await registrations()).open.length, 1, 'The same location request carries on')
  pass('off route, a new route is asked about every time; refusing sends nothing, and the new route starts from the last position')

  const fresh = prepareTrack(reroutes.made.path)
  for (let m = 0; m <= fresh.lengthMetres; m += 60) await fix(fresh.pointAt(m))
  for (let i = 0; i < 3; i++) await fix(reroutes.made.path.at(-1))
  await waitFor(withText('Arrived'), 'arrival')
  await waitFor(withText('Location stopped. This app did not send your position while you followed the route, except with a new route you asked for.'), 'the arrival line')
  await shot('5-arrived')
  await waitFor(containing('Location stopped'), 'location stopping on arrival')
  assert.deepEqual((await registrations()).open, [], 'The location request is removed on arrival')
  // A rebuild after arrival must not start location again.
  await night(true)
  await waitFor(withText('Arrived'), 'arrival after switching to dark mode')
  await night(false)
  await waitFor(withText('Arrived'), 'arrival after switching back')
  const after = await registrations()
  assert.deepEqual(after.open, [], 'No location request after arrival, through screen rebuilds')
  assert.deepEqual(after.providers, ['gps'], 'Satellite positioning only')
  pass('arrival stops location, and a screen rebuild does not start it again')

  // After arrival the button reads Done; it returns to the routes. Starting again
  // in the same visit asks nothing, and Stop then reads as before.
  assert.equal((await screen()).some(withText('Stop')), false, 'No Stop after arrival')
  await tap(await waitFor(withText('Done'), 'Done'))
  await waitFor(containing('You arrived. Location is off.'), 'the arrival message')
  await tap(await waitFor(withText('Start'), 'Start after Done'))
  await tap(await waitFor(withText('Stop'), 'Stop'))
  await waitFor(containing('Guidance stopped. Location is off.'), 'the stopped message')

  // With notifications allowed, guidance carries on out of sight, and the
  // notification follows the next turn.
  await adb('shell', 'pm', 'grant', PACKAGE, 'android.permission.POST_NOTIFICATIONS')
  await tap(await waitFor(withText('Start'), 'Start again'))
  await waitFor(withText('Stop'), 'guidance without asking again in the same visit')
  for (let m = 0; m <= 150; m += 30) await fix(track.pointAt(m))
  await waitFor(startsWith('Turn right onto Westgate Street'), 'guidance from the start again')
  await adb('shell', 'input', 'keyevent', 'KEYCODE_HOME')
  const leftAt = Date.now()
  await sleep(1500)
  assert.equal((await registrations()).open.length, 1, 'Location carries on out of sight')
  assert.match(await notified() ?? '', /Westgate Street/, 'The notification names the next turn')
  for (let m = 180; m <= 330; m += 30) await fix(track.pointAt(m))
  await sleep(1000)
  assert.match(await notified() ?? '', /Bute Street/, 'The notification follows the drive out of sight')
  pass('with notifications allowed, guidance carries on out of sight and the notification names the next turn')

  // Guiding out of sight is not an absence: past the idle limit (8 seconds in
  // the check's build), the notification opens guidance still running, with
  // no new consent.
  await sleep(Math.max(0, 9500 - (Date.now() - leftAt)))
  await adb('shell', 'cmd', 'statusbar', 'expand-notifications')
  await shot('6-notification')
  await tap(await waitFor((n) => n.package === 'com.android.systemui' && /Bute Street/.test(n.text ?? ''), 'the notification'))
  await waitFor(startsWith('Enter the roundabout'), 'guidance on opening the notification')
  assert.equal((await registrations()).open.length, 1, 'Still one location request')
  assert.ok(!(await screen()).some((n) => n.text === 'Follow with your location'), 'No consent asked again')
  pass('guiding out of sight past the idle limit is not an absence: the notification opens guidance still running')

  // Arrival out of sight ends location and takes the notification away.
  await adb('shell', 'input', 'keyevent', 'KEYCODE_HOME')
  await sleep(1000)
  for (let m = 360; m <= track.lengthMetres; m += 60) await fix(track.pointAt(m))
  for (let i = 0; i < 3; i++) await fix(bayDrives().paths[0].at(-1))
  await sleep(1500)
  assert.deepEqual((await registrations()).open, [], 'Arrival out of sight ends location')
  assert.equal(await notified(), null, 'Arrival takes the notification away')
  await adb('shell', 'am', 'start', '-W', '-n', PACKAGE + '/dev.forgesworn.navigation.app.MainActivity')
  await waitFor(withText('Arrived'), 'the arrival, on returning')
  pass('arrival out of sight ends location and takes the notification away')
  await tap(await waitFor(withText('Done'), 'Done after arriving out of sight'))

  // The notification's Stop ends guidance and location.
  await fix(track.pointAt(0))
  await tap(await waitFor(withText('Start'), 'Start once more'))
  await waitFor(withText('Stop'), 'guidance once more')
  await fix(track.pointAt(30))
  await adb('shell', 'input', 'keyevent', 'KEYCODE_HOME')
  await sleep(1500)
  assert.equal((await registrations()).open.length, 1, 'Following once more, out of sight')
  await adb('shell', 'cmd', 'statusbar', 'expand-notifications')
  // A silent notification below a system one shows collapsed: drag it open.
  const notificationStop = (n) => n.text?.toLowerCase() === 'stop' && n.clickable === 'true'
  await waitFor(containing('Arrive about'), 'the guidance notification')
  if (!(await screen()).some(notificationStop)) {
    const [x1, y1, x2, y2] = (await waitFor(containing('Arrive about'), 'the guidance notification')).bounds.match(/\d+/g).map(Number)
    const x = String((x1 + x2) >> 1)
    await adb('shell', 'input', 'swipe', x, String((y1 + y2) >> 1), x, String(y2 + 400), '400')
  }
  await tap(await waitFor(notificationStop, 'the notification Stop'))
  await sleep(1500)
  await adb('shell', 'cmd', 'statusbar', 'collapse')
  assert.deepEqual((await registrations()).open, [], 'Stop in the notification ends location')
  assert.equal(await notified(), null, 'The notification goes with guidance')
  pass('the notification Stop ends guidance and location')

  // A long absence starts a new visit, so consent is asked afresh. The
  // check's build counts 8 seconds as long, from when guidance ended.
  await sleep(9500)
  await adb('shell', 'am', 'start', '-W', '-n', PACKAGE + '/dev.forgesworn.navigation.app.MainActivity')
  await waitFor(containing('Guidance stopped. Location is off.'), 'the routes after the notification Stop')
  assert.deepEqual((await registrations()).open, [], 'No location after a long absence')
  await tap(await waitFor(withText('Start'), 'Start after the absence'))
  await waitFor(withText('Follow with your location'), 'consent asked again')
  await tap(await waitFor((n) => n.text?.toLowerCase() === 'not now', 'Not now'))
  await waitFor(containing('Location not used'), 'the refusal')
  assert.deepEqual((await registrations()).open, [], 'Refusing takes no location')
  pass('a long absence asks for consent again')

  // A start from the device's position is named with its time and refused
  // once old (10 seconds in the check's build), before anything is sent.
  await tap(await waitFor(withBack, 'Back'))
  await tap(await waitFor(withText('Use my location'), 'Use my location'))
  await tap(await waitFor(isYes, 'Continue for location'))
  await sleep(1000)
  await fix([castle.lat, castle.lon])
  await waitFor((n) => n.class === 'android.widget.EditText' && /^Your location at \d\d:\d\d$/.test(n.text ?? ''), 'the start from the device')
  assert.deepEqual((await registrations()).open, [], 'One position taken, then location stopped')
  await sleep(10_500)
  await keyboardDown()
  await tap(await waitFor(withText('Find routes'), 'Find routes with an old start'))
  await waitFor(containing('is out of date'), 'the old start refused')
  pass('a start from the device names its time and is refused once old')
  assert.deepEqual(service_calls().map((c) => c.path).sort(), [
    ...Array(2).fill('/rendezvous/traffic/scotland-v1.json'),
    ...Array(2).fill('/rendezvous/traffic/wales-v1.json'),
    ...Array(3).fill('/rendezvous/api/route'),
  ].sort(), 'Following sent nothing')
  assert.deepEqual(service_calls().filter((c) => c.path.includes('/traffic/')).map((c) => c.method + c.body), Array(4).fill('GET'), 'The report files were fetched with GET and no body')
  assert.deepEqual(calls.filter((c) => !c.path.startsWith('/rendezvous/')), [], 'No other request reached this machine')
  pass('following sent nothing; the only requests were the routes, the two new routes asked for, and the two shared report files twice')

  // Walks: a road route that starts 135 m from the start and ends 120 m short of the
  // destination. Each walk check is asked about every time and sends one request with
  // its two points; guidance then runs in stages, with location off between them.
  const bay = bayDrives().paths[0]
  const pin = [Number((bay.at(-1)[0] - 120 / 111_000).toFixed(5)), Number(bay.at(-1)[1].toFixed(5))]
  const walkStart = [51.4831, -3.1822]
  await clear(0)
  await adb('shell', 'input', 'text', pin.join(','))
  await tap(await waitFor(containing('Typed coordinates'), 'the destination past the road'))
  await clear(1)
  await adb('shell', 'input', 'text', walkStart.join(','))
  await tap(await waitFor(containing('Typed coordinates'), 'the start before the road'))
  await keyboardDown()
  await tap(await waitFor(withText('Find routes'), 'Find routes with gaps'))
  await tap(await waitFor(isYes, 'Find routes, asked again after the long absence'))
  await waitFor(containing('Routes to '), 'the routes with gaps')
  const beforeWalks = calls.length
  await tap(await scrolled(withText('Check the final walk'), 'the final walk offer'))
  await waitFor(dialogTitled('Check the final walk'), 'the final walk consent')
  await waitFor(withText('Where the road route ends and your destination, nothing else.'), 'what a walk check sends')
  await shot('3-consent-walk')
  await tap(await waitFor(isNo, 'Not now'))
  await sleep(1000)
  assert.equal(calls.length, beforeWalks, 'Refusing a walk check sends nothing')
  await tap(await scrolled(withText('Check the final walk'), 'the final walk offer again'))
  await waitFor(dialogTitled('Check the final walk'), 'the final walk consent, asked every time')
  await tap(await waitFor(isYes, 'Check walk'))
  // The Walking note, beside the button just tapped, names the walk once it is checked.
  await waitFor((n) => /^Final walk · \d+ m · \d+ min\. Check parking and access\.$/.test(n.text ?? ''), 'the final walk in the Walking note')
  await tap(await scrolled(withText('Check the first walk'), 'the first walk offer'))
  await waitFor(dialogTitled('Check the first walk'), 'the first walk consent')
  await tap(await waitFor(isYes, 'Check walk'))
  await waitFor((n) => /^First walk · \d+ m · \d+ min · Final walk · \d+ m · \d+ min\. Check parking and access\.$/.test(n.text ?? ''), 'both walks in the Walking note')
  await shot('3-routes-walks')
  assert.ok(!(await screen()).some((n) => /^Check the (first|final) walk$/.test(n.text ?? '')), 'A checked walk is not offered again')
  const checks = calls.slice(beforeWalks).map((c) => JSON.parse(c.body))
  assert.equal(checks.length, 2, 'One request for each consented check')
  const near = (a, b) => Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6
  const points = (body) => body.locations.map((l) => [l.lat, l.lon])
  assert.ok(near(points(checks[0])[0], bay.at(-1)) && near(points(checks[0])[1], pin), 'The final walk runs from the road end to the destination: ' + JSON.stringify(points(checks[0])))
  assert.ok(near(points(checks[1])[0], walkStart) && near(points(checks[1])[1], bay[0]), 'The first walk runs from the start to the road start: ' + JSON.stringify(points(checks[1])))
  for (const body of checks) {
    assert.equal(body.costing, 'pedestrian')
    assert.equal(body.alternates, undefined, 'A walk check asks for one route')
    assert.deepEqual(body.locations.map((l) => Object.keys(l).sort()), [['lat', 'lon'], ['lat', 'lon']], 'Each point carries only its two numbers')
  }
  pass('a walk check is asked about every time; refusing sends nothing, and each check sends one request with its two points')

  // Stage 1, the first walk: location starts on Start and stops at its end.
  await tap(await waitFor(withText('Start'), 'Start with walks'))
  await tap(await waitFor(isYes, 'Start guidance, asked again after the long absence'))
  await waitFor(containing('First walk ends about '), 'the first walk under way')
  const firstPath = walked[1]
  const firstTrack = prepareTrack(firstPath)
  for (let m = 0; m <= firstTrack.lengthMetres; m += 20) await fix(firstTrack.pointAt(m))
  for (let i = 0; i < 3; i++) await fix(firstPath.at(-1))
  await waitFor(withText('First walk ends here. Check access, then select Drive when ready.'), 'the first walk end note')
  await waitFor(withText('Next · Drive'), 'the Next button')
  assert.deepEqual((await registrations()).open, [], 'A stage end stops location')
  assert.equal(await notified(), null, 'and takes the notification away')
  assert.ok(!(await screen()).some(withText('Done')), 'A stage end is not an arrival')
  await shot('4-first-walk-end')
  // Stage 2, the road: location starts again only on the tap.
  await tap(await waitFor(withText('Next · Drive'), 'Next · Drive'))
  await waitFor(containing('Road route ends about '), 'the road under way')
  assert.equal((await registrations()).open.length, 1, 'Next starts location again')
  const roadTrack = prepareTrack(bay)
  for (let m = 0; m <= roadTrack.lengthMetres; m += 80) await fix(roadTrack.pointAt(m))
  for (let i = 0; i < 3; i++) await fix(bay.at(-1))
  await waitFor((n) => /^Road route ends here\. Once stopped, select Final walk for the last \d+ min\. Check access\.$/.test(n.text ?? ''), 'the road end note')
  assert.deepEqual((await registrations()).open, [], 'The road end stops location')
  await shot('4-road-end')
  // Stage 3, the final walk, to the destination.
  await tap(await waitFor(withText('Next · Final walk'), 'Next · Final walk'))
  await waitFor(containing('Arrive about '), 'the final walk under way')
  const finalPath = walked[0]
  const finalTrack = prepareTrack(finalPath)
  for (let m = 0; m <= finalTrack.lengthMetres; m += 20) await fix(finalTrack.pointAt(m))
  for (let i = 0; i < 3; i++) await fix(finalPath.at(-1))
  await waitFor(withText('Arrived'), 'arrival at the destination')
  await waitFor(withText('You have arrived.'), 'the arrival text')
  assert.deepEqual((await registrations()).open, [], 'Arrival stops location')
  assert.equal(calls.length, beforeWalks + 2, 'Following the stages sent nothing')
  await tap(await waitFor(withText('Done'), 'Done after the walks'))
  // The routes keep their scroll position: back to the top, where the status line is.
  for (let i = 0; i < 4; i++) await adb('shell', 'input', 'swipe', '540', '1000', '540', '2100', '300')
  await waitFor(containing('You arrived. Location is off.'), 'the arrival message after the walks')
  await tap(await waitFor(withBack, 'Back to the plan'))
  pass('guidance runs in stages: each stage end stops location and says what next, and Next starts it again')

  // The full lists: refusing sends nothing; after consent, two shared files, then searching sends nothing.
  const memory = async () => {
    const info = await adb('shell', 'dumpsys', 'meminfo', PACKAGE)
    const kb = (label) => Number(new RegExp(label + '\\s+(\\d+)').exec(info)?.[1] ?? NaN)
    return { pss: kb('TOTAL PSS:'), native: kb('Native Heap') }
  }
  const beforeLists = calls.length
  const memoryBefore = await memory()
  await clear(0)
  await adb('shell', 'input', 'text', 'Wales%sMillennium%sCentre')
  await waitFor(containing('Not in the built-in lists'), 'the empty state before the full lists')
  await tap(await waitFor(withText('Search the full lists'), 'the full lists offer'))
  await waitFor(withText('Download the full place lists'), 'the full lists consent')
  await shot('3-consent-lists')
  await tap(await waitFor(isNo, 'Not now'))
  await tap(await waitFor(withText('Search the full lists'), 'the offer after refusing'))
  assert.equal(calls.length, beforeLists, 'Refusing the full lists sends nothing')
  await tap(await waitFor(isYes, 'Download'))
  await tap(await waitFor(containing('arts centre · near'), 'the venue from the full lists', 60000))
  await waitFor((n) => n.class === 'android.widget.EditText' && n.text === 'Wales Millennium Centre · Main entrance', 'the main entrance from the full lists')
  assert.deepEqual(calls.slice(beforeLists).map((c) => c.method + ' ' + c.path + c.body).sort(), ['GET /rendezvous/map/streets.bin.gz', 'GET /rendezvous/map/venues.json.gz'], 'Exactly the two shared files, with no body')
  const memoryAfter = await memory()
  console.log('Memory (kB) before and after the full lists: total PSS', memoryBefore.pss, '->', memoryAfter.pss, ', native heap', memoryBefore.native, '->', memoryAfter.native)
  const afterLists = calls.length
  await clear(0)
  await adb('shell', 'input', 'text', 'Bute%sPl')
  await waitFor(containing('Bute Place'), 'a street prefix from the full lists')
  await shot('1-search-full')
  assert.equal(calls.length, afterLists, 'Searching the full lists sends nothing')
  pass('the full lists download only after consent, as two shared files, and are then searched on the device')

  // Choosing on the map: drawn on the device, so moving it sends nothing, and the point
  // is named as typed coordinates are. The pin is placed only once the view is close.
  const beforePick = calls.length
  await keyboardDown()
  await tap(await scrolled(withText('Choose on the map'), 'Choose on the map'))
  await waitFor(withText('Choose the destination'), 'the map picker')
  const pinned = /^(-?\d+\.\d{5}), (-?\d+\.\d{5})/
  const readout = async (what, settled = false) => {
    const n = await waitFor((n) => pinned.test(n.text ?? '') && (!settled || !n.text.includes('Zoom in')), what)
    return n.text.match(pinned).slice(1).map(Number)
  }
  const usable = async () => (await waitFor(withText('Use this point'), 'Use this point')).enabled === 'true'
  await readout('the picker readout')
  assert.equal(await usable(), false, 'The pin cannot be placed from a wide view')
  let presses = 0
  while (!(await usable()) && presses < 14) {
    await tap(await waitFor((n) => n['content-desc'] === 'Zoom in', 'Zoom in'))
    presses++
  }
  assert.ok(await usable(), 'Zooming in makes the pin usable')
  const [lat1, lon1] = await readout('the settled readout', true)
  const mapNode = await waitFor((n) => n['content-desc']?.startsWith('Map for choosing a point'), 'the picker map')
  const [mx1, my1, mx2, my2] = mapNode.bounds.match(/\d+/g).map(Number)
  const midY = String((my1 + my2) >> 1)
  await adb('shell', 'input', 'swipe', String(Math.round(mx1 + (mx2 - mx1) * 0.75)), midY, String(Math.round(mx1 + (mx2 - mx1) * 0.25)), midY, '500')
  let lat2 = lat1
  let lon2 = lon1
  for (const end = Date.now() + 10000; lon2 === lon1 && Date.now() < end; await sleep(300)) [lat2, lon2] = await readout('the moved readout', true)
  assert.ok(Math.abs(lat2 - lat1) < 0.0005 && lon2 > lon1, 'Dragging the map left moves the pin east: ' + [lat1, lon1, lat2, lon2])
  await shot('1-picker')
  await tap(await waitFor(withText('Use this point'), 'Use this point'))
  const chosen = lat2.toFixed(5) + ', ' + lon2.toFixed(5)
  await waitFor((n) => n.class === 'android.widget.EditText' && n.text === chosen, 'the chosen point in the destination field')
  await waitFor(withText('Destination set to the point on the map.'), 'the picker status')
  assert.equal(calls.length, beforePick, 'Choosing on the map sends nothing')
  pass('choosing on the map is drawn on the device, sends nothing, and names the point as typed coordinates')

  // The saved route, on a cold start in airplane mode with the service unreachable: the app
  // reads the device's own connection record, says it is offline, asks nothing of the network,
  // the route opens, Start guides it, and Delete asks first.
  await adb('reverse', '--remove', 'tcp:' + port)
  // Airplane mode can leave the emulator's Wi-Fi up, so Wi-Fi and data go off too, and the step
  // waits until the system has no default network before the app starts.
  airplane = { wifi: (await adb('shell', 'settings', 'get', 'global', 'wifi_on')).trim(), data: (await adb('shell', 'settings', 'get', 'global', 'mobile_data')).trim() }
  await adb('shell', 'cmd', 'connectivity', 'airplane-mode', 'enable')
  await adb('shell', 'svc', 'wifi', 'disable')
  await adb('shell', 'svc', 'data', 'disable')
  for (const end = Date.now() + 20000; !/Active default network: none/.test(await adb('shell', 'dumpsys', 'connectivity')); await sleep(500))
    if (Date.now() > end) throw Error('The emulator still has a network in airplane mode')
  const offlineCalls = calls.length
  await adb('shell', 'am', 'force-stop', PACKAGE)
  await adb('shell', 'am', 'start', '-W', '-n', PACKAGE + '/dev.forgesworn.navigation.app.MainActivity')
  await waitFor(withText('Where to?'), 'the plan screen after a cold start')
  // The saved card is at the top and carries the offline line, on screen without scrolling.
  await waitFor(withText('You are offline. Your saved route works; a new route needs a connection.'), 'the offline line in the saved card, from the device\'s own connection record')
  await waitFor(withText('Saved route'), 'the saved route card')
  await scrolled(containing(`${dest}`), 'the saved route name')
  await scrolled((n) => n['content-desc'] === `Open saved route to ${dest}`, 'Open')
  await shot('7-plan-saved')
  assert.equal(calls.length, offlineCalls, 'Launching with a saved route asks nothing of the network')
  await tap(await waitFor((n) => n['content-desc'] === `Open saved route to ${dest}`, 'Open'))
  await waitFor(withText(`Saved route to ${dest}`), 'the saved route opened')
  await waitFor(withText('Saved on this device'), 'the saved card')
  assert.ok(!(await screen()).some(withText('Save for offline')), 'A saved route is not saved again')
  await shot('7-routes-saved')
  await tap(await waitFor(withText('Start'), 'Start on the saved route'))
  await waitFor(withText('Follow with your location'), 'the guidance consent, asked in the new visit')
  await tap(await waitFor(isYes, 'Start guidance'))
  await waitFor(containing('Waiting for your position'), 'guidance on the saved route')
  for (let m = 0; m <= 150; m += 30) await fix(track.pointAt(m))
  await waitFor(startsWith('Turn right onto Westgate Street'), 'the saved route followed offline')
  await tap(await waitFor(withText('Stop'), 'Stop'))
  await waitFor(containing('Guidance stopped. Location is off.'), 'back on the saved route')
  assert.equal(calls.length, offlineCalls, 'Opening and following the saved route sent nothing')
  pass('in airplane mode a saved route is offered on a cold start, opens with the service unreachable, and Start guides it')
  // A long absence after arriving on the saved route returns to it, not to the plan with the route still open.
  await tap(await waitFor(withText('Start'), 'Start on the saved route again'))
  await waitFor(withText('Stop'), 'guidance on the saved route again')
  for (let m = 0; m <= track.lengthMetres; m += 60) await fix(track.pointAt(m))
  for (let i = 0; i < 3; i++) await fix(track.pointAt(track.lengthMetres))
  await waitFor(withText('Arrived'), 'arrival on the saved route')
  await adb('shell', 'input', 'keyevent', 'KEYCODE_HOME')
  await sleep(9500)
  await adb('shell', 'am', 'start', '-W', '-n', PACKAGE + '/dev.forgesworn.navigation.app.MainActivity')
  await waitFor(withText(`Saved route to ${dest}`), 'the saved route after a long absence')
  assert.ok(!(await screen()).some(withText('Find routes')), 'The plan screen is not shown with the saved route open')
  assert.deepEqual((await registrations()).open, [], 'No location after arrival and a long absence')
  assert.equal(calls.length, offlineCalls, 'Guiding the saved route to arrival sent nothing')
  pass('after arriving on the saved route, a long absence returns to it')
  await tap(await waitFor(withBack, 'Back'))
  await tap(await scrolled((n) => n['content-desc'] === 'Delete saved route', 'Delete'))
  await waitFor(dialogTitled('Delete the saved route?'), 'the delete confirmation')
  await waitFor(withText(`The route to ${dest} is removed from this device.`), 'what Delete removes')
  await shot('7-delete-confirm')
  await tap(await waitFor((n) => n['resource-id'] === 'android:id/button2' && n.text?.toLowerCase() === 'cancel', 'Cancel'))
  await sleep(600)
  assert.ok(await savedFile(), 'Cancel keeps the file')
  await tap(await scrolled((n) => n['content-desc'] === 'Delete saved route', 'Delete, again'))
  await waitFor(dialogTitled('Delete the saved route?'), 'the delete confirmation, again')
  await tap(await waitFor((n) => n['resource-id'] === 'android:id/button1' && n.text?.toLowerCase() === 'delete', 'Delete'))
  await scrolled(containing('Saved route deleted from this device.'), 'the deletion status')
  assert.equal(await savedFile(), null, 'Delete removes the file')
  assert.deepEqual(await listed('no_backup'), [], 'Nothing is left in the no-backup folder')
  assert.ok(!(await screen()).some(withText('Saved route')), 'The card is gone')
  assert.equal(calls.length, offlineCalls, 'Deleting sends nothing')
  pass('Delete asks first: Cancel keeps the file, Delete removes it')
  await online(airplane)
  airplane = null
  await adb('reverse', 'tcp:' + port, 'tcp:' + port)
  // ---------- Trips with stops ----------
  // A trip is its own kind of request: a consent of its own each time, one request for each leg, in turn, each
  // carrying only that leg's two points. Location is off at every stop until Next, and a saved trip opens with the
  // service unreachable. The expected words come from the core itself, through the web's own wording.
  const tripCore = await loadCore(readFileSync(resolve(here, 'web/core.wasm')))
  const legPlans = stopsFix.legs.map((l) => tripCore.plan(l.request, JSON.stringify(l.response)))
  const pins = [stopsFix.legs[0].request.from, stopsFix.legs[0].request.to, stopsFix.legs[1].request.to, stopsFix.legs[2].request.to]
  const name5 = (p) => p.lat.toFixed(5) + ', ' + p.lon.toFixed(5)
  const pinNames = pins.map(name5)
  const stays = [20, 0]
  const tripBy = (selected) => {
    const built = tripCore.trip()
    legPlans.forEach((p, k) => built.set(k, p, selected[k]))
    return built
  }
  const wordsFor = (selected) =>
    describeTrip(tripBy(selected).summary(stays), { names: pinNames.slice(1), choices: legPlans.map((p) => p.summary().length), selected })
  const restart = async () => {
    await adb('shell', 'am', 'force-stop', PACKAGE)
    await adb('shell', 'am', 'start', '-W', '-n', PACKAGE + '/dev.forgesworn.navigation.app.MainActivity')
    await waitFor(withText('Where to?'), 'the plan screen in a new visit')
  }
  // The emulator's keyboard now and then adds a stray letter to typed text, so what lands in the
  // field is read back, and cleared and typed again when it differs.
  const typeChecked = async (test, text) => {
    for (let tries = 0; ; tries++) {
      await adb('shell', 'input', 'text', text)
      await sleep(300)
      const now = (await screen()).find(test)?.text
      if (now === text || tries === 2) return
      await adb('shell', 'input', 'keyevent', 'KEYCODE_MOVE_END')
      await adb('shell', 'input', 'keyevent', ...Array(40).fill('KEYCODE_DEL'))
    }
  }
  const focusedField = (n) => n.class === 'android.widget.EditText' && n.focused === 'true'
  const place = async (node, p) => {
    await tap(node)
    await typeChecked(focusedField, `${p.lat},${p.lon}`)
    await tap(await waitFor(containing('Typed coordinates'), 'the typed coordinates match'))
    await waitFor((n) => n.class === 'android.widget.EditText' && n.text === name5(p), 'the chosen ' + name5(p))
  }
  const stopField = (i) => (n) => n.class === 'android.widget.EditText' && n['content-desc'] === 'Stop ' + i
  const addStopAt = async (i, p) => {
    await keyboardDown()
    await tap(await scrolled(withText('Add a stop'), 'Add a stop'))
    // The new row takes focus and the keyboard.
    await waitFor(stopField(i), 'the new stop field')
    await typeChecked(stopField(i), `${p.lat},${p.lon}`)
    // A lower stop's matches can sit under the keyboard, which is drawn over the plan, so the
    // keyboard goes down before the tap rather than the tap landing on a key.
    await keyboardDown()
    await tap(await scrolled(containing('Typed coordinates'), 'the stop match'))
    await waitFor((n) => stopField(i)(n) && n.text === name5(p), 'the chosen stop ' + i)
  }
  const routeCalls = () => service_calls().filter((c) => c.path === '/rendezvous/api/route')
  const asking = (title) => waitFor(dialogTitled(title), 'the consent ' + title)
  const findRoutes = async () => {
    await keyboardDown()
    await tap(await scrolled(withText('Find routes'), 'Find routes'))
  }
  const noDialog = async () => assert.ok(!(await screen()).some((n) => n['resource-id'] === 'android:id/alertTitle'), 'No question is open')
  const until = async (test, what) => {
    for (const end = Date.now() + 15000; Date.now() < end; await sleep(200)) if (test()) return
    throw Error('Timed out waiting for ' + what)
  }
  const legDesc = (words, k) => (n) => n['content-desc'] === words.legs[k].label
  // A row by its place in the trip, for after traffic reports add a chip to its words.
  const legRow = (k) => (n) => n.class === 'android.widget.Button' && (n['content-desc'] ?? '').startsWith(`Leg ${k + 1} of 3, `)
  // The time line and what is left are one node on a stop leg, so their words are read from either.
  const said = (prefix) => (n) => (n.text ?? '').startsWith(prefix) || (n['content-desc'] ?? '').startsWith(prefix)

  // Visit one: a trip first. Its consent is asked every time, and refusing sends nothing.
  await restart()
  await place(await field(0), pins[3])
  await place(await field(1), pins[0])
  await addStopAt(1, pins[1])
  await addStopAt(2, pins[2])
  await keyboardDown()
  await scrolled(withText('Stops on the way'), 'the Stops on the way label')
  await shot('8-plan-stops')
  // The stay travels with its stop when it moves.
  await tap(await scrolled((n) => n['content-desc'] === 'Stay at stop 1, No stay', 'the stay control'))
  await tap(await waitFor(withText('20 min'), 'the 20 min stay'))
  await scrolled((n) => n['content-desc'] === 'Stay at stop 1, 20 min', 'the stay, set')
  await tap(await scrolled((n) => n['content-desc'] === 'Move stop 2 earlier', 'Move stop 2 earlier'))
  await waitFor((n) => stopField(1)(n) && n.text === pinNames[2], 'the stops swapped')
  await scrolled((n) => n['content-desc'] === 'Stay at stop 2, 20 min', 'the stay moved with its stop')
  await scrolled((n) => n['content-desc'] === 'Stay at stop 1, No stay', 'the other stay stayed with its stop')
  assert.equal((await screen()).find((n) => n['content-desc'] === 'Move stop 1 earlier')?.enabled, 'false', 'The first stop cannot move earlier')
  await tap(await scrolled((n) => n['content-desc'] === 'Move stop 1 later', 'Move stop 1 later'))
  await waitFor((n) => stopField(1)(n) && n.text === pinNames[1], 'the stops swapped back')
  await scrolled((n) => n['content-desc'] === 'Stay at stop 1, 20 min', 'the stay, back with its stop')
  pass('stops sit in travel order with a stay each; moving a stop takes its stay with it, and an arrow is disabled at the end')

  const beforeRefused = calls.length
  await findRoutes()
  await asking('Find routes with stops')
  await waitFor(withText("3 requests, one for each leg. Each carries only its leg's two points, how you travel and any roads to avoid. Nothing else."), 'what a trip sends')
  const consentText = (await screen()).map((n) => n.text ?? '').join(' | ')
  assert.match(consentText, /Requests from one IP address can be linked, so together they can show your whole trip\./)
  assert.match(consentText, /Legs already requested have been sent\. The rest are not\./)
  assert.doesNotMatch(consentText, /anonymous|cannot be linked/i)
  await shot('8-consent-stops')
  await tap(await waitFor(isNo, 'Not now'))
  await scrolled(containing('No request sent. Routes need a connection to'), 'the refusal')
  await sleep(600)
  assert.equal(calls.length, beforeRefused, 'Refusing the trip consent sends nothing')
  pass('the trip consent is its own, names the requests and what linking shows, and refusing it sends nothing')

  // A leg that cannot be planned: the count says how many were sent, and no third request starts.
  legMock.fail = { leg: 1, answer: routerErrors.noPath }
  const beforeFailed = calls.length
  await findRoutes()
  await asking('Find routes with stops')
  await tap(await waitFor(isYes, 'Find routes'))
  const failed = await scrolled(startsWith('No route for leg 2 of 3: '), 'the failed leg')
  assert.match(failed.text, /^No route for leg 2 of 3: 127\.0\.0\.1:\d+ refused this request \(400\)\. 2 of 3 requests were sent\.$/)
  await sleep(800)
  assert.equal(calls.length, beforeFailed + 2, 'No third request starts after a failure')
  assert.ok(!(await screen()).some(withText('No request sent.')), 'Never "No request sent" once a request started')
  await scrolled(withText('Find routes'), 'Find routes, back')
  await shot('8-plan-stops-failed')
  legMock.fail = null
  pass('a failing leg ends the trip: two of three requests were sent, and no third starts')

  // Cancelling while leg 2 is pending: the request in flight counts as sent, and the rest never start.
  let openGate
  legMock.hold = { leg: 1, gate: new Promise((r) => (openGate = r)) }
  const beforeCancel = calls.length
  await findRoutes()
  await asking('Find routes with stops')
  await tap(await waitFor(isYes, 'Find routes'))
  await scrolled(withText('Finding leg 2 of 3…'), 'leg 2 pending')
  await until(() => calls.length === beforeCancel + 2, 'leg 2 to be requested')
  const cancel = await scrolled(withText('Cancel'), 'Cancel')
  assert.ok(!(await screen()).some(withText('Find routes')), 'Cancel takes the place of Find routes')
  await shot('8-plan-stops-finding')
  await tap(cancel)
  await scrolled(withText('Cancelled. 2 of 3 requests were sent; the rest were not.'), 'the cancelled status')
  await scrolled(withText('Find routes'), 'Find routes, back after cancelling')
  openGate()
  await until(() => legMock.hold.passed, 'the pending answer to be sent')
  await sleep(1200)
  assert.equal(calls.length, beforeCancel + 2, 'Still two requests after the pending answer arrives')
  legMock.hold = null
  pass('cancel stops the rest: two of three requests were sent, and none starts after the answer arrives')

  // The whole trip: three requests, one at a time, in travel order, each with only its two points.
  legMock.peak = 0
  const beforeTrip = calls.length
  await findRoutes()
  await asking('Find routes with stops')
  await tap(await waitFor(isYes, 'Find routes'))
  await waitFor(withText('Trip to ' + pinNames[3]), 'the trip')
  const legRequests = calls.slice(beforeTrip).filter((c) => c.path === '/rendezvous/api/route').map((c) => JSON.parse(c.body))
  assert.equal(legRequests.length, 3, 'One request for each leg')
  assert.equal(legMock.peak, 1, 'One at a time')
  legRequests.forEach((b, k) => {
    assert.deepEqual(b.locations, [{ lat: pins[k].lat, lon: pins[k].lon }, { lat: pins[k + 1].lat, lon: pins[k + 1].lon }], 'Leg ' + (k + 1) + ' carries only its two points')
    assert.deepEqual(Object.keys(b).sort(), Object.keys(body).sort(), 'The fields a single route sends, and no more')
    assert.equal(b.costing, body.costing)
  })
  assert.equal(calls.length, beforeTrip + 3, 'Nothing else was requested')
  let words = wordsFor([0, 0, 0])
  for (const text of [words.time, words.distance, words.stays, words.ferry]) await waitFor(withText(text), 'the trip figure ' + text)
  assert.equal((await screen()).find((n) => n['content-desc'] === words.spoken)?.['content-desc'], words.spoken, 'The totals read as one node')
  // The trip screen is longer than one view, so each row is found by scrolling to it.
  const rows = []
  for (let k = 0; k < 3; k++) rows.push(await scrolled(legDesc(words, k), 'leg row ' + (k + 1)))
  assert.equal(rows.length, 3, 'Three leg rows')
  for (const r of rows) assert.ok(r.class === 'android.widget.Button' && r.clickable === 'true', 'Each row is one button')
  assert.match(rows[0]['content-desc'], /^Leg 1 of 3, to stop 1, 51\.46350, -3\.16450\./)
  await shot('8-routes-stops')
  pass('three requests, one at a time, each with only its two points; the totals and the leg rows come from the core, one button each')

  // Traffic on a trip: one check for the whole trip, asked once a visit, the two shared files fetched once and
  // nothing for any leg. Each leg is judged by its own plan; reports never change a time, a total or a choice.
  legMock.traffic = true
  const trafficBase = calls.length
  await scrolled(withText('Check traffic reports'), 'the trip offers the traffic check')
  await scrolled(withText('Optional. Official reports for Wales and road works in Scotland.'), 'the note before checking')
  await tap(await scrolled(withText('Check traffic reports'), 'Check traffic reports'))
  await asking('Check traffic reports')
  await shot('8-consent-traffic-stops')
  await tap(await waitFor(isNo, 'Not now'))
  await scrolled(withText('Not checked. Routes are compared without reports.'), 'the refusal')
  await sleep(600)
  assert.equal(calls.length, trafficBase, 'Refusing the traffic check sends nothing')
  await tap(await scrolled(withText('Check traffic reports'), 'Check traffic reports, again'))
  await asking('Check traffic reports')
  await tap(await waitFor(isYes, 'Check'))
  await scrolled(withText('Check again'), 'the check made')
  assert.deepEqual(calls.slice(trafficBase).map((c) => c.path).sort(), ['/rendezvous/traffic/scotland-v1.json', '/rendezvous/traffic/wales-v1.json'], 'Exactly the two shared files, once, and no request for any leg')
  assert.deepEqual(calls.slice(trafficBase).map((c) => c.method + c.body), ['GET', 'GET'], 'With GET and no body')
  const chipWords = describeTrip(tripBy([0, 0, 0]).summary(stays), {
    names: pinNames.slice(1), choices: legPlans.map((p) => p.summary().length), selected: [0, 0, 0],
    traffic: ['1 report nearby', 'No reports nearby', '1 report nearby'],
  })
  await toTop()
  for (const text of [words.time, words.distance, words.stays, words.ferry]) await waitFor(withText(text), 'the figure ' + text + ', as before')
  for (let k = 0; k < 3; k++) await scrolled(legDesc(chipWords, k), 'leg row ' + (k + 1) + ' with its own chip')
  assert.match(chipWords.legs[0].label, /1 report nearby\. Route 1 of 2\. Change\.$/)
  for (let k = 0; k < 3; k++) assert.deepEqual([chipWords.legs[k].time, chipWords.legs[k].detail], [words.legs[k].time, words.legs[k].detail], 'Leg ' + (k + 1) + ' times and distances as before')
  await scrolled(containing('Reports are advisory and never change a route time.'), 'the credit note')
  await shot('8-routes-stops-traffic')
  // Leg 1 lists only its chosen option's reports; the check stays on the trip screen.
  await toTop()
  await tap(await scrolled(legRow(0), 'leg 1'))
  await waitFor(withText('Leg 1 of 3'), 'the leg view')
  await scrolled(withText('Reports on this leg'), 'the leg lists its reports')
  assert.ok(!(await screen()).some((n) => /^(Check traffic reports|Check again)$/.test(n.text ?? '')), 'The check is on the trip screen only')
  await scrolled(containing('Bute Street: lane closed for resurfacing'), 'the report on the leg')
  await toTop()
  await waitFor((n) => n.checkable === 'true' && /1 report nearby$/.test(n.text ?? ''), 'the first option\'s chip')
  await scrolled((n) => n.checkable === 'true' && /No reports nearby$/.test(n.text ?? ''), 'the second option\'s chip')
  await shot('8-routes-stops-traffic-leg')
  await tap(await waitFor(withBack, 'Back to the trip'))
  await waitFor(withText('Trip to ' + pinNames[3]), 'the trip again')
  await toTop()
  for (let k = 0; k < 3; k++) await scrolled(legDesc(chipWords, k), 'leg row ' + (k + 1) + ' as it was')
  assert.equal(calls.length, trafficBase + 2, 'Nothing more was sent')
  pass('traffic on a trip: one check, asked once, refusing sends nothing; exactly the two shared files, no leg request; each leg has the chip of its own chosen option and its reports; no figure changes')

  // A leg's own view: no first walk after leg 1, the walk consent names the stop, and a changed option updates the trip.
  await toTop()
  await tap(await scrolled(legRow(1), 'leg 2'))
  await waitFor(withText('Leg 2 of 3'), 'the leg view')
  await waitFor(withText(pinNames[1] + ' to ' + pinNames[2] + ' · Car'), 'the leg supporting line')
  const legNow = tripBy([0, 0, 0]).summary(stays).legs[1]
  await waitFor(withText(`In this trip: ${duration(legNow.minutes)} · ${distance(legNow.km * 1000)}`), 'the trip figure for the leg')
  // A leg between stops names them where a single route says "your start" and "the destination".
  await scrolled(withText('Starts about 70 m from stop 1 and ends about 40 m from stop 2'), 'the gap, named by stop')
  assert.ok(!(await screen()).some(containing('from your start')), 'A later leg does not say "your start"')
  await tap(await scrolled(withText('Check the final walk'), 'the final walk offer'))
  assert.ok(!(await screen()).some(withText('Check the first walk')), 'No first walk after leg 1')
  await asking('Check the final walk')
  await waitFor(withText('The road route ends about 40 m from stop 2, in a straight line.'), 'the gap, from stop 2')
  await waitFor(withText('Where the road route ends and stop 2, nothing else.'), 'what the walk check sends')
  await waitFor(withText('A walk that reaches both points is added to this leg. Check parking and access.'), 'what then')
  assert.ok(!(await screen()).some((n) => /destination/.test(n.text ?? '')), 'The destination is not named in a stop leg')
  await shot('8-consent-walk-stop')
  const beforeStopWalk = calls.length
  await tap(await waitFor(isNo, 'Not now'))
  await sleep(600)
  assert.equal(calls.length, beforeStopWalk, 'Refusing the walk check sends nothing')
  // The option cards sit above the walk offer, so they are gathered from the top of the view down.
  const isOption = (n) => n.checkable === 'true' && /^\d+ min, /.test(n.text ?? '')
  await toTop()
  const seenOptions = new Map()
  for (let i = 0; i < 6 && seenOptions.size < 2; i++) {
    for (const n of (await screen()).filter(isOption)) seenOptions.set(n.text, n)
    if (seenOptions.size < 2) await adb('shell', 'input', 'swipe', '540', '1400', '540', '1000', '300')
  }
  const legOptions = [...seenOptions.values()]
  assert.equal(legOptions.length, 2, 'Both options of the leg')
  await shot('8-routes-stops-leg')
  await tap(await scrolled((n) => isOption(n) && n.text === legOptions[1].text, 'the leg\'s second option'))
  words = wordsFor([0, 1, 0])
  const legAfter = tripBy([0, 1, 0]).summary(stays).legs[1]
  await toTop()
  await waitFor(withText(`In this trip: ${duration(legAfter.minutes)} · ${distance(legAfter.km * 1000)}`), 'the trip figure after the change')
  await tap(await waitFor(withBack, 'Back to the trip'))
  await waitFor(withText('Trip to ' + pinNames[3]), 'the trip again')
  assert.match((await scrolled(legRow(1), 'leg 2, with its other option'))['content-desc'], /Route 2 of 2\. Change\.$/)
  await waitFor(withText(words.distance), 'the changed total')
  assert.ok(words.legs[1].choice === 'Route 2 of 2 · Change' && words.legs[1].label.includes('Route 2 of 2'), 'The row names the chosen route')
  pass('a leg opens its own view with no first walk, its walk consent names stop 2, and choosing another route updates its row and the totals')

  // Guidance across the legs. Each leg's road, as the chosen option has it.
  const legPath = [0, 1, 2].map((k) => legPlans[k].summary()[[0, 1, 0][k]].path)
  const driveTo = async (k, step = 100) => {
    const t = prepareTrack(legPath[k])
    for (let m = 0; m <= t.lengthMetres; m += step) await fix(t.pointAt(m))
    for (let i = 0; i < 3; i++) await fix(legPath[k].at(-1))
  }
  const begin = async (consented) => {
    await tap(await waitFor((n) => n.text === 'Start' || /^Start leg \d of 3$/.test(n.text ?? ''), 'Start'))
    if (!consented) {
      await waitFor(withText('Follow with your location'), 'the follow consent')
      await tap(await waitFor(isYes, 'Start guidance'))
    }
    for (const end = Date.now() + 20000; Date.now() < end; await sleep(400)) {
      const nodes = await screen()
      if (nodes.some(containing('Waiting for your position'))) return
      // Location is allowed (while using the app, or this time); notifications are refused.
      const prompt = nodes.find((n) => /permission_(allow_foreground_only_button|allow_one_time_button)$/.test(n['resource-id'] ?? ''))
        ?? nodes.find((n) => /permission_deny_button$/.test(n['resource-id'] ?? '') || /^Don.t allow$/.test(n.text ?? ''))
      if (prompt) await tap(prompt)
      // With a position already known there is no waiting banner; guidance is open once Stop is.
      else if (nodes.some(withText('Stop')) && nodes.some(withText('Voice'))) return
    }
    throw Error('Guidance did not open. On screen: ' + (await screen()).map((n) => n.text).filter(Boolean).join(' | '))
  }
  assert.deepEqual((await registrations()).open, [], 'No location before Start')
  await begin(false)
  await waitFor(said('Arrive at stop 1 about '), 'the time line names the stop')
  // On a stop leg the time line and what is left are one node, in the spec's words; the visible lines are unchanged.
  await fix(legPath[0][0])
  await fix(legPath[0][1])
  const block = await waitFor((n) => /^Arrive at stop 1 about \d\d:\d\d\. .+ and .+ left\.( Finish about \d\d:\d\d, with stays\.)?$/.test(n['content-desc'] ?? ''), 'the accessible trip block')
  assert.ok(!(await screen()).some((n) => n.text === block['content-desc']), 'It is a description, not a second line of text')
  assert.equal((await registrations()).open.length, 1, 'Following leg 1')
  await driveTo(0)
  await waitFor(containing('Stop 1 of 2. Planned stay 20 minutes.'), 'the stop note')
  await waitFor(withText('Next · ' + pinNames[2]), 'Next at the stop, naming the next place')
  assert.deepEqual((await registrations()).open, [], 'Location is off at a stop')
  assert.equal(await notified(), null, 'and the notification is gone')
  const atStop = await screen()
  assert.ok(atStop.some(containing('Location stopped. This app did not send your position')), 'The arrival line')
  assert.ok(!atStop.some((n) => / left$/.test(n.text ?? '')) && !atStop.some(containing('Finish about')), 'No ETA at a stop, and no finish while a ferry is ahead')
  await shot('8-guide-stop-end')
  pass('guidance on a leg names its stop; at the stop location is off, the core\'s note is shown with Next and Stop, and no ETA')

  await tap(await waitFor(startsWith('Next · '), 'Next'))
  await waitFor(startsWith('Drive south on the bay road.'), 'leg 2 begins')
  await waitFor(said('Arrive at stop 2 about '), 'leg 2 names stop 2')
  await noDialog()
  assert.equal((await registrations()).open.length, 1, 'Next starts location again, with no question')
  pass('Next opens the next leg and starts location only then, with no consent on the tap')

  // Stop mid-leg: Start resumes that leg, held in memory only.
  const savedBefore = await savedFile()
  await tap(await waitFor(withText('Stop'), 'Stop'))
  await toTop()
  await waitFor(containing('Guidance stopped on leg 2 of 3. Location is off.'), 'stopped on leg 2')
  await waitFor(withText('Start leg 2 of 3'), 'Start resumes leg 2')
  assert.deepEqual((await registrations()).open, [], 'Stop ends location')
  await begin(true)
  await driveTo(1, 60)
  await waitFor(containing('Stop 2 of 2.'), 'the stop note with a road gap')
  await waitFor(startsWith('Road route ends here. The pin is about'), 'the core\'s note for a road that ends short')
  await shot('8-guide-stop-end-gap')
  await tap(await waitFor(withText('Stop'), 'Stop at the stop'))
  await toTop()
  await waitFor(containing('Guidance stopped at stop 2 of 2. Location is off.'), 'stopped at stop 2')
  await waitFor(withText('Start leg 3 of 3'), 'Start resumes leg 3')
  assert.equal(await savedFile(), savedBefore, 'Nothing about progress is stored')
  pass('Stop mid-trip names the leg or stop, and Start resumes there; nothing about progress is stored')

  await begin(true)
  await waitFor(startsWith('Arrive about '), 'the last leg names the destination')
  await driveTo(2, 150)
  await waitFor(withText('Arrived'), 'arrival at the destination')
  assert.deepEqual((await registrations()).open, [], 'Arrival stops location')
  await shot('8-guide-trip-arrived')
  await tap(await waitFor(withText('Done'), 'Done'))
  await toTop()
  await waitFor(containing('You arrived. Location is off.'), 'the arrival status')
  await waitFor(withText('Start'), 'Start once arrived')
  // The three legs and the two shared traffic files.
  assert.equal(calls.length, beforeTrip + 5, 'Following the trip sent nothing')
  pass('the last leg arrives with Done, and Start reads Start again; following sent nothing')

  // Saving a trip: asked every time, with what it includes; the file is the core\'s own record, with no progress.
  const noteSaved = await savedFile()
  assert.equal(noteSaved, null, 'Nothing saved yet')
  await tap(await waitFor(withText('Save for offline'), 'Save for offline'))
  await asking('Save for offline use')
  await waitFor(withText('Your start, 2 stops and destination, the stay times, and the chosen route for each leg.'), 'what a saved trip includes')
  assert.ok(!(await screen()).some(withText('Replaces')), 'Nothing is replaced when nothing is saved')
  await tap(await waitFor(isNo, 'Not now'))
  await sleep(600)
  assert.equal(await savedFile(), null, 'Refusing writes nothing')
  await tap(await waitFor(withText('Save for offline'), 'Save for offline, again'))
  await asking('Save for offline use')
  await tap(await waitFor(isYes, 'Save'))
  await toTop()
  await waitFor(containing('Saved on this device. Open it from the start screen'), 'the saved status')
  const keptTrip = JSON.parse(JSON.parse(await savedFile()).journey)
  assert.deepEqual(Object.keys(keptTrip).sort(), ['index', 'parts', 'stays', 'version'], 'The core\'s record and nothing about progress')
  assert.equal(keptTrip.version, 2)
  assert.equal(keptTrip.index, 0)
  assert.deepEqual(keptTrip.stays, stays)
  assert.equal(keptTrip.parts.length, 3)
  assert.deepEqual(await listed('no_backup'), ['saved-journey.json'], 'Only in the no-backup folder')
  await tap(await waitFor(withText('Save for offline'), 'Save for offline, a third time'))
  await asking('Save for offline use')
  await waitFor(withText('Your saved trip to ' + pinNames[3] + ', with its 2 stops'), 'what it replaces')
  await shot('8-consent-save-stops')
  await tap(await waitFor(isNo, 'Not now'))
  pass('saving a trip asks every time, names what it includes and replaces, and keeps the core\'s record with no progress')

  // Order B, a trip first: removing the stops and finding again asks the two-point consent.
  await tap(await waitFor(withBack, 'Back'))
  await tap(await scrolled((n) => n['content-desc'] === 'Remove stop 1', 'Remove stop 1'))
  await tap(await scrolled((n) => n['content-desc'] === 'Remove stop 1', 'Remove the other stop'))
  assert.ok(!(await screen()).some(withText('Stops on the way')), 'No stops, no section')
  const beforeB = calls.length
  await findRoutes()
  await asking('Find routes online')
  await tap(await waitFor(isNo, 'Not now'))
  await sleep(600)
  assert.equal(calls.length, beforeB, 'No request before the two-point consent')
  pass('after a trip, a two-point route still asks its own consent')

  // Order A, a route first: its consent never answers a trip, and a trip asks again every time.
  await restart()
  await place(await field(0), pins[2])
  await place(await field(1), pins[1])
  await findRoutes()
  await asking('Find routes online')
  await tap(await waitFor(isYes, 'Find routes'))
  await waitFor(containing('Routes to '), 'the route')
  await tap(await waitFor(withBack, 'Back'))
  await clear(0)
  await place(await field(0), pins[3])
  await clear(1)
  await place(await field(1), pins[0])
  await addStopAt(1, pins[1])
  await addStopAt(2, pins[2])
  const beforeA = calls.length
  await findRoutes()
  await asking('Find routes with stops')
  await tap(await waitFor(isYes, 'Find routes'))
  await waitFor(withText('Trip to ' + pinNames[3]), 'the trip, after a route')
  assert.equal(calls.length, beforeA + 3)
  await tap(await waitFor(withBack, 'Back'))
  await findRoutes()
  await asking('Find routes with stops')
  await tap(await waitFor(isNo, 'Not now'))
  await sleep(600)
  assert.equal(calls.length, beforeA + 3, 'Asked again, and refusing sent nothing')
  await tap(await scrolled((n) => n['content-desc'] === 'Remove stop 1', 'Remove stop 1'))
  await tap(await scrolled((n) => n['content-desc'] === 'Remove stop 1', 'Remove the other stop'))
  await findRoutes()
  await sleep(1500)
  await noDialog()
  assert.equal(calls.length, beforeA + 4, 'The route consent of this visit answers the two-point request')
  pass('a route first: the trip asks its own consent, again each time, and the route consent holds for two points')

  // The saved trip opens in airplane mode with the service unreachable, totals from the core, and Start follows it.
  await adb('reverse', '--remove', 'tcp:' + port)
  airplane = { wifi: (await adb('shell', 'settings', 'get', 'global', 'wifi_on')).trim(), data: (await adb('shell', 'settings', 'get', 'global', 'mobile_data')).trim() }
  await adb('shell', 'cmd', 'connectivity', 'airplane-mode', 'enable')
  await adb('shell', 'svc', 'wifi', 'disable')
  await adb('shell', 'svc', 'data', 'disable')
  for (const end = Date.now() + 20000; !/Active default network: none/.test(await adb('shell', 'dumpsys', 'connectivity')); await sleep(500))
    if (Date.now() > end) throw Error('The emulator still has a network in airplane mode')
  const offlineTrip = calls.length
  await restart()
  await scrolled(withText('Saved trip'), 'the saved trip card')
  await scrolled(containing('Car · 2 stops · saved '), 'its detail')
  await shot('8-plan-saved-stops')
  await tap(await scrolled((n) => n['content-desc'] === `Open saved trip to ${pinNames[3]}`, 'Open'))
  await waitFor(withText('Trip to ' + pinNames[3]), 'the saved trip opened')
  const savedWords = describeTrip(tripCore.savedTripSummary(JSON.stringify(keptTrip)), { names: pinNames.slice(1), choices: [1, 1, 1], selected: [0, 0, 0] })
  for (const text of [savedWords.time, savedWords.distance, savedWords.stays]) await waitFor(withText(text), 'the saved total ' + text)
  for (let k = 0; k < 3; k++) await scrolled(legDesc(savedWords, k), 'saved leg row ' + (k + 1))
  await scrolled(withText('Saved trip. Traffic reports are not stored with it.'), 'the traffic note')
  assert.ok(!(await screen()).some(withText('Save for offline')), 'A saved trip is not saved again')
  assert.ok(!(await screen()).some(containing('Open a trip with stops one part at a time')), 'No core refusal reaches the person')
  await shot('8-routes-saved-stops')
  await begin(false)
  // On the road where leg 1 begins: the start pin is off the road, and the saved trip has no walks.
  await fix(legPath[0][0])
  await waitFor(startsWith(stopsFix.legs[0].response.trip.legs[0].maneuvers[0].instruction), 'the saved trip followed offline, part 0')
  await tap(await waitFor(withText('Stop'), 'Stop'))
  await toTop()
  await waitFor(containing('Guidance stopped on leg 1 of 3. Location is off.'), 'back on the saved trip')
  assert.equal(calls.length, offlineTrip, 'Opening and following the saved trip sent nothing')
  await tap(await scrolled(legDesc(savedWords, 1), 'saved leg 2'))
  await waitFor(withText('Leg 2 of 3'), 'the saved leg view')
  await waitFor(withText('Start from this leg'), 'Start from this leg')
  await tap(await waitFor(withBack, 'Back to the saved trip'))
  await tap(await waitFor(withBack, 'Back to the plan'))
  await tap(await scrolled((n) => n['content-desc'] === 'Delete saved trip', 'Delete'))
  await waitFor(dialogTitled('Delete the saved trip?'), 'the delete confirmation')
  await waitFor(withText(`The trip to ${pinNames[3]}, with its 2 stops, is removed from this device.`), 'what Delete removes')
  await shot('8-delete-confirm-stops')
  await tap(await waitFor((n) => n['resource-id'] === 'android:id/button1' && n.text?.toLowerCase() === 'delete', 'Delete'))
  await sleep(600)
  assert.equal(await savedFile(), null, 'Delete removes the file')
  await scrolled(containing('Saved trip deleted from this device.'), 'the deletion status names a trip')
  assert.equal(calls.length, offlineTrip, 'Deleting sends nothing')
  pass('a saved trip opens in airplane mode, totals match the core, Start follows it part by part, and Delete names the trip')
  await online(airplane)
  airplane = null
  await adb('reverse', 'tcp:' + port, 'tcp:' + port)
  // ---------- Your service: the screen, Test, a rotated key by link, Forget and the no-service plan ----------
  {
    const svcHost = '127.0.0.1:' + port
    const mark = () => calls.length
    const since = (n) => calls.slice(n).filter((c) => c.path.startsWith('/rendezvous/'))
    const everyText = (nodes) => nodes.map((n) => (n.text ?? '') + ' ' + (n['content-desc'] ?? '')).join('\n')
    const connectLink = (key) => 'evenway://pair#service=' + encodeURIComponent('http://127.0.0.1:' + port + '/rendezvous/') + '&key=' + key
    const open = (link) => adb('shell', 'am', 'start', '-W', '-a', 'android.intent.action.VIEW', '-d', `'${link}'`, '-n', PACKAGE + '/dev.forgesworn.navigation.app.MainActivity')
    const button = (text) => (n) => n.text === text && n.clickable === 'true'
    const top = async () => { for (let i = 0; i < 3; i++) await adb('shell', 'input', 'swipe', '540', '1000', '540', '2100', '300') }
    // A third listener, to prove a redirect target is never contacted.
    let third = 0
    const other = createServer((req, res) => (third++, res.writeHead(200).end()))
    await new Promise((done) => other.listen(0, '127.0.0.1', done))
    try {
      mockState.key = fixtureKey
      mockState.features = everything
      await restart()
      let n = mark()
      await tap(await scrolled(withText('Your service'), 'the Your service button'))
      await waitFor(withText('Ending 0000'), 'the key, by its last four')
      await waitFor(withText('http://' + svcHost + '/rendezvous/'), 'the address')
      await waitFor(withText('Use Test connection to see what this service offers.'), 'nothing known before a test')
      assert.equal(mark(), n, 'Opening Your service sends nothing')
      assert.ok(!everyText(await screen()).includes('fixture-key'), 'The key is not on screen')
      await shot('9-service-connected')
      await tap(await scrolled(withText('Test connection'), 'Test connection'))
      await waitFor(startsWith('Connected. Checked at '), 'the test result')
      const tested = since(n)
      assert.equal(tested.length, 1, 'Test sends one request')
      assert.equal(tested[0].path, '/rendezvous/info.json')
      assert.equal(tested[0].headers.authorization, 'Bearer ' + fixtureKey, 'Test carries the key')
      await scrolled((x) => x['content-desc']?.startsWith('Postcodes, offered. GeoNames, 16 Dec 2026'), 'Postcodes offered, with its date')
      await scrolled((x) => x['content-desc']?.startsWith('Welsh traffic reports, offered. Last updated '), 'Welsh reports offered')
      await shot('9-service-tested')
      mockState.features = partial
      await tap(await scrolled(withText('Test connection'), 'Test connection'))
      await scrolled((x) => x['content-desc'] === 'Postcodes, not offered. Not offered by this service', 'Postcodes not offered, in words')
      await scrolled((x) => x['content-desc'] === 'Scottish road works, not offered. Not offered by this service', 'Scottish road works not offered, in words')
      await shot('9-service-partial')
      // Back on the plan, the postcode hint is words, not a button, and traffic asks only for Wales.
      await tap(await waitFor(withBack, 'Back'))
      await tap(await field(0))
      await adb('shell', 'input', 'text', 'CF10%s3NQ')
      await waitFor(withText('Your service does not look up postcodes. Try a place, a street or coordinates.'), 'the postcode hint when not offered')
      assert.ok(!(await screen()).some(containing('Look up postcode')), 'No postcode button when not offered')
      await clear(0)
      await keyboardDown()
      pass('Your service shows the key by its last four, Test sends one authorised request, and what the service offers decides the postcode hint')

      // A key that was rotated: Test says so, changes nothing stored, and Plan offers to pair again.
      mockState.features = everything
      mockState.key = rotatedKey
      n = mark()
      await tap(await scrolled(withText('Your service'), 'the Your service button'))
      await tap(await scrolled(withText('Test connection'), 'Test connection'))
      await waitFor(withText(`${svcHost} did not accept this key. If the key was changed, open the new pairing link.`), 'the key refusal')
      await waitFor(withText('Ending 0000'), 'the stored key, unchanged by a failed test')
      assert.equal(since(n).length, 1)
      assert.equal(since(n)[0].authorized, false)
      await tap(await waitFor(withBack, 'Back'))
      await scrolled(withText('Pair again with your service'), 'the pair-again card')
      await shot('9-plan-key-refused')
      pass('a refused key is named in words, leaves the stored key as it was, and Plan offers to pair again')

      // The new key arrives as a link. Asked first (and what it replaces), nothing sent on refusal, one request on yes.
      n = mark()
      await open(connectLink(rotatedKey))
      await waitFor(dialogTitled('Connect to ' + svcHost), 'the connect consent')
      await waitFor(containing('Your current service, ' + svcHost), 'what Connect replaces')
      await shot('9-consent-connect')
      await tap(await waitFor(isNo, 'Not now'))
      await waitFor(withText('Not connected. Nothing was sent.'), 'the refusal status')
      assert.equal(mark(), n, 'Refusing Connect sends nothing')
      await open(connectLink(rotatedKey))
      await tap(await waitFor(isYes, 'Connect'))
      await waitFor(withText('Connected to ' + svcHost + '.'), 'the connection')
      const paired = since(n)
      assert.equal(paired.length, 1, 'Connect sends one request')
      assert.equal(paired[0].path, '/rendezvous/info.json')
      assert.equal(paired[0].headers.authorization, 'Bearer ' + rotatedKey)
      await waitFor(withText('Ending 1111'), 'the new key, by its last four')
      assert.ok(!everyText(await screen()).includes('fixture-key'), 'The new key is not on screen')
      pass('a pairing link asks before it sends, replaces the key with one request, and never shows the key')

      // A redirect is refused and its target is never contacted.
      mockState.redirectTo = 'http://localhost:' + other.address().port + '/x'
      n = mark()
      await tap(await scrolled(withText('Test connection'), 'Test connection'))
      await waitFor(withText(`${svcHost} tried to send this request on to localhost:${other.address().port}. This app does not follow redirects, so nothing was sent there.`), 'the redirect refusal')
      await sleep(500)
      assert.equal(third, 0, 'The redirect target was not contacted')
      mockState.redirectTo = null
      pass('a redirect to another host is named and refused, and its target is not contacted')

      // Forget: a confirmation, then nothing is left in the app's preferences, and the plan says so.
      await tap(await scrolled(withText('Forget this service'), 'Forget this service'))
      await waitFor(dialogTitled('Forget this service'), 'the forget confirmation')
      await shot('9-forget-confirm')
      await tap(await waitFor(isNo, 'Cancel'))
      await top()
      await waitFor(withText('Ending 1111'), 'the service kept after Cancel')
      await tap(await scrolled(withText('Forget this service'), 'Forget this service'))
      await tap(await waitFor(isYes, 'Forget'))
      await waitFor(withText('Service forgotten.'), 'the forgotten status')
      const prefs = await adb('shell', 'run-as', PACKAGE, 'cat', 'shared_prefs/service.xml').catch(() => '')
      assert.ok(!/name="(address|key|info)"/.test(prefs) && !prefs.includes('fixture-key'), 'No address, key or information is left in the preferences')
      await shot('9-service-none')
      await tap(await waitFor(withBack, 'Back'))
      await scrolled(withText('No service is connected, so nothing is sent. No account, ads, analytics or tracking.'), 'the privacy line with no service')
      n = mark()
      await tap(await scrolled(withText('Find routes'), 'Find routes'))
      await waitFor(containing('Finding routes needs your own service. Connect one below.'), 'the no-service status')
      assert.equal(mark(), n, 'Find routes with no service sends nothing')
      assert.ok(!(await screen()).some(withText('Find routes online')), 'No consent is asked for a request that cannot be made')
      await scrolled(withText('Connect your service'), 'the card')
      await shot('9-plan-no-service')
      pass('Forget removes the address and key, the plan says no service is connected, and Find routes sends nothing')

      // The typed form: a short key is refused in words with nothing sent, and the field hides it.
      await tap(await scrolled(button('Connect'), 'Connect on the card'))
      await tap(await waitFor(withText('Enter the address and key'), 'the toggle'))
      const fields = (await screen()).filter((x) => x.class === 'android.widget.EditText')
      assert.equal(fields.length, 2, 'Address and key fields')
      await tap(fields[1])
      await adb('shell', 'input', 'text', 'abc')
      const hidden = (await screen()).filter((x) => x.class === 'android.widget.EditText')[1]
      assert.equal(hidden.password, 'true', 'The key field is a password field')
      await keyboardDown()
      n = mark()
      await tap(await scrolled(button('Connect'), 'Connect'))
      await waitFor(withText('This key is not complete. Paste it again, or open the pairing link.'), 'the key shape error')
      assert.equal(mark(), n, 'A short key sends nothing')
      await shot('9-service-form-error')
      // And a link back to the fixture key puts the service back, as the first pairing did.
      mockState.key = fixtureKey
      await open(connectLink(fixtureKey))
      await waitFor(dialogTitled('Connect to ' + svcHost), 'the connect consent')
      assert.ok(!(await screen()).some(containing('Your current service')), 'Nothing is replaced when none is set')
      await tap(await waitFor(isYes, 'Connect'))
      await waitFor(withText('Connected to ' + svcHost + '.'), 'the connection')
      await top()
      await waitFor(withText('Ending 0000'), 'the key, by its last four')
      pass('a short key is refused in words with nothing sent, the key field hides it, and a link pairs a service that was forgotten')

      // Stage 4: a pairing link, cold and warm, and as the service's page hands it over with the package named.
      const asked = async (words) => {
        await waitFor(dialogTitled('Connect to ' + svcHost), words)
        assert.ok((await screen()).some(containing('One request with your service key')), 'The consent says what is sent')
      }
      await adb('shell', 'am', 'force-stop', PACKAGE)
      n = mark()
      await open(connectLink(fixtureKey))
      await asked('the connect consent, from a cold start')
      assert.equal(mark(), n, 'A link sends nothing before the consent')
      await tap(await waitFor(isNo, 'Not now'))
      await waitFor(withText('Not connected. Nothing was sent.'), 'the refusal status')
      // Warm: the app is running and its screen is the service.
      await open(connectLink(fixtureKey))
      await asked('the connect consent, with the app running')
      await tap(await waitFor(isNo, 'Not now'))
      // The page's own hand-off: an intent URI naming the package, the key as an extra and never in the data.
      const handoff = `intent://pair#Intent;scheme=evenway;package=${PACKAGE};S.service=${encodeURIComponent('http://127.0.0.1:' + port + '/rendezvous/')};S.key=${fixtureKey};end`
      await adb('shell', 'am', 'start', '-W', `'${handoff}'`)
      await asked('the connect consent, from the page hand-off')
      await tap(await waitFor(isYes, 'Connect'))
      await waitFor(withText('Connected to ' + svcHost + '.'), 'the connection')
      assert.equal(since(n).filter((c) => c.path === '/rendezvous/info.json').length, 1, 'One request, after the consent')
      pass('an evenway link opens the Connect consent cold and warm, and the page hand-off carries the key as an extra; nothing is sent first')
    } finally {
      other.close()
      mockState.redirectTo = null
      mockState.key = fixtureKey
      mockState.features = everything
    }
  }

  // ---------- The street map ----------
  {
    const nodeCore = await loadCore(readFileSync(new URL('../web/core.wasm', import.meta.url)))
    const tilesIn = (list) => list.filter((c) => c.path.startsWith('/rendezvous/tiles/') || c.path === '/rendezvous/api/tiles')
    const hooks = async (what) =>
      (await adb('logcat', '-d', '-s', 'NavMap:I'))
        .split('\n')
        .map((l) => l.match(/NavMap\s*: (\{.*\})/)?.[1])
        .filter(Boolean)
        .map((t) => JSON.parse(t))
        .filter((h) => h.what === what)
        .map((h) => h.value)
    const lastCamera = async () => (await hooks('camera')).at(-1)
    const until = async (test, what, timeout = 40000) => {
      for (const end = Date.now() + timeout; Date.now() < end; await sleep(500)) {
        const hit = await test()
        if (hit) return hit
      }
      throw Error('Timed out waiting for ' + what)
    }
    const launch = async (...extra) => {
      await adb('shell', 'am', 'force-stop', PACKAGE)
      await adb('logcat', '-c')
      await adb('shell', 'am', 'start', '-W', '-n', PACKAGE + '/dev.forgesworn.navigation.app.MainActivity', ...extra)
      await waitFor(withText('Find routes'), 'the plan screen')
    }
    const toRoutes = async () => {
      await tap(await field(0))
      await adb('shell', 'input', 'text', `${senedd.lat},${senedd.lon}`)
      await tap(await waitFor(containing('Typed coordinates'), 'the destination match'))
      await waitFor((n) => n.class === 'android.widget.EditText' && n.text === '51.46430, -3.16310', 'the chosen destination')
      await tap(await field(1))
      await adb('shell', 'input', 'text', `${castle.lat},${castle.lon}`)
      await tap(await waitFor(containing('Typed coordinates'), 'the start match'))
      await keyboardDown()
      await tap(await waitFor(withText('Find routes'), 'Find routes'))
      await waitFor(withText('Find routes online'), 'the route consent')
      await tap(await waitFor(isYes, 'Find routes'))
      await waitFor(containing('Routes to '), 'the routes screen')
    }
    const strays = { hits: 0 }
    const other = createNetServer((socket) => (strays.hits++, socket.destroy()))
    await new Promise((done) => other.listen(0, '127.0.0.1', done))
    const strayPort = String(other.address().port)
    await adb('reverse', 'tcp:' + strayPort, 'tcp:' + strayPort)
    try {
      // Launch is silent with the street map offered; the pill opens a consent, and Not now sends and keeps nothing.
      await launch()
      let n = calls.length
      await sleep(5000)
      assert.equal(calls.length, n, 'Launch sends nothing, with a service that offers the street map')
      await toRoutes()
      n = calls.length
      assert.equal(tilesIn(calls).length, 0, 'No square is asked for before the person agrees')
      const pillNode = await waitFor(withText('Street map'), 'the Street map pill')
      assert.ok((await screen()).every((x) => !/MapView|TextureView|SurfaceView/.test(x.class ?? '')), 'Nothing from the map view is on screen for a screen reader')
      await tap(pillNode)
      await waitFor(dialogTitled('Show the street map'), 'the street map consent')
      const asked = (await screen()).map((x) => x.text ?? '')
      for (const label of ['Sent to', 'What is sent', 'Whoever runs this service sees', 'While you follow a route', 'On this device', 'Remembered']) assert.ok(asked.includes(label), 'The consent has the fact ' + label)
      assert.ok(asked.some((t) => t.includes('127.0.0.1')), 'The consent names the service it sends to')
      await shot('10-consent-tiles')
      await tap(await waitFor(isNo, 'Not now'))
      await waitFor(withText('Street map off. Nothing was sent.'), 'the refusal status')
      assert.equal(calls.length, n, 'Not now sends nothing')
      await launch()
      await toRoutes()
      await waitFor(withText('Street map'), 'the pill, still offered after a refusal')
      assert.ok(!(await screen()).some(dialogTitled('Show the street map')), 'The consent does not open by itself')
      assert.equal(tilesIn(calls).length, 0)
      pass('the street map is offered by the pill with its consent; Not now sends nothing and is not remembered; the map view is hidden from screen readers')

      // Show street map: squares are asked for with the key and the app's own user agent, and roads are drawn.
      n = calls.length
      await tap(await waitFor(withText('Street map'), 'the pill'))
      await tap(await waitFor(isYes, 'Show street map'))
      const drawn = await until(async () => (await lastCamera())?.roads >= 10 && (await lastCamera()), 'ten road features drawn', 60000)
      const fetched = tilesIn(calls.slice(n)).filter((c) => c.path.startsWith('/rendezvous/tiles/islands/'))
      assert.ok(fetched.length > 0, 'Squares were fetched from the service')
      for (const c of tilesIn(calls.slice(n))) {
        assert.equal(c.headers.authorization, 'Bearer ' + fixtureKey, 'Every square request carries the key')
        assert.equal(c.headers['user-agent'], 'Navigate', 'and the app user agent, not the map library: ' + c.path)
        assert.ok(!c.path.includes(fixtureKey))
      }
      assert.equal(drawn.refused, 0, 'The request layer refused nothing')
      await waitFor(withText('Street map on.'), 'the status')
      await sleep(1500)
      await shot('10-routes-street-map')
      // Comparing is silent: choosing another option asks for nothing and does not move the camera.
      const calm = calls.length
      const camera = await lastCamera()
      const cards = (await screen()).filter((x) => x.checkable === 'true' && /^\d+ min, /.test(x.text ?? ''))
      await tap(cards[1])
      await sleep(800)
      await tap((await screen()).filter((x) => x.checkable === 'true' && /^\d+ min, /.test(x.text ?? ''))[0])
      await sleep(1500)
      assert.equal(calls.length, calm, 'Choosing another option asks for nothing')
      const after = await lastCamera()
      assert.deepEqual([after.lat, after.lon, after.zoom], [camera.lat, camera.lon, camera.zoom], 'and does not move the camera')
      pass('the consent turns on a real street map: squares carry the key and the app user agent, ten or more road features are drawn, and comparing routes is silent')

      // Start: one corridor, named in the consent, from the route alone; then guidance asks for nothing.
      const batches = () => calls.filter((c) => c.path === '/rendezvous/api/tiles')
      const mark = calls.length
      await tap(await waitFor(withText('Start'), 'Start'))
      await waitFor(withText('Follow with your location'), 'the guidance consent')
      assert.ok((await screen()).some(containing('The map along the route is fetched in one go')), 'The consent names the corridor')
      await tap(await waitFor(isYes, 'Start guidance'))
      await tap(await waitFor((x) => /permission_allow_foreground_only_button|permission_allow_one_time_button/.test(x['resource-id'] ?? ''), 'the location permission prompt').catch(() => ({ bounds: '[0,0][1,1]' })))
      await waitFor(containing('Waiting for your position'), 'the guidance screen', 40000)
      const done = await until(async () => (await hooks('corridor')).at(-1), 'the corridor', 60000)
      assert.equal(done.failed, false, 'The corridor was fetched')
      const sentBatches = calls.slice(mark).filter((c) => c.path === '/rendezvous/api/tiles').map((c) => JSON.parse(c.body)).filter((b) => b.zoom)
      assert.ok(sentBatches.length > 0 && sentBatches.every((b) => [10, 12, 14, 15].includes(b.zoom) && b.tiles.length <= 128), 'Batches are at the four levels, at most 128 squares each')
      const route = bayDrives().paths[0]
      assert.deepEqual(sentBatches.flatMap((b) => b.tiles.map(([x, y]) => [b.zoom, x, y])), nodeCore.mapCorridor(route), 'The batches are the core corridor, in order')
      assert.ok(tilesIn(calls.slice(mark)).every((c) => c.headers.authorization === 'Bearer ' + fixtureKey && c.headers['user-agent'] === 'Navigate'))
      const driveFrom = calls.length
      const drive = prepareTrack(route)
      for (let m = 0; m <= 240; m += 30) {
        await adb('emu', 'geo', 'fix', String(drive.pointAt(m)[1]), String(drive.pointAt(m)[0]))
        await sleep(1100)
      }
      await until(async () => (await lastCamera())?.roads > 0, 'a road at the position', 30000)
      const guided = await lastCamera()
      assert.equal(guided.connected, false, 'MapLibre is switched off from the network while guiding')
      assert.equal(calls.length, driveFrom, 'Following a route sends nothing')
      assert.equal(guided.refused, 0)
      await shot('10-guide-street-map')
      pass('Start fetches one corridor, named in the consent and equal to the core list, with the key; then a drive sends nothing, MapLibre is disconnected, and roads are drawn at the position')
      await tap(await waitFor(withText('Stop'), 'Stop'))

      // A failed corridor keeps guidance whole: one failed batch, no retry, the caption, and the route line.
      tileMock.fail = 500
      await waitFor(containing('Routes to '), 'the routes screen')
      const failFrom = calls.length
      await tap(await waitFor(withText('Start'), 'Start'))
      await tap(await waitFor(isYes, 'Start guidance'))
      await waitFor(containing('Waiting for your position'), 'the guidance screen', 40000)
      await waitFor(withText('Street map not loaded. Guidance continues on the route line.'), 'the failure caption', 40000)
      await sleep(1500)
      assert.equal(calls.slice(failFrom).filter((c) => c.path === '/rendezvous/api/tiles').length, 1, 'Exactly one failed batch and no retry')
      await shot('10-guide-map-failed')
      tileMock.fail = null
      await tap(await waitFor(withText('Stop'), 'Stop'))
      pass('a failed corridor shows its caption, makes one failed request and no retry, and guidance carries on over the route line')

      // Hardening: a redirect from the service is never followed.
      await launch()
      tileMock.redirect = 'http://127.0.0.1:' + strayPort + '/t'
      await toRoutes()
      await waitFor(withText('Some of the street map did not load.'), 'the redirect caption', 40000)
      assert.equal(strays.hits, 0, 'A redirect to another host is never followed')
      tileMock.redirect = null
      pass('a redirect from the service is not followed, with no connection to the other host')

      // A refused key on tiles: the key-refused card, and no further squares.
      await launch()
      tileMock.keyRefused = true
      await toRoutes()
      await sleep(4000)
      const first = tilesIn(calls).filter((c) => c.path.startsWith('/rendezvous/tiles/')).length
      await sleep(3000)
      assert.equal(tilesIn(calls).filter((c) => c.path.startsWith('/rendezvous/tiles/')).length, first, 'After a refused key no further square is asked for')
      tileMock.keyRefused = false
      pass('a refused key on a square stops further tile requests')
    } finally {
      other.close()
      await adb('reverse', '--remove', 'tcp:' + strayPort).catch(() => {})
      tileMock.fail = tileMock.redirect = null
      tileMock.keyRefused = false
    }
  }
  if (gallery) await runGallery()
  console.log('Android app check: ' + results.length + ' of ' + results.length + ' steps pass on ' + process.env.ANDROID_SERIAL)
} finally {
  if (airplane) await online(airplane).catch(() => {})
  await adb('shell', 'cmd', 'uimode', 'night', wasNight).catch(() => {})
  if (wasLocation === 'false') await adb('shell', 'cmd', 'location', 'set-location-enabled', 'false').catch(() => {})
  await adb('uninstall', PACKAGE).catch(() => {})
  await adb('reverse', '--remove', 'tcp:' + port).catch(() => {})
  server.close()
}
