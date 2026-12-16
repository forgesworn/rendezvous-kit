// Builds the iOS app with Xcode from native/ios: a debug build with a
// placeholder bundle id, no team and no signing. native/ios/project.yml is
// the source of Navigate.xcodeproj; when XcodeGen is installed the project is
// regenerated from it first, so the committed copy stays current.
//
//   node navigation/scripts/ios-app.mjs [--release | --service URL] [--check [--gallery]]
//
// With no options this is a public build: Release configuration, no service built in,
// and the person connects one inside the app, over HTTPS only. --service URL, or the
// untracked navigation/local/service.json (address and key), makes a test build that
// seeds that service once on its first launch, in the Debug configuration. --release
// builds the Release configuration and refuses both, so a release never carries a
// service or a key. The seed travels in an xcconfig file under native/build, never on
// a command line or in the project.
// Without --check it builds for iPhone, unsigned. --check runs the UI test on
// the booted simulator IOS_SIMULATOR names, and only that one: it drives the
// app from search to arrival against a mocked service on this Mac, then
// checks everything the service received. It removes the app afterwards.
// With --gallery it then runs GalleryTests: every design state, built by the
// app from fixture bytes given to the real core (debug builds only), in each
// orientation, appearance and text size, with an accessibility audit of each.
// IOS_SIMULATOR_IPAD names a booted iPad simulator to repeat the walk on;
// GALLERY_DEVICES (iphone, ipad) narrows it, and GALLERY_STATES, _ORIENTS, _MODES and _SIZES
// narrow what is photographed.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { leakedPaths } from './build.mjs'
import { bayDrives, bayLanes, bayStops, bayStopsBulletin, bayWalks, bulletin, castle, metres, scottishWorks, senedd, trip } from './fixtures.mjs'
import { loadCore } from '../web/core.js'
import { prepareTrack } from '../../map-kit/index.js'
import { galleryFixtures, routerErrors } from './gallery-fixtures.mjs'
import { everything, fixtureKey, info as serviceInfo, keyed, partial, rotatedKey } from './service-fixtures.mjs'
import { localService } from './local-service.mjs'

const here = fileURLToPath(new URL('..', import.meta.url))
const ios = resolve(here, 'native/ios')
const out = resolve(here, 'native/build/ios-app')
const args = process.argv.slice(2)
const check = args.includes('--check')
const gallery = args.includes('--gallery')
if (gallery && !check) throw Error('--gallery runs only with --check')
const release = args.includes('--release')
const named = args.indexOf('--service') >= 0 ? args[args.indexOf('--service') + 1] : undefined
if (args.length !== Number(check) + Number(gallery) + Number(release) + (named === undefined ? 0 : 2)) throw Error('usage: ios-app.mjs [--release | --service URL] [--check [--gallery]]')
if (check && (named || release)) throw Error('--check uses its own mocked service and a Debug build')
// A release carries no service and no key: neither --service nor the untracked file is allowed beside it.
if (release && (named !== undefined || existsSync(resolve(here, 'local/service.json')))) {
  throw Error('A release build carries no service. Remove --service, and move navigation/local/service.json aside, then build again.')
}
const BUNDLE = 'dev.forgesworn.navigation.placeholder'
const sim = process.env.IOS_SIMULATOR
if (check && !sim) throw Error('Set IOS_SIMULATOR to the booted simulator to check on')
// A whole identifier, booted: a fragment of one, or a name, could pick another simulator.
const isBooted = (id) => execFileSync('xcrun', ['simctl', 'list', 'devices', 'booted'], { encoding: 'utf8' }).includes('(' + id + ') (Booted)')
if (check && !isBooted(sim)) throw Error('Simulator ' + sim + ' is not booted (name it by its identifier)')
const run = (cmd, argv, options = {}) => execFileSync(cmd, argv, { stdio: 'inherit', ...options })

