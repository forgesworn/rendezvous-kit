// Builds the iOS app with Xcode from native/ios: a debug build with a
// placeholder bundle id, no team and no signing. native/ios/project.yml is
// the source of Navigate.xcodeproj; when XcodeGen is installed the project is
// regenerated from it first, so the committed copy stays current.
//
//   node navigation/scripts/ios-app.mjs [--service URL] [--check]
//
// --service sets the routing and data service (default the ForgeSworn one).
// Without --check it builds for iPhone, unsigned. --check runs the UI test on
// the booted simulator IOS_SIMULATOR names, and only that one: it drives the
// app from search to arrival against a mocked service on this Mac, then
// checks everything the service received. It removes the app afterwards.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { leakedPaths } from './build.mjs'
import { bayDrives, castle, senedd } from './fixtures.mjs'
import { prepareTrack } from '../../map-kit/index.js'

const here = fileURLToPath(new URL('..', import.meta.url))
const ios = resolve(here, 'native/ios')
const out = resolve(here, 'native/build/ios-app')
const args = process.argv.slice(2)
const check = args.includes('--check')
const named = args.indexOf('--service') >= 0 ? args[args.indexOf('--service') + 1] : undefined
if (args.length !== Number(check) + (named === undefined ? 0 : 2)) throw Error('usage: ios-app.mjs [--service URL] [--check]')
if (check && named) throw Error('--check uses its own mocked service')
const BUNDLE = 'dev.forgesworn.navigation.placeholder'
const sim = process.env.IOS_SIMULATOR
if (check && !sim) throw Error('Set IOS_SIMULATOR to the booted simulator to check on')
if (check && !execFileSync('xcrun', ['simctl', 'list', 'devices', 'booted'], { encoding: 'utf8' }).includes(sim)) throw Error('Simulator ' + sim + ' is not booted')
const run = (cmd, argv, options = {}) => execFileSync(cmd, argv, { stdio: 'inherit', ...options })

// The mocked service must be listening before the build names its port.
// GET /__calls answers with what it has received, for the UI test to read.
const calls = []
let server
if (check) {
  const { response } = bayDrives()
  server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    if (req.url === '/__calls') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(calls))
    calls.push({ path: req.url, method: req.method, headers: req.headers, body: Buffer.concat(chunks).toString() })
    if (req.url === '/rendezvous/api/route' && req.method === 'POST')
      return res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(response))
    res.writeHead(404).end()
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
}
const service = check ? 'http://127.0.0.1:' + server.address().port + '/rendezvous/' : named ?? 'https://dl.forgesworn.dev/rendezvous/'
{
  const url = new URL(service)
  const local = url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !local) || url.username || url.password || url.search || url.hash || !url.pathname.endsWith('/'))
    throw Error('Use an HTTPS service URL ending in /, without credentials')
}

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
// The check's build counts 10 seconds as an old start and 8 away as a long absence.
const limits = check ? ['NAV_STALE_START=10', 'NAV_IDLE_VISIT=8'] : []
const xcodebuild = ['-project', join(ios, 'Navigate.xcodeproj'), '-scheme', 'Navigate', '-derivedDataPath', join(out, 'derived'), 'NAV_SERVICE=' + service, ...limits]

if (!check) {
  run('xcodebuild', ['build', ...xcodebuild, '-sdk', 'iphoneos', '-destination', 'generic/platform=iOS', 'CODE_SIGNING_ALLOWED=NO', '-quiet'])
  console.log('iOS app: built for iPhone, unsigned, calling ' + service)
  process.exit(0)
}

// The drive the UI test follows, in three stages: towards the first turn,
// about 270 m along; through the roundabout; then on to the end.
const path = bayDrives().paths[0]
const track = prepareTrack(path)
const along = (from, to, step) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => track.pointAt(from + i * step))
writeFileSync(join(out, 'track.json'), JSON.stringify({
  first: along(0, 150, 30),
  second: along(180, 330, 30),
  // Arrival takes two fixes at the end. The simulator does not deliver an
  // unchanged position again, so the last ones are a few metres apart.
  rest: [...along(360, track.lengthMetres - 10, 60), track.pointAt(track.lengthMetres - 6), track.pointAt(track.lengthMetres - 3), path.at(-1)],
}))
const shots = join(out, 'screens')
mkdirSync(shots, { recursive: true })

const simctl = (...argv) => { try { execFileSync('xcrun', ['simctl', ...argv], { stdio: 'ignore' }) } catch {} }
simctl('uninstall', sim, BUNDLE)
simctl('privacy', sim, 'reset', 'all', BUNDLE)
simctl('ui', sim, 'appearance', 'light')
// The simulator keeps the last position it was given, from an earlier run.
simctl('location', sim, 'clear')
try {
  // Asynchronous, so the mocked service keeps answering while the test runs.
  const log = await new Promise((done, fail) => {
    const child = spawn('xcodebuild', ['test', ...xcodebuild, '-destination', 'id=' + sim], {
      env: {
        ...process.env,
        TEST_RUNNER_NAV_MOCK: 'http://127.0.0.1:' + server.address().port + '/',
        TEST_RUNNER_NAV_TO: `${senedd.lat},${senedd.lon}`,
        TEST_RUNNER_NAV_FROM: `${castle.lat},${castle.lon}`,
        TEST_RUNNER_NAV_TRACK: join(out, 'track.json'),
        TEST_RUNNER_NAV_SCREENS: shots,
      },
    })
    let text = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (text += chunk))
    child.on('error', fail)
    child.on('close', (status) => done({ status, text }))
  })
  writeFileSync(join(out, 'test.log'), log.text)
  const lines = log.text.split('\n')
  for (const line of lines) if (line.startsWith('  ok  ')) console.log(line)
  if (log.status !== 0) {
    const failures = lines.filter((l) => /error:|failed|Timed out/.test(l)).slice(0, 12)
    throw Error('The UI test failed:\n' + failures.join('\n') + '\nFull log: native/build/ios-app/test.log')
  }

  // What the service received: one route request carrying only the two
  // points, with no cookie, referrer or device detail in its headers.
  const sent = calls.filter((c) => c.path.startsWith('/rendezvous/'))
  assert.deepEqual(calls.map((c) => c.path), ['/rendezvous/api/route'], 'One request in all')
  assert.deepEqual(JSON.parse(sent[0].body).locations, [{ lat: castle.lat, lon: castle.lon }, { lat: senedd.lat, lon: senedd.lon }], 'Only the two points are sent')
  // Every header, pinned: none may vary with the device, its language or its user.
  const { host, 'content-length': length, ...headers } = sent[0].headers
  assert.deepEqual(headers, {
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
  console.log('iOS app check: passes on simulator ' + sim)
} finally {
  simctl('uninstall', sim, BUNDLE)
  simctl('ui', sim, 'appearance', 'light')
  simctl('location', sim, 'clear')
  server.close()
}