// The mocked service must be listening before the build names its port.
// GET /__calls answers with what it has received, for the UI test to read.
const calls = []
let server
// A new route asked for off route: the first fails, the next rejoins the first drive.
const rejoin = (from) => trip(
  [from, [51.476, -3.17], [51.47, -3.168], [51.4651, -3.1641], [51.4643, -3.1632]],
  [
    { type: 2, text: 'Head west to rejoin Bute Street.', street: 'Bute Street' },
    { type: 15, text: 'Turn left onto Bute Place.', street: 'Bute Place' },
    { type: 8, text: 'Continue onto Pierhead Street.', street: 'Pierhead Street' },
    { type: 8, text: 'Continue.', street: 'Pierhead Street' },
    { type: 4, text: 'You have arrived at your destination.' },
  ],
)
// A road route that starts 135 m from its start and ends 127 m short of its destination, and its two walks.
const walks = bayWalks()
let reroutes = 0
let down = false
// A trip with two stops (bayStops), each leg answered by both of its ends. The test can make one leg fail with the
// router's own refusal, or hold one leg's answer back until it is released, and reads how many were in flight at once.
const stopsFix = bayStops()
const stopsCore = await loadCore(readFileSync(resolve(here, 'web/core.wasm')))
const legPaths = stopsFix.legs.map((l) => stopsCore.plan(l.request, JSON.stringify(l.response)).summary()[0].path)
const tripMock = { fail: null, hold: null, inflight: 0, peak: 0, bulletin: false }
// The mocked service answers as the real front door does: the exact key, else 401 before anything else.
const mockState = { key: fixtureKey, features: everything, infoStatus: 200, redirectTo: null }
// A second service on localhost (another host), answering with its own key, and a listener that a redirect would
// name: it must never be contacted.
const otherState = { key: rotatedKey, status: 200 }
const otherCalls = []
let other
let third = 0
let thirdServer
const featureSets = { full: everything, partial, none: {} }
// The service's own file, and whether the Keychain holds a key, as the simulator keeps them in the app's container.
const storedService = () => {
  try {
    const container = execFileSync('xcrun', ['simctl', 'get_app_container', sim, BUNDLE, 'data'], { encoding: 'utf8' }).trim()
    const support = join(container, 'Library/Application Support')
    const file = join(support, 'service.json')
    const held = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
    const probe = existsSync(join(support, 'service-probe.json')) ? JSON.parse(readFileSync(join(support, 'service-probe.json'), 'utf8')) : {}
    const attrs = existsSync(file) ? execFileSync('xattr', ['-l', file], { encoding: 'utf8' }) : ''
    return { address: held.address ?? null, info: held.info != null, seeded: held.seeded ?? false, excluded: attrs.includes('com_apple_backup_excludeItem'), keychain: probe.keychain ?? null, leaksKey: existsSync(file) && readFileSync(file, 'utf8').includes('fixture-key') }
  } catch (e) {
    return { error: String(e.message) }
  }
}
// The saved file is read as the simulator keeps it: under the app's data container, in Application Support.
const savedFile = () => {
  try {
    const container = execFileSync('xcrun', ['simctl', 'get_app_container', sim, BUNDLE, 'data'], { encoding: 'utf8' }).trim()
    const file = join(container, 'Library/Application Support/saved-journey.json')
    if (!existsSync(file)) return { exists: false }
    // Excluded from backups sets this attribute on the file.
    const attrs = execFileSync('xattr', ['-l', file], { encoding: 'utf8' })
    return { exists: true, excluded: attrs.includes('com_apple_backup_excludeItem') }
  } catch (e) {
    return { exists: false, error: String(e.message) }
  }
}
if (check) {
  // The bay drives, the first with lane diagrams from the gateway's lane pass.
  const { response } = bayLanes()
  server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    if (req.url === '/__calls') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(calls))
    // Control for the UI test: the service refuses every request while it is down.
    if (req.url === '/__down' || req.url === '/__up') return (down = req.url === '/__down'), res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}')
    // The service the app keeps: its address, whether the Keychain holds a key (never the key), and its backup flag.
    if (req.url === '/__stored') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(storedService()))
    // Control for the service steps: /__service?key=rotated|fixture&features=full|partial|none&info=401&redirect=1|0
    if (req.url.startsWith('/__service')) {
      const q = new URL(req.url, 'http://mock').searchParams
      if (q.has('key')) mockState.key = q.get('key') === 'rotated' ? rotatedKey : fixtureKey
      if (q.has('features')) mockState.features = featureSets[q.get('features')]
      if (q.has('info')) mockState.infoStatus = Number(q.get('info'))
      if (q.has('redirect')) mockState.redirectTo = q.get('redirect') === '1' ? 'http://localhost:' + thirdServer.address().port + '/x' : null
      if (q.has('other')) otherState.status = Number(q.get('other'))
      return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ third, other: otherCalls.length }))
    }
    if (req.url === '/__other') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(otherCalls))
    // The saved route's file in the app's own folder, and whether it is excluded from backups.
    if (req.url === '/__saved') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(savedFile()))
    // Control for the trip test: /__trip?fail=1 refuses leg 2 (-1 stops), ?hold=1 keeps leg 2's answer back, ?release lets it go, ?reset clears the peak.
    if (req.url.startsWith('/__trip')) {
      const q = new URL(req.url, 'http://mock').searchParams
      if (q.has('fail')) tripMock.fail = Number(q.get('fail')) >= 0 ? Number(q.get('fail')) : null
      if (q.has('hold')) tripMock.hold = Number(q.get('hold')) >= 0 ? { leg: Number(q.get('hold')), gate: new Promise((r) => (tripMock.release = r)), passed: false } : null
      if (q.has('release')) tripMock.release?.()
      if (q.has('reset')) tripMock.peak = 0
      // ?bulletin=1 serves the trip's own Traffic Wales snapshot (one report on leg 1's first option, one on leg 3).
      if (q.has('bulletin')) tripMock.bulletin = q.get('bulletin') === '1'
      return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ peak: tripMock.peak, passed: tripMock.hold?.passed ?? null }))
    }
    const entry = { path: req.url, method: req.method, headers: req.headers, body: Buffer.concat(chunks).toString(), authorized: keyed(req.headers, mockState.key) }
    calls.push(entry)
    if (down) return req.socket.destroy()
    if (!entry.authorized) return res.writeHead(401, { 'WWW-Authenticate': 'Bearer' }).end()
    if (mockState.redirectTo && (req.url === '/rendezvous/api/route' || req.url === '/rendezvous/info.json')) return res.writeHead(302, { Location: mockState.redirectTo }).end()
    if (req.url === '/rendezvous/info.json' && req.method === 'GET')
      return mockState.infoStatus === 200
        ? res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(serviceInfo({ features: mockState.features })))
        : res.writeHead(mockState.infoStatus).end()
    // The two shared traffic files, as the planner serves them.
    const file = (value) => res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(value))
    if (req.url === '/rendezvous/traffic/wales-v1.json' && req.method === 'GET') return file(tripMock.bulletin ? bayStopsBulletin(Date.now() - 60000) : bulletin(Date.now() - 60000))
    if (req.url === '/rendezvous/traffic/scotland-v1.json' && req.method === 'GET') return file(scottishWorks(Date.now() - 4 * 3600000))
    // The planner's full lists, whole, so the bounds are those of the real files.
    if (['/rendezvous/map/venues.json.gz', '/rendezvous/map/streets.bin.gz'].includes(req.url) && req.method === 'GET')
      return res.writeHead(200, { 'Content-Type': 'application/gzip' }).end(readFileSync(resolve(here, '../docs/map', req.url.split('/').at(-1))))
    if (req.url === '/rendezvous/api/route' && req.method === 'POST') {
      const sent = JSON.parse(calls.at(-1).body)
      const [from] = sent.locations
      // A walk check: the walk between the start and the road, or the road and the destination.
      if (sent.costing === 'pedestrian') {
        const walk = metres([from.lat, from.lon], [walks.request.from.lat, walks.request.from.lon]) < 1 ? walks.firstWalk : walks.walk
        return res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(walk.response))
      }
      // A leg of the trip with stops, found by both of its ends.
      const near = (a, b) => metres([a.lat, a.lon], [b.lat, b.lon]) < 5
      const leg = stopsFix.legs.findIndex((l) => near(l.request.from, sent.locations[0]) && near(l.request.to, sent.locations[1]))
      if (leg >= 0) {
        tripMock.peak = Math.max(tripMock.peak, ++tripMock.inflight)
        res.on('close', () => tripMock.inflight--)
        if (tripMock.hold?.leg === leg) {
          await tripMock.hold.gate
          tripMock.hold.passed = true
        }
        if (tripMock.fail === leg) return res.writeHead(routerErrors.noPath.status, { 'Content-Type': 'application/json' }).end(JSON.stringify(routerErrors.noPath.body))
        return res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(stopsFix.legs[leg].response))
      }
      // The journey with walks: its road starts 135 m from its start and ends 127 m short.
      if (metres([from.lat, from.lon], [walks.request.from.lat, walks.request.from.lon]) < 1)
        return res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(walks.response))
      if (metres([from.lat, from.lon], [castle.lat, castle.lon]) > 400 && ++reroutes === 1) return res.writeHead(503).end()
      const answer = reroutes > 1 ? { trip: rejoin([from.lat, from.lon]).trip } : response
      return res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(answer))
    }
    res.writeHead(404).end()
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  // Another service, on another host name: it answers /rendezvous/info.json for its own key only.
  other = createServer((req, res) => {
    otherCalls.push({ path: req.url, authorized: keyed(req.headers, otherState.key) })
    if (!keyed(req.headers, otherState.key) || otherState.status === 401) return res.writeHead(401).end()
    if (req.url === '/rendezvous/info.json') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(serviceInfo({ name: 'Other', features: partial })))
    res.writeHead(404).end()
  })
  await new Promise((done) => other.listen(0, done))
  thirdServer = createServer((req, res) => (third++, res.writeHead(200).end()))
  await new Promise((done) => thirdServer.listen(0, done))
}
// What the first launch seeds: the check's mocked service with the fixture key, a test build's own service, or
// nothing at all (a public build carries no service).
const seed = check ? { address: 'http://127.0.0.1:' + server.address().port + '/rendezvous/', key: fixtureKey } : release ? null : localService(named)

// The core for iPhone and the simulator, with local paths remapped.
run('node', [resolve(here, 'scripts/native.mjs'), 'ios'])
const which = (tool) => { try { return execFileSync('which', [tool], { encoding: 'utf8' }).trim() } catch { return '' } }
if (which('xcodegen')) run('xcodegen', ['generate', '--quiet', '--spec', join(ios, 'project.yml')], { cwd: ios })
else console.log('XcodeGen is not installed; building the committed project')
for (const file of ['project.pbxproj', 'xcshareddata/xcschemes/Navigate.xcscheme']) {
  const path = join(ios, 'Navigate.xcodeproj', file)
  const leaks = leakedPaths(readFileSync(path))
  if (leaks.length) throw Error(path + ' names local paths: ' + leaks.join(', '))
}
mkdirSync(out, { recursive: true })
// The check's build counts 10 seconds as an old start and 8 away as a long absence. The seed (and, for the check,
// the loopback flag) goes in an xcconfig file, so an address and key are never on a command line or in the project.
// `//` starts a comment in an xcconfig, and `$()` breaks it up.
const setting = (value) => value.replaceAll('//', '/$()/')
const config = [
  ...(seed ? ['NAV_SEED_SERVICE = ' + setting(seed.address), 'NAV_SEED_KEY = ' + seed.key] : []),
  ...(check ? ['NAV_LOOPBACK = YES', 'NAV_STALE_START = 10', 'NAV_IDLE_VISIT = 8'] : []),
  ...(process.env.GUIDE_URL ? ['NAV_GUIDE_URL = ' + setting(process.env.GUIDE_URL)] : []),
]
const xcconfig = join(out, 'service.xcconfig')
writeFileSync(xcconfig, config.join('\n') + '\n', { mode: 0o600 })
// A seeded (test or check) build is Debug; a public or release build is Release, which cannot read a seed at all.
const configuration = seed ? 'Debug' : 'Release'
const xcodebuild = ['-project', join(ios, 'Navigate.xcodeproj'), '-scheme', 'Navigate', '-configuration', configuration, '-derivedDataPath', join(out, 'derived'), '-xcconfig', xcconfig]

if (!check) {
  run('xcodebuild', ['build', ...xcodebuild, '-sdk', 'iphoneos', '-destination', 'generic/platform=iOS', 'CODE_SIGNING_ALLOWED=NO', '-quiet'])
  // What the build carries, read back from its own Info.plist: the key is never printed.
  const plist = join(out, 'derived/Build/Products', configuration + '-iphoneos/Navigate.app/Info.plist')
  const read = (key) => { try { return execFileSync('plutil', ['-extract', key, 'raw', '-o', '-', plist], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() } catch { return null } }
  const carried = { service: read('NavigationSeedService'), key: read('NavigationSeedKey'), loopback: read('NavigationLoopback'), localNetworking: read('NSAppTransportSecurity') }
  if (!seed) assert.ok(!carried.service && !carried.key, 'A public or release build carries no service and no key')
  assert.ok(!carried.loopback && carried.localNetworking === null, 'Only the check build allows plain http to this device')
  console.log('iOS app: built for iPhone, unsigned, ' + configuration + ', ' + (seed ? 'seeds its own service once' : 'no service built in'))
  process.exit(0)
}

// The drive the UI test follows, in three stages: towards the first turn,
// about 270 m along; through the roundabout; then on to the end.
const path = bayDrives().paths[0]
const track = prepareTrack(path)
const along = (from, to, step, on = track) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => on.pointAt(from + i * step))
// Off route east of the drive, 420 m along; the new route starts from the last of these.
const [lat0, lon0] = track.pointAt(420)
const away = Array.from({ length: 6 }, (_, k) => [lat0, lon0 + (250 + k * 10) / 69000])
const fresh = prepareTrack(rejoin(away.at(-1)).path)
writeFileSync(join(out, 'track.json'), JSON.stringify({
  first: along(0, 150, 30),
  second: along(180, 330, 30),
  away,
  // The simulator does not deliver an unchanged position again, so a further fix is a few metres on.
  again: [[away.at(-1)[0] + 0.00002, away.at(-1)[1]]],
  // Arrival takes two fixes at the end, a few metres apart for the same reason.
  rest: [...along(0, fresh.lengthMetres - 10, 60, fresh), fresh.pointAt(fresh.lengthMetres - 6), fresh.pointAt(fresh.lengthMetres - 3), path.at(-1)],
  // The roads of the trip's second and third legs, each ending with fixes a few metres apart.
  ...Object.fromEntries([['leg2', legPaths[1], 100], ['leg3', legPaths[2], 220]].map(([key, p, step]) => {
    const t = prepareTrack(p)
    return [key, [...along(0, t.lengthMetres - 10, step, t), t.pointAt(t.lengthMetres - 6), t.pointAt(t.lengthMetres - 3), p.at(-1)]]
  })),
  // The three stages of the journey with walks, each ending with fixes a few metres apart.
  ...Object.fromEntries([['firstWalk', walks.firstWalk.path, 20], ['road', path, 80], ['finalWalk', walks.walk.path, 20]].map(([key, p, step]) => {
    const t = prepareTrack(p)
    return [key, [...along(0, t.lengthMetres - 10, step, t), t.pointAt(t.lengthMetres - 6), t.pointAt(t.lengthMetres - 3), p.at(-1)]]
  })),
}))
const shots = join(out, 'screens')
mkdirSync(shots, { recursive: true })

const ipad = process.env.IOS_SIMULATOR_IPAD
if (check && gallery && ipad && !isBooted(ipad)) throw Error('Simulator ' + ipad + ' is not booted (name it by its identifier)')
const simctl = (...argv) => { try { execFileSync('xcrun', ['simctl', ...argv], { stdio: 'ignore' }) } catch {} }
simctl('uninstall', sim, BUNDLE)
simctl('privacy', sim, 'reset', 'all', BUNDLE)
// The appearance the simulator had, put back afterwards.
const wasAppearance = check ? execFileSync('xcrun', ['simctl', 'ui', sim, 'appearance'], { encoding: 'utf8' }).trim() : 'light'
simctl('ui', sim, 'appearance', 'light')
// The simulator keeps the last position it was given, from an earlier run.
simctl('location', sim, 'clear')
// Asynchronous, so the mocked service keeps answering while a test runs.
const runTests = (only, destination, extra = {}) => new Promise((done, fail) => {
    const child = spawn('xcodebuild', ['test', ...xcodebuild, '-only-testing:NavigateUITests/' + only, '-destination', 'id=' + destination], {
      env: {
        ...process.env,
        ...extra,
        TEST_RUNNER_NAV_MOCK: 'http://127.0.0.1:' + server.address().port + '/',
        // Another service on another host name, and the listener a redirect names.
        TEST_RUNNER_NAV_OTHER: 'http://localhost:' + other.address().port + '/rendezvous/',
        TEST_RUNNER_NAV_THIRD: String(thirdServer.address().port),
        TEST_RUNNER_NAV_KEY: fixtureKey,
        TEST_RUNNER_NAV_KEY_ROTATED: rotatedKey,
        TEST_RUNNER_NAV_TO: `${senedd.lat},${senedd.lon}`,
        TEST_RUNNER_NAV_FROM: `${castle.lat},${castle.lon}`,
        TEST_RUNNER_NAV_WALK_TO: `${walks.request.to.lat},${walks.request.to.lon}`,
        TEST_RUNNER_NAV_WALK_FROM: `${walks.request.from.lat},${walks.request.from.lon}`,
        TEST_RUNNER_NAV_TRACK: join(out, 'track.json'),
        // The trip's four points (the start, two stops, the destination) and its stays.
        TEST_RUNNER_NAV_STOPS: JSON.stringify([stopsFix.legs[0].request.from, stopsFix.legs[0].request.to, stopsFix.legs[1].request.to, stopsFix.legs[2].request.to].map((p) => [p.lat, p.lon])),
        TEST_RUNNER_NAV_SCREENS: shots,
      },
    })
    let text = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (text += chunk))
    child.on('error', fail)
    child.on('close', (status) => done({ status, text }))
})
// ---------- Design gallery (--gallery) ----------
async function runGallery() {
  const calling = calls.length
  const fixtures = join(out, 'gallery.json')
  writeFileSync(fixtures, JSON.stringify(galleryFixtures()))
  const wanted = (process.env.GALLERY_DEVICES ?? 'iphone,ipad').split(',')
  const measured = []
  for (const [device, id] of [['iphone', sim], ...(ipad ? [['ipad', ipad]] : [])].filter(([device]) => wanted.includes(device))) {
    const dir = join(out, 'gallery')
    mkdirSync(dir, { recursive: true })
    simctl('privacy', id, 'reset', 'all', BUNDLE)
    // One walk per appearance, each with its own audit file. This simulator ignores a change of system
    // appearance, so the app is asked for dark on its own window.
    const shots = []
    const audits = []
    let failed = null
    for (const mode of (process.env.GALLERY_MODES ?? 'light,dark').split(',')) {
      const walk = await runTests('GalleryTests/testGallery', id, {
        TEST_RUNNER_NAV_GALLERY: fixtures,
        TEST_RUNNER_NAV_GALLERY_OUT: dir,
        TEST_RUNNER_NAV_GALLERY_DEVICE: device,
        TEST_RUNNER_GALLERY_MODES: mode,
        ...Object.fromEntries(['GALLERY_STATES', 'GALLERY_ORIENTS', 'GALLERY_SIZES', 'GALLERY_AUDIT'].filter((k) => process.env[k]).map((k) => ['TEST_RUNNER_' + k, process.env[k]])),
      })
      writeFileSync(join(out, 'gallery-' + device + '-' + mode + '.log'), walk.text)
      shots.push(...walk.text.split('\n').filter((l) => l.startsWith('  gallery ')).map((l) => l.slice(10)))
      const audit = readFileSync(join(dir, 'audit-' + device + '-' + mode + '.txt'), 'utf8')
      audits.push([mode, audit.startsWith('Every')])
      if (walk.status !== 0 && !failed) failed = 'The gallery test failed in ' + mode + ' (see native/build/ios-app/gallery-' + device + '-' + mode + '.log and gallery/audit-' + device + '-' + mode + '.txt)'
    }
    // A shot must be the shape its name says: a tall "landscape" shot is a fault in the walk.
    for (const file of shots) {
      const bytes = readFileSync(join(dir, file))
      assert.equal(bytes.readUInt32BE(16) > bytes.readUInt32BE(20), file.includes('-landscape-'), file + ' is not the shape its name says')
    }
    console.log('Gallery (' + device + '): ' + shots.length + ' screenshots in ' + dir.replace(here, 'navigation/') + '; audit: ' + audits.map(([mode, ok]) => mode + (ok ? ' every shot passes' : ' issues in audit-' + device + '-' + mode + '.txt')).join(', '))
    for (const file of shots) console.log('  ' + file)
    if (failed) throw Error(failed)
    measured.push(...shots)
  }
  // The guidance colours, read back from this run's pixels. The audit's contrast verdicts on guidance
  // are accepted only because this measures them (see GalleryTests); a pair under 7:1 fails the run.
  if (measured.some((f) => /^guide-.*-L-(iphone|ipad)\.png$/.test(f))) {
    writeFileSync(join(out, 'gallery-shots.txt'), measured.join('\n') + '\n')
    execFileSync('node', [join(here, 'scripts', 'contrast-guidance.mjs'), 'ios', join(out, 'gallery'), join(out, 'gallery', 'contrast-guidance.txt'), join(out, 'gallery-shots.txt')], { stdio: 'inherit' })
  }
  assert.equal(calls.length, calling, 'The gallery sent nothing to the service')
}

try {
  const log = await runTests('FlowTests', sim)
  writeFileSync(join(out, 'test.log'), log.text)
  const lines = log.text.split('\n')
  for (const line of lines) if (line.startsWith('  ok  ')) console.log(line)
  if (log.status !== 0) {
    const failures = lines.filter((l) => /error:|failed|Timed out/.test(l)).slice(0, 12)
    throw Error('The UI test failed:\n' + failures.join('\n') + '\nFull log: native/build/ios-app/test.log')
  }

  // What the service received: one route request carrying only the two
  // points, with no cookie, referrer or device detail in its headers.
  const sent = calls.filter((c) => c.path === '/rendezvous/api/route')
  assert.deepEqual(calls.map((c) => c.path).sort(), [
    ...Array(2).fill('/rendezvous/traffic/scotland-v1.json'),
    ...Array(2).fill('/rendezvous/traffic/wales-v1.json'),
    ...Array(6).fill('/rendezvous/api/route'),
    '/rendezvous/map/venues.json.gz',
    '/rendezvous/map/streets.bin.gz',
  ].sort(), 'The routes twice, the two new routes and the two walks asked for, the two shared report files twice and the full lists once: nothing else')
  // The shared files are fetched with GET, no body, and the same fixed headers as a route request without its body.
  for (const c of calls.filter((c) => c.path.includes('/traffic/') || c.path.includes('/map/'))) {
    assert.equal(c.method, 'GET')
    assert.equal(c.body, '')
    const { host: h, ...fixed } = c.headers
    assert.deepEqual(fixed, { authorization: 'Bearer ' + fixtureKey, 'cache-control': 'no-cache', connection: 'keep-alive', accept: '*/*', 'user-agent': 'Navigate', 'accept-language': 'en', 'accept-encoding': 'gzip, deflate' }, 'Only fixed headers are sent')
  }
  console.log('  ok  the report files carry no body and only fixed headers')
  // The new route: from the last position to the route's end, by the same mode, with no alternatives.
  const bodies = sent.map((c) => JSON.parse(c.body))
  assert.equal(bodies.filter((b) => b.costing === 'auto' && b.alternates === undefined).length, 2, 'Two new routes')
  for (const asked of bodies.filter((b) => b.costing === 'auto' && b.alternates === undefined)) {
    assert.deepEqual(Object.keys(asked.locations[0]).sort(), ['lat', 'lon'])
    assert.ok(metres([asked.locations[0].lat, asked.locations[0].lon], away.at(-1)) < 10, 'The new route starts from the last position')
    assert.ok(metres([asked.locations[1].lat, asked.locations[1].lon], path.at(-1)) < 1, "The new route ends at the route's end")
    assert.equal(asked.costing, 'auto')
    assert.equal(asked.alternates, undefined)
  }
  console.log('  ok  each new route carries only the last position and the route end')
  // Each walk check: one walking route, between exactly its two points.
  const checked = bodies.filter((b) => b.costing === 'pedestrian').map((b) => b.locations.map((l) => [l.lat, l.lon]))
  const expected = [[path.at(-1), [walks.request.to.lat, walks.request.to.lon]], [[walks.request.from.lat, walks.request.from.lon], path[0]]]
  assert.equal(checked.length, 2, 'Two walk checks')
  assert.ok(checked.every((pair, i) => pair.length === 2 && pair.every((p, j) => metres(p, expected[i][j]) < 0.5)), 'The final walk, then the first, each with only its two points: ' + JSON.stringify(checked))
  assert.ok(bodies.filter((b) => b.costing === 'pedestrian').every((b) => b.alternates === undefined && b.locations.every((l) => Object.keys(l).sort().join() === 'lat,lon')))
  console.log('  ok  each walk check carries only its two points')
  assert.deepEqual(JSON.parse(sent[0].body).locations, [{ lat: castle.lat, lon: castle.lon }, { lat: senedd.lat, lon: senedd.lon }], 'Only the two points are sent')
  // Every header, pinned: none may vary with the device, its language or its user.
  const { host, 'content-length': length, ...headers } = sent[0].headers
  assert.deepEqual(headers, {
    authorization: 'Bearer ' + fixtureKey,
    'content-type': 'application/json',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
    accept: '*/*',
    'user-agent': 'Navigate',
    'accept-language': 'en',
    'accept-encoding': 'gzip, deflate',
  }, 'Only fixed headers are sent')
  assert.equal(Number(length), Buffer.byteLength(sent[0].body))
  console.log('  ok  the request carries only the two points, and every header is a fixed value')
  // Trips with stops: their own test, after the single route's totals above, so those stay exact.
  const beforeTrips = calls.length
  const trips = await runTests('TripFlowTests', sim)
  writeFileSync(join(out, 'trips.log'), trips.text)
  for (const line of trips.text.split('\n')) if (line.startsWith('  ok  ')) console.log(line)
  if (trips.status !== 0) {
    const failures = trips.text.split('\n').filter((l) => /error:|failed|Timed out/.test(l)).slice(0, 12)
    throw Error('The trips test failed:\n' + failures.join('\n') + '\nFull log: native/build/ios-app/trips.log')
  }
  {
    const made = calls.slice(beforeTrips).filter((c) => c.path === '/rendezvous/api/route').map((c) => ({ c, body: JSON.parse(c.body) }))
    const legOf = (b) => stopsFix.legs.findIndex((l) => b.locations.length === 2 && metres([l.request.from.lat, l.request.from.lon], [b.locations[0].lat, b.locations[0].lon]) < 5 && metres([l.request.to.lat, l.request.to.lon], [b.locations[1].lat, b.locations[1].lon]) < 5)
    // Exactly what the trip test is meant to send: one single route (the first leg's two points), then legs 1-2 (a failing
    // leg 2), 1-2 (cancelled while leg 2 is held), 1-3 (found) and 1-3 again in the second visit; a refused stops
    // consent sends none. Leg 1's two walk checks; the refused leg 2 walk check sends nothing. Nothing else on any path.
    // The traffic check on the trip: the two shared files, fetched twice (the second check asks nothing first), never a request for a leg.
    const others = calls.slice(beforeTrips).filter((c) => c.path !== '/rendezvous/api/route')
    assert.deepEqual(others.map((c) => c.path).sort(), Array(2).fill('/rendezvous/traffic/scotland-v1.json').concat(Array(2).fill('/rendezvous/traffic/wales-v1.json')), 'Nothing but route requests and the two traffic files, twice, was sent by the trip test')
    assert.ok(others.every((c) => c.method === 'GET' && c.body === ''), 'The traffic files are plain GETs with nothing in them')
    const legs = made.filter(({ body }) => body.costing !== 'pedestrian' && legOf(body) >= 0)
    assert.equal(legs.length, 1 + 2 + 2 + 3 + 3, 'Requests for a leg: the single route of the first leg, then 2, 2, 3 and 3')
    assert.equal(made.filter(({ body }) => body.costing === 'pedestrian').length, 2, 'Two walk checks, both on leg 1')
    assert.equal(made.length, legs.length + 2, 'Plus the two walk checks, and nothing else asked the router')
    // Each leg carries its own two points and what a single route carries, with the same fixed headers; runs of legs are in order.
    const singleKeys = Object.keys(JSON.parse(sent[0].body)).sort().join()
    const fixed = { authorization: 'Bearer ' + fixtureKey, 'content-type': 'application/json', 'cache-control': 'no-cache', connection: 'keep-alive', accept: '*/*', 'user-agent': 'Navigate', 'accept-language': 'en', 'accept-encoding': 'gzip, deflate' }
    let expected = 0
    for (const { c, body } of legs) {
      const k = legOf(body)
      assert.ok(k === 0 || k === expected, 'Legs are asked for in travel order; a run that stops early is followed by one that starts again at the first')
      expected = k + 1
      assert.equal(Object.keys(body).sort().join(), singleKeys, 'A leg carries what a single route carries, and nothing else')
      assert.equal(body.locations.length, 2, 'Two points')
      const { host: h, 'content-length': l, ...headers } = c.headers
      assert.deepEqual(headers, fixed, 'Only fixed headers are sent')
    }
    console.log('  ok  the trip sent ' + legs.length + ' leg requests, each with its own two points and only fixed headers, in travel order (' + made.length + ' route requests with the walk checks)')
  }
  // The service setting, on a fresh install so nothing is seeded, and sliced by what the mock has logged so far.
  simctl('uninstall', sim, BUNDLE)
  simctl('privacy', sim, 'reset', 'all', BUNDLE)
  const beforeService = calls.length
  const service = await runTests('ServiceFlowTests', sim)
  writeFileSync(join(out, 'service.log'), service.text)
  for (const line of service.text.split('\n')) if (line.startsWith('  ok  ')) console.log(line)
  if (service.status !== 0) {
    const failures = service.text.split('\n').filter((l) => /error:|failed|Timed out/.test(l)).slice(0, 12)
    throw Error('The service test failed:\n' + failures.join('\n') + '\nFull log: native/build/ios-app/service.log')
  }
  // The key is only ever in the Authorization header: never in a URL, a path or a body, in any test.
  for (const c of calls) {
    assert.ok(!c.path.includes('fixture-key') && !c.body.includes('fixture-key'), 'The key is never in a URL or a body')
    assert.ok(c.authorized || c.path === '/rendezvous/info.json' || c.path === '/rendezvous/api/route', 'Only a refused key was ever turned away')
  }
  assert.ok(calls.slice(0, beforeService).every((c) => c.authorized && c.headers.authorization === 'Bearer ' + fixtureKey), 'Every request of the journeys carried the key')
  console.log('  ok  every request carries the key in its header, and the key is in no URL or body')
  if (gallery) await runGallery()
  console.log('iOS app check: passes on simulator ' + sim)
} finally {
  simctl('uninstall', sim, BUNDLE)
  simctl('ui', sim, 'appearance', /^(light|dark)$/.test(wasAppearance) ? wasAppearance : 'light')
  simctl('location', sim, 'clear')
  server.close()
  other.close()
  thirdServer.close()
}
