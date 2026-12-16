// End-to-end journey against a mocked navigation service, with the privacy
// contract written as assertions. Public landmarks and synthetic shapes only.
//   PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs [NAV_BROWSER=firefox|webkit] node navigation/scripts/e2e.mjs
import assert from 'node:assert/strict'
import { gunzipSync, gzipSync } from 'node:zlib'
import { startServer } from './serve.mjs'
import { readFileSync } from 'node:fs'
import { bayLanes, bayStops, bayStopsBulletin, bayWalks, bulletin, castle, edinburghDrive, fullLists, metres, scottishWorks, senedd, trip } from './fixtures.mjs'
import { routerErrors } from './gallery-fixtures.mjs'
import { everything, fixtureKey, info as serviceInfo, keyed, rotatedKey } from './service-fixtures.mjs'
import { createServer as listen } from 'node:net'
import { loadCore } from '../web/core.js'
import { prepareTrack } from '../../map-kit/index.js'
import { readInfo } from '../web/service.js'
import { answerTile, roadNames } from './tile-fixtures.mjs'

const playwright = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const engine = process.env.NAV_BROWSER || 'chromium'
if (!['chromium', 'firefox', 'webkit'].includes(engine)) throw Error('NAV_BROWSER must be chromium, firefox or webkit, not ' + engine)
// The bay drives, the first with lane diagrams from the gateway's lane pass.
const { response, paths } = bayLanes()
const pack = gzipSync(JSON.stringify([['CF99 1SN', 'Cardiff', senedd.lat, senedd.lon], ['CF10 3NP', 'Cardiff', 51.4816, -3.1791]]))

const full = fullLists()

// The mocked service. It runs in the local server, so every browser sends it
// real requests, including through a service worker. Like the real front door
// it answers 401 to anything without the exact key, before any other check.
const calls = []
const mock = { key: fixtureKey, features: everything, infoStatus: 200, redirectTo: null, traffic: () => bulletin(Date.now() - 60000), scotland: () => scottishWorks(Date.now() - 4 * 3600000), rerouted: null, rerouteShort: false, refuseWalk: false, walks: [], inflight: 0, peak: 0 }
// A trip with two stops, each leg planned on its own. `fail` answers one leg with a router error
// and `hold` keeps one leg's answer back until `release` is called, so a request can be pending.
const stopsFix = bayStops()
const walkFix = bayWalks() // leg 1's two walks, whose roads and answers are the same fixture
const stopPins = [stopsFix.legs[0].request.from, stopsFix.legs[0].request.to, stopsFix.legs[1].request.to, { lat: castle.lat, lon: castle.lon }]
const nodeCore = await loadCore(readFileSync(new URL('../web/core.wasm', import.meta.url)))
// Each leg's chosen road, as the page decodes it, to drive guidance along.
const legPaths = stopsFix.legs.map((l) => nodeCore.plan(l.request, JSON.stringify(l.response)).summary()[0].path)
mock.stops = { fail: null, hold: null, noFerry: false }
// The street map's tiles: `fail` answers every batch with that status; `redirect` sends one tile elsewhere; `keyRefused` answers tiles 401.
mock.tiles = { fail: null, redirect: null, keyRefused: false }
// Readable names for the trip's pins: the built-in landmark list with these public names put at the fixture's own
// points (the real Cardiff Castle entry moves to the destination's pin), so each pin is chosen by name.
const stopNames = new Map([
  [0, undefined],
  [1, 'Senedd'],
  [2, 'Wales Millennium Centre, Cardiff Bay'],
  [3, 'Cardiff Castle'],
])
const landmarks = (() => {
  const list = JSON.parse(gunzipSync(readFileSync(new URL('../../docs/map/landmarks.json.gz', import.meta.url))))
  const named = [...stopNames.values()].filter(Boolean)
  const row = (name, pin) => [name, 'attraction', Math.round(pin.lat * 1e5), Math.round(pin.lon * 1e5)]
  const kept = list.filter((r) => !named.includes(r[0]) && !/^(Senedd|Wales Millennium Centre)/.test(r[0]))
  return gzipSync(JSON.stringify([...kept, ...[...stopNames].filter(([, n]) => n).map(([k, n]) => row(n, stopPins[k]))]))
})()
// The finish line needs a trip with no ferry ahead, so the core gives its minutes after each stage.
const noFerry = (response) => {
  const copy = JSON.parse(JSON.stringify(response))
  for (const t of [copy.trip, ...(copy.alternates ?? []).map((a) => a.trip)]) for (const l of t.legs) for (const m of l.maneuvers) delete m.ferry
  return copy
}
const walkTurns = [
  { type: 1, text: 'Walk south on the footway.' },
  { type: 10, text: 'Turn right onto the footway.' },
  { type: 4, text: 'You have arrived at your destination.' },
]
const edinburgh = edinburghDrive()
// Carlisle to Lockerbie: it crosses the border at Gretna, so only part of it is in Scotland.
const border = trip(
  [[54.892, -2.932], [54.95, -2.98], [55.0, -3.06], [55.12, -3.35]],
  [
    { type: 2, text: 'Drive north on the A7.', street: 'A7' },
    { type: 8, text: 'Continue on the A74(M).', street: 'A74(M)' },
    { type: 8, text: 'Continue on the A74(M).', street: 'A74(M)' },
    { type: 4, text: 'You have arrived at your destination.' },
  ],
  { speed: 25, motorway: true },
)
async function answer(req, res, path) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const entry = { url: path, method: req.method, body: chunks.length ? Buffer.concat(chunks).toString() : null, referer: req.headers.referer, cookie: req.headers.cookie, auth: req.headers.authorization, agent: req.headers['user-agent'], headers: Object.keys(req.headers).sort().join() }
  entry.authorized = keyed(req.headers, mock.key)
  calls.push(entry)
  if (!entry.authorized) return res.writeHead(401, { 'WWW-Authenticate': 'Bearer', 'Cache-Control': 'no-store' }).end()
  if (mock.redirectTo && path === 'api/route') return res.writeHead(302, { Location: mock.redirectTo }).end()
  mock.peak = Math.max(mock.peak, ++mock.inflight)
  res.on('close', () => mock.inflight--)
  const json = (value) => res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(value))
  if (mock.refuse && path === 'api/route') return res.writeHead(mock.refuse).end()
  if (path === 'info.json' && req.method === 'GET') return mock.infoStatus === 200 ? json(serviceInfo({ features: mock.features })) : res.writeHead(mock.infoStatus).end()
  if (path === 'api/route' && req.method === 'POST') {
    const sent = JSON.parse(entry.body)
    const [from] = sent.locations
    // A walk check: one walking route between the two points, with a dog-leg,
    // or, when told to refuse, one that stops 45 m short.
    if (sent.costing === 'pedestrian' && !sent.alternates) {
      const to = sent.locations[1]
      // Leg 1's own walks while the trip is on: from the start pin to the road, and from the road to the first stop.
      const near = (a, b) => metres([a.lat, a.lon], [b.lat, b.lon]) < 5
      if (mock.stops.active && near(from, stopsFix.legs[0].request.from)) return json(stopsFix.legs[0].firstWalk)
      if (mock.stops.active && near(to, stopsFix.legs[0].request.to)) return json(stopsFix.legs[0].walk)
      const corners = mock.refuseWalk
        ? [[from.lat, from.lon], [to.lat + 45 / 111_320, to.lon]]
        : [[from.lat, from.lon], [(from.lat + to.lat) / 2, from.lon + 0.0004], [to.lat, to.lon]]
      const walked = trip(corners, walkTurns.slice(corners.length === 2 ? 1 : 0), { speed: 1.4 })
      mock.walks.push(walked.path)
      return json({ trip: walked.trip })
    }
    // A leg of the trip with stops, found by both of its ends.
    const here = (a, b) => metres([a.lat, a.lon], [b.lat, b.lon]) < 5
    const leg = stopsFix.legs.findIndex((l) => here(l.request.from, sent.locations[0]) && here(l.request.to, sent.locations[1]))
    if (leg >= 0 && mock.stops.active) {
      if (mock.stops.hold?.leg === leg) {
        await mock.stops.hold.gate
        mock.stops.hold.passed = true
      }
      const fail = mock.stops.fail?.leg === leg ? mock.stops.fail.answer : null
      if (fail) return res.writeHead(fail.status, { 'Content-Type': 'application/json' }).end(JSON.stringify(fail.body))
      return json(mock.stops.noFerry ? noFerry(stopsFix.legs[leg].response) : stopsFix.legs[leg].response)
    }
    if (from.lat > 55) return json({ trip: edinburgh.trip })
    if (from.lat > 54.5) return json({ trip: border.trip })
    // A router snaps a new start to the road; rejoin the first drive.
    if (metres([from.lat, from.lon], [castle.lat, castle.lon]) > 400) {
      // Told to fall short, it stops 80 m before the route's end.
      mock.rerouted = trip(
        [[from.lat, from.lon], [51.476, -3.17], [51.47, -3.168], [51.4651, -3.1641], [mock.rerouteShort ? 51.4643 + 80 / 111_320 : 51.4643, -3.1632]],
        [
          { type: 2, text: 'Head west to rejoin Bute Street.', street: 'Bute Street' },
          { type: 15, text: 'Turn left onto Bute Place.', street: 'Bute Place' },
          { type: 8, text: 'Continue onto Pierhead Street.', street: 'Pierhead Street' },
          { type: 8, text: 'Continue.', street: 'Pierhead Street' },
          { type: 4, text: 'You have arrived at your destination.' },
        ],
      )
      return json({ trip: mock.rerouted.trip })
    }
    return json(response)
  }
  if (path === 'traffic/wales-v1.json' && req.method === 'GET') return json(mock.traffic())
  if (path === 'traffic/scotland-v1.json' && req.method === 'GET') return json(mock.scotland())
  if (path === 'postal/CF.json.gz' && req.method === 'GET') return res.writeHead(200, { 'Content-Type': 'application/gzip' }).end(pack)
  if (path.startsWith('map/') && mock.refuseLists) return res.writeHead(503).end()
  if (path === 'map/venues.json.gz' && req.method === 'GET') return res.writeHead(200, { 'Content-Type': 'application/gzip' }).end(full.venues)
  if (path === 'map/streets.bin.gz' && req.method === 'GET') return res.writeHead(200, { 'Content-Type': 'application/gzip' }).end(full.streets)
  const tile = answerTile(path, req.method, entry.body)
  if (tile) {
    if (mock.tiles.keyRefused && path.startsWith('tiles/')) return res.writeHead(401, { 'Cache-Control': 'no-store' }).end()
    if (mock.tiles.redirect && path.startsWith('tiles/')) return res.writeHead(302, { Location: mock.tiles.redirect }).end()
    if (mock.tiles.fail && path === 'api/tiles') return res.writeHead(mock.tiles.fail, { 'Cache-Control': 'no-store' }).end()
    return res.writeHead(tile.status, { 'Content-Type': tile.type, 'Cache-Control': 'no-store' }).end(tile.body)
  }
  entry.unknown = true
  return res.writeHead(404).end()
}
// Requests to any other origin, from every browser context in this check.
const unexpected = []
const errors = []
const watch = (ctx) => {
  // A redirect the page refused is listed by the browser's tools; the check on its target's own listener shows no connection was made.
  ctx.on('request', (r) => !r.redirectedFrom() && !r.url().startsWith(server.site) && !r.url().startsWith('data:') && !r.url().startsWith('blob:' + server.site.slice(0, -1)) && unexpected.push(r.url()))
  ctx.on('page', (p) => {
    p.on('pageerror', (e) => errors.push(e.message))
    p.on('console', (m) => m.type() === 'error' && !/net::ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(m.text()) && errors.push(m.text()))
  })
}
let unreachable = false
const server = await startServer({ service: answer, unreachable: () => unreachable })

// Positions every `step` metres along a path, as [lat, lon].
function along(path, from = 0, to = Infinity, step = 30) {
  const track = prepareTrack(path)
  const out = []
  for (let m = from; m <= Math.min(to, track.lengthMetres); m += step) out.push(track.pointAt(m))
  return out
}

// Replace device location and speech before any page script runs.
function devices({ localVoice = false, wakeLock = true, unpaired = false } = {}) {
  // This browser is paired once per tab, as a person would have done. A test that
  // starts unpaired, or unpairs, stays that way across reloads.
  try {
    if (!unpaired && !sessionStorage.getItem('e2e-paired')) {
      sessionStorage.setItem('e2e-paired', '1')
      localStorage.setItem('navigation-service-v1', JSON.stringify({ key: 'fixture-key-do-not-use-00000000000000000000' }))
    }
  } catch {
    // An opaque frame has no storage.
  }
  addEventListener('unhandledrejection', (e) => console.error('Unhandled: ' + (e.reason?.stack || e.reason)))
  const geo = { watches: new Map(), next: 1, cleared: [], starts: 0, single: 0 }
  window.__geo = geo
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: {
      watchPosition(success, error) {
        const id = geo.next++
        geo.watches.set(id, { success, error })
        geo.starts++
        return id
      },
      clearWatch(id) {
        geo.watches.delete(id)
        geo.cleared.push(id)
      },
      getCurrentPosition(success, error) {
        geo.single++
        if (geo.position) success({ coords: { ...geo.position, accuracy: 5 }, timestamp: Date.now() })
        else error({ code: 1, message: 'denied' })
      },
    },
  })
  window.__emit = (points, accuracy = 5, offset = 0) => {
    let t = Date.now() + offset
    for (const [lat, lon] of points)
      for (const w of [...geo.watches.values()]) w.success({ coords: { latitude: lat, longitude: lon, accuracy }, timestamp: t++ * 1 + 0 })
  }
  window.__deny = () => {
    for (const w of [...geo.watches.values()]) w.error({ code: 1, message: 'denied' })
  }
  // A screen wake lock that counts what is asked of it.
  const wake = { requests: 0, released: 0 }
  window.__wake = wake
  if (wakeLock)
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: {
        request: async () => {
          wake.requests++
          const lock = new EventTarget()
          lock.release = async () => {
            wake.released++
            lock.dispatchEvent(new Event('release'))
          }
          return lock
        },
      },
    })
  // The clipboard answers with whatever a test puts there, or refuses when told to.
  window.__clip = ''
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      readText: async () => {
        if (window.__clipDenied) throw new DOMException('denied', 'NotAllowedError')
        return window.__clip
      },
    },
  })
  window.__blocked = []
  addEventListener('securitypolicyviolation', (e) => window.__blocked.push(e.blockedURI + ' ' + e.violatedDirective))
  window.__spoken = []
  const voices = [{ name: 'Cloud voice', lang: 'en-GB', localService: false }]
  if (localVoice) voices.push({ name: 'Device voice', lang: 'en-GB', localService: true })
  window.SpeechSynthesisUtterance = class {
    constructor(text) {
      this.text = text
    }
  }
  Object.defineProperty(window, 'speechSynthesis', {
    configurable: true,
    value: {
      getVoices: () => voices,
      speak: (u) => window.__spoken.push(u.voice.name + ': ' + u.text),
      cancel() {},
    },
  })
}

assert.ok(devices.toString().includes(fixtureKey), 'The seeded key is the fixture key')
// Say yes to the dialog that is up.
const consentOn = async (pg) => {
  await pg.locator('#consent').waitFor({ state: 'visible' })
  await pg.locator('#consent button[value=yes]').click()
  await pg.locator('#consent').waitFor({ state: 'hidden' })
}
const scheme = process.env.CAPTURE_SCHEME || 'light'
const shot = async (page, name) => process.env.CAPTURE && (await page.screenshot({ path: process.env.CAPTURE + '/' + name + '-' + scheme + '.png' }))
const browser = await playwright[engine].launch()
console.log('Browser:', engine, browser.version())
let failures = 0
let lastPage = null
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'Europe/London', reducedMotion: 'reduce', colorScheme: scheme })
  await context.addInitScript(devices)
  // Anything outside this origin is a failure; the page's policy should
  // also refuse it, which the init script records.
  watch(context)
  // A cookie for this origin must never be sent with a service request.
  await context.addCookies([{ name: 'tracker', value: 'should-not-leave', url: server.site }])
  const page = await context.newPage()
  lastPage = page
  page.setDefaultTimeout(15000)
  const $ = (id) => page.locator('#' + id)
  const consent = async (answer) => {
    await $('consent').waitFor({ state: 'visible' })
    await page.locator('#consent button[value=' + answer + ']').click()
    await $('consent').waitFor({ state: 'hidden' })
  }
  const count = (path) => calls.filter((c) => c.url === path).length

  await page.goto(server.site)
  await page.waitForSelector('body[data-ready=true]')
  assert.equal(calls.length, 0, 'Nothing is requested from the service on load')
  assert.equal(await $('guide-announce').getAttribute('aria-live'), 'polite', 'The announcer is present from load')
  await shot(page, 'plan')

  // Destination by postcode: only the area letters leave the device.
  await $('to').fill('CF99 1SN')
  await page.getByRole('button', { name: 'Look up postcode CF99 1SN' }).click()
  await $('consent').waitFor({ state: 'visible' })
  await shot(page, 'consent-postcode')
  await page.locator('#consent button[value=no]').click()
  assert.equal(count('postal/CF.json.gz'), 0, 'Refusing sends nothing')
  await page.getByRole('button', { name: 'Look up postcode CF99 1SN' }).click()
  await consent('yes')
  await page.waitForFunction(() => document.getElementById('to').value === 'CF99 1SN, Cardiff')
  assert.equal(count('postal/CF.json.gz'), 1)
  // Another postcode area is a new disclosure and is asked about again.
  await $('from').fill('NP20 1AA')
  await page.getByRole('button', { name: 'Look up postcode NP20 1AA' }).click()
  await consent('no')
  assert.equal(calls.filter((c) => c.url.startsWith('postal/NP')).length, 0, 'A new area is not fetched without asking')

  // Start from the local directory; declining location reads no position.
  await $('here').click()
  await consent('no')
  assert.equal(await page.evaluate(() => window.__geo.single), 0, 'Declined location is never read')
  // A start from the device names its time and is refused once over five
  // minutes old, before any request.
  await page.evaluate(() => (window.__geo.position = { latitude: 51.4821, longitude: -3.1811 }))
  await $('here').click()
  await consent('yes')
  await page.waitForFunction(() => /^Your location at \d\d:\d\d$/.test(document.getElementById('from').value))
  await page.evaluate(() => {
    const real = Date.now
    window.__realNow = real
    Date.now = () => real() + 6 * 60_000
  })
  await $('find').click()
  await page.locator('#status', { hasText: 'is out of date' }).waitFor()
  assert.equal(await $('from').inputValue(), '', 'The old start is cleared')
  await page.evaluate(() => {
    Date.now = window.__realNow
    window.__geo.position = null
  })
  // Streets and landmarks come from the bundled lists: typing sends nothing,
  // and no request anywhere carries the text.
  const seen = []
  page.on('request', (r) => seen.push(decodeURIComponent(r.url())))
  await $('from').fill('British Museum')
  await page.locator('#from-results button[data-kind=place]', { hasText: 'British Museum' }).first().waitFor()
  await shot(page, 'search-place')
  await page.locator('#from-results button[data-kind=place]', { hasText: /^British Museummuseum/ }).click()
  assert.equal(await $('from').inputValue(), 'British Museum · Main entrance', 'A single main entrance is chosen and named')
  await $('from').fill('Queen Street, Cardiff')
  const street = page.locator('#from-results button[data-kind=street]', { hasText: 'Queen Street, Cardiff' })
  await street.waitFor()
  assert.equal(await page.locator('#from-results li.credit').count(), 1, 'Local places are credited')
  await street.click()
  assert.equal(await $('from').inputValue(), 'Queen Street, Cardiff')
  await $('from').fill('Senedd Cymru Quayside')
  await page.locator('#from-results li', { hasText: 'Not in the built-in lists' }).waitFor()
  assert.equal(calls.length, 1, 'Street and landmark search stays on the device')
  // The lists were opened when a field first took focus, so searching requests nothing at all.
  assert.deepEqual(seen, [], 'Searching streets and landmarks requests nothing')
  await $('from').fill('Cardiff')
  await page.locator('#from-results button', { hasText: 'Cardiff, GB' }).first().click()
  assert.equal(calls.length, 1, 'Town search stays on the device')

  // Routes need explicit consent; refusal sends nothing.
  await $('find').click()
  await $('consent').waitFor({ state: 'visible' })
  await shot(page, 'consent-route')
  await page.locator('#consent button[value=no]').click()
  assert.equal(count('api/route'), 0)
  await $('find').click()
  await consent('yes')
  await $('routes').waitFor({ state: 'visible' })
  assert.equal(count('api/route'), 1)
  const sent = calls.find((c) => c.url === 'api/route')
  const body = JSON.parse(sent.body)
  assert.ok(!sent.referer, 'No referrer')
  assert.equal(sent.cookie, undefined, 'The origin cookie was not sent')
  assert.deepEqual(body.locations.map((p) => Object.keys(p).sort().join()), ['lat,lon', 'lat,lon'], 'Points carry only coordinates')
  assert.equal(body.costing, 'auto')
  assert.equal(body.alternates, 2)
  assert.equal(body.lanes, true, 'A drive asks the gateway for lane diagrams, which adds nothing about the traveller')
  await shot(page, 'routes')
  const options = page.locator('#route-list .route')
  assert.equal(await page.locator('#route-list input[type=radio]:checked').count(), 1, 'One card is checked')
  assert.equal(await options.count(), 2)
  assert.match(await options.nth(0).textContent(), /Fastest/)
  assert.match(await options.nth(0).textContent(), /No tolls/)
  assert.match(await options.nth(1).textContent(), /Tolls/)
  await options.nth(1).click()
  await options.nth(0).click()
  assert.equal(calls.length, 2, 'Comparing loaded routes sends nothing')
  assert.match(await $('step-list').textContent(), /Turn right onto Westgate Street/)

  // Traffic: refusal sends nothing; consent fetches one shared file.
  await $('check-traffic').click()
  await consent('no')
  assert.equal(count('traffic/wales-v1.json'), 0)
  await $('check-traffic').click()
  await consent('yes')
  await page.locator('#route-list .route', { hasText: 'report nearby' }).first().waitFor()
  assert.match(await options.nth(0).textContent(), /1 report nearby/)
  assert.match(await options.nth(1).textContent(), /No reports nearby$/, 'A route wholly in Wales is fully covered')
  assert.match(await $('alerts').textContent(), /Bute Street: lane closed/)
  await shot(page, 'routes-traffic')
  assert.match(await $('traffic-note').textContent(), /Traffic Wales © Crown copyright/)
  assert.match(await $('traffic-note').textContent(), /Scottish Road Works Register data, 2026.*Published 4 hours ago/)
  assert.equal(count('traffic/wales-v1.json'), 1)
  assert.equal(count('traffic/scotland-v1.json'), 1)
  // A snapshot past its lifetime is rejected outright.
  mock.traffic = () => bulletin(Date.now() - 21 * 60000)
  await $('check-traffic').click()
  await page.locator('#traffic-note', { hasText: 'No current Welsh reports' }).waitFor()
  assert.match(await $('traffic-note').textContent(), /Scottish Road Works Register/, 'Scotland is judged on its own')
  assert.match(await $('traffic-note').textContent(), /No current official reports cover these routes/)
  assert.doesNotMatch(await options.nth(0).textContent(), /report/, 'A Cardiff route is not told "no reports" from Scottish data')
  // A current snapshot expires on the device without another request.
  mock.traffic = () => bulletin(Date.now() - 20 * 60000 + 3000)
  await $('check-traffic').click()
  await page.locator('#route-list .route', { hasText: '1 report nearby' }).waitFor()
  await page.locator('#traffic-note', { hasText: 'Welsh reports have expired' }).waitFor({ timeout: 10000 })
  assert.doesNotMatch(await options.nth(0).textContent(), /report/)
  assert.equal(count('traffic/wales-v1.json'), 3)
  assert.equal(count('traffic/scotland-v1.json'), 3)
  console.log('Search, consent, route comparison and Welsh reports passed')

  // Save the chosen journey for offline use.
  await $('save').click()
  await consent('yes')
  await page.locator('#routes-status', { hasText: 'Saved on this device' }).waitFor()

  // Follow it. Location starts only now, and only on the device.
  await $('start').click()
  await $('consent').waitFor({ state: 'visible' })
  await shot(page, 'consent-follow')
  await page.locator('#consent button[value=yes]').click()
  await $('guide').waitFor({ state: 'visible' })
  await page.waitForFunction(() => window.__geo.starts === 1)
  assert.equal(await page.evaluate(() => window.__wake.requests), 1, 'Start holds the screen awake once')
  await shot(page, 'guide-waiting')
  const before = calls.length
  const route = paths[0]
  // Lanes for the first junction, drawn left to right from the core's diagram.
  await page.evaluate(([pts]) => window.__emit(pts), [along(route, 0, 120)])
  await $('lanes').waitFor({ state: 'visible' })
  assert.equal(await $('lanes-choice').textContent(), 'Lanes 2–3 of 3')
  assert.ok(await $('lanes-when').isHidden(), "These lanes are at the turn, so the turn's own distance says when")
  assert.equal(await $('lanes-row').getAttribute('aria-label'), 'From left to right. Lane 1 outside route straight. Lane 2 preferred right. Lane 3 preferred right')
  assert.deepEqual(await $('lanes-row').locator('> span').evaluateAll((tiles) => tiles.map((t) => t.className)), ['other', 'preferred', 'preferred'])
  await shot(page, 'guide-lanes')
  // A cue lasts 5 s from its fix, so a lost signal never leaves it up.
  await $('lanes').waitFor({ state: 'hidden', timeout: 8000 })
  await page.evaluate(([pts]) => window.__emit(pts), [along(route, 150, 180)])
  await $('lanes').waitFor({ state: 'visible' })
  await page.evaluate(([pts]) => window.__emit(pts), [along(route, 210, 300)])
  assert.ok(await $('lanes').isHidden(), 'Past the junction the diagram goes')
  console.log('Lanes passed')
  assert.match(await $('turn-text').textContent(), /Westgate Street|Bute Street/)
  assert.match(await $('eta').textContent(), /Arrive about \d\d:\d\d/)
  assert.match(await $('left').textContent(), /left$/)
  assert.ok(await $('glyph').locator('svg').count(), 'The panel draws a turn glyph')
  await shot(page, 'guide-following')
  // Voice: a cloud voice is never used.
  await $('voice').click()
  assert.equal(await $('voice').getAttribute('aria-checked'), 'false')
  assert.match(await $('guide-status').textContent(), /No English on-device voice/)
  // A missed turn: the banner changes at once; a spoken warning waits for a
  // sustained deviation (checked with the on-device voice below).
  const [lat, lon] = along(route, 300, 300)[0]
  const away = Array.from({ length: 6 }, (_, k) => [lat, lon + (250 + k * 10) / 69000])
  for (let k = 0; k < away.length; k++) await page.evaluate(([pts, off]) => window.__emit(pts, 8, off), [[away[k]], k * 1000])
  await page.locator('#turn-distance', { hasText: 'Off route' }).waitFor()
  assert.match(await $('turn-text').textContent(), /Head (west|north-west|south-west) to rejoin/)
  assert.ok(await $('reroute').isVisible())
  await page.locator('#guide-announce', { hasText: /Off route\. Head/ }).waitFor()
  await shot(page, 'guide-away')
  assert.equal(calls.length, before, 'Following and deviation send nothing')
  // A new route is a separate choice.
  await $('reroute').click()
  await consent('no')
  assert.equal(calls.length, before)
  // Losing the connection keeps guidance and location running.
  unreachable = true
  await $('reroute').click()
  await consent('yes')
  await page.locator('#guide-status', { hasText: 'cannot be reached' }).waitFor()
  assert.match(await $('guide-status').textContent(), /a new one needs a connection/)
  assert.equal(await page.evaluate(() => window.__geo.watches.size), 1, 'Location keeps running')
  await page.evaluate(([pts, off]) => window.__emit(pts, 8, off), [[away.at(-1)], 6000])
  assert.match(await $('turn-distance').textContent(), /Off route/)
  unreachable = false
  assert.equal(calls.length, before)
  await $('reroute').click()
  await consent('yes')
  await page.locator('#guide-status', { hasText: 'New route ready' }).waitFor()
  assert.equal(calls.length, before + 1)
  const reroute = JSON.parse(calls.at(-1).body)
  assert.deepEqual(Object.keys(reroute.locations[0]).sort(), ['lat', 'lon'])
  assert.ok(Math.abs(reroute.locations[0].lon - away.at(-1)[1]) < 1e-9, 'Reroute starts from the last fix')
  // Follow the new route to the end.
  await page.evaluate(([pts]) => window.__emit(pts), [along(mock.rerouted.path, 0, Infinity, 25)])
  const end = mock.rerouted.path.at(-1)
  await page.evaluate(([pts]) => window.__emit(pts, 4), [[end, end, end]])
  await page.locator('#turn-distance', { hasText: 'Arrived' }).waitFor()
  assert.equal(await $('stop').textContent(), 'Done', 'After arrival the button reads Done')
  assert.match(await $('arrival').textContent(), /^Location stopped\. This app did not send your position while you followed the route, except with a new route you asked for\.$/)
  assert.doesNotMatch(await $('guide').innerText(), /Arrive about|left/, 'No ETA after arrival')
  assert.equal(await page.evaluate(() => window.__wake.released), 1, 'Arrival releases the wake lock')
  await shot(page, 'guide-arrived')
  assert.deepEqual(await page.evaluate(() => window.__spoken), [], 'With only a remote voice installed, nothing is spoken')
  const geo = await page.evaluate(() => ({ live: window.__geo.watches.size, cleared: window.__geo.cleared.length }))
  assert.deepEqual(geo, { live: 0, cleared: 1 }, 'Arrival stops location')
  assert.equal(calls.length, before + 1)
  await $('stop').click()
  await $('routes').waitFor({ state: 'visible' })
  assert.match(await $('routes-status').textContent(), /You arrived\. Location is off\./)
  console.log('Guidance, deviation, opt-in reroute, arrival and location stop passed')

  // Denied permission keeps the directions usable.
  await $('start').click()
  await $('guide').waitFor({ state: 'visible' })
  await page.waitForFunction(() => window.__geo.starts === 2)
  await page.evaluate(() => window.__deny())
  await page.locator('#guide-status', { hasText: 'permission denied' }).waitFor()
  assert.equal(await page.evaluate(() => window.__geo.watches.size), 0)
  await $('stop').click()
  assert.deepEqual(await page.evaluate(() => [window.__wake.requests, window.__wake.released]), [2, 2], 'Stop releases the wake lock')

  // Cold restart without a connection: the saved journey still guides.
  // Playwright's WebKit offline mode also bypasses the service worker, so
  // WebKit runs this part with the host unreachable instead.
  unreachable = true
  if (engine !== 'webkit') await context.setOffline(true)
  await page.reload()
  await page.waitForSelector('body[data-ready=true]')
  await $('saved').waitFor({ state: 'visible' })
  assert.match(await $('saved-name').textContent(), /Senedd|CF99/)
  if (engine !== 'webkit') {
    // The offline line is in the saved card, in view at launch, not under the plan.
    assert.equal(await $('saved-offline').textContent(), 'You are offline. Your saved route works; a new route needs a connection.')
    const [note, view] = [await $('saved-offline').boundingBox(), page.viewportSize()]
    assert.ok(note.y >= 0 && note.y + note.height <= view.height, 'the offline line is above the fold')
    assert.equal(await $('status').textContent(), '', 'the status line stays empty')
  } else assert.equal(await $('saved-offline').isHidden(), true)
  await $('open-saved').click()
  await $('routes').waitFor({ state: 'visible' })
  assert.match(await $('step-list').textContent(), /Westgate Street/)
  await $('start').click()
  await consent('yes')
  await page.waitForFunction(() => window.__geo.starts === 1)
  await page.evaluate(([pts]) => window.__emit(pts), [along(route, 0, 900, 30)])
  assert.match(await $('turn-text').textContent(), /onto/)
  assert.match(await $('left').textContent(), /left$/)
  // The saved route keeps its lane diagrams: the widest, seven lanes, fits the panel.
  await page.evaluate(([pts]) => window.__emit(pts), [along(route, 930, 2000, 30)])
  await $('lanes').waitFor({ state: 'visible' })
  assert.equal(await $('lanes-choice').textContent(), 'Lanes 1–2, 4 of 7')
  assert.deepEqual(await $('lanes-row').locator('> span').evaluateAll((tiles) => tiles.map((t) => t.className)), ['preferred', 'preferred', 'possible', 'preferred', 'other', 'other', 'other'])
  const [row, panel] = await Promise.all([$('lanes-row').boundingBox(), $('panel').boundingBox()])
  assert.ok(row.x >= panel.x && row.x + row.width <= panel.x + panel.width, 'Seven lanes fit the panel')
  await shot(page, 'guide-lanes-saved')
  await $('stop').click()
  assert.equal(await page.evaluate(() => window.__geo.watches.size), 0, 'Stop clears the watch')
  // Finding a new route explains that it needs a connection.
  await $('back').click()
  await $('to').fill('51.4643, -3.1631')
  await page.locator('#to-results button').first().click()
  await $('from').fill('51.4821, -3.1811')
  await page.locator('#from-results button').first().click()
  await $('find').click()
  await consent('yes')
  await page.locator('#status', { hasText: 'Finding a route needs a connection; saved journeys still work.' }).waitFor()
  assert.match(await $('status').textContent(), engine === 'webkit' ? /cannot be reached/ : /You are offline/)
  await context.setOffline(false)
  unreachable = false
  console.log('Offline cold restart, saved guidance and offline routing notice passed')

  // Deleting the saved journey removes it from the device.
  await $('forget-saved').click()
  await $('saved').waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate(async () => (await caches.keys()).includes('navigation-journey-v1')), false)

  assert.deepEqual(unexpected, [], 'Nothing outside the app origin was requested')
  assert.deepEqual(await page.evaluate(() => window.__blocked), [], 'The page policy blocked nothing')
  assert.deepEqual(calls.filter((c) => c.unknown).map((c) => c.url), [], 'Only the known service paths were used')
  assert.ok(!calls.some((c) => /CF99\s*1SN/i.test(decodeURIComponent(c.url) + (c.body ?? ''))), 'The full postcode never left the device')
  console.log(calls.length, 'service requests in total, all after consent:', [...new Set(calls.map((c) => c.url))].join(', '))
  await context.close()

  // Layout in other shapes: no sideways scrolling and large touch targets.
  for (const [width, height] of [[320, 640], [844, 390], [1280, 800], ...(process.env.CAPTURE ? [[768, 1024], [1180, 820]] : [])]) {
    const ctx = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce', colorScheme: scheme })
    watch(ctx)
    await ctx.addInitScript(devices)
    const p = await ctx.newPage()
    await p.goto(server.site)
    await p.waitForSelector('body[data-ready=true]')
    await shot(p, 'plan-' + width + 'x' + height)
    await p.fill('#to', '51.4643, -3.1631')
    await p.locator('#to-results button').first().click()
    await p.fill('#from', '51.4821, -3.1811')
    await p.locator('#from-results button').first().click()
    await p.click('#find')
    await p.locator('#consent button[value=yes]').click()
    await p.locator('#routes').waitFor({ state: 'visible' })
    const layout = await p.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - innerWidth,
      small: [...document.querySelectorAll('#routes button')].filter((b) => b.offsetParent && b.getBoundingClientRect().height < 44).map((b) => b.id || b.textContent),
      map: document.getElementById('canvas').getBoundingClientRect().height,
      start: ((r) => r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth)(document.getElementById('start').getBoundingClientRect()),
    }))
    assert.ok(layout.start, width + 'x' + height + ' Start is out of view')
    assert.ok(layout.overflow <= 0, width + 'x' + height + ' scrolls sideways')
    assert.deepEqual(layout.small, [], width + 'x' + height + ' small targets')
    assert.ok(layout.map > 150, width + 'x' + height + ' map too small: ' + layout.map)
    await shot(p, 'routes-' + width + 'x' + height)
    if (process.env.CAPTURE) {
      await p.click('#start')
      await p.locator('#consent button[value=yes]').click()
      await p.locator('#guide').waitFor({ state: 'visible' })
      await p.waitForFunction(() => window.__geo.starts === 1)
      await p.evaluate(([pts]) => window.__emit(pts), [along(paths[0], 0, 300)])
      await shot(p, 'guide-' + width + 'x' + height)
    }
    await ctx.close()
    console.log(width + 'x' + height, 'layout passed')
  }

  // The full lists: two shared files, fetched only after consent, then
  // searched on the device and never stored.
  const lists = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce', colorScheme: scheme })
  watch(lists)
  await lists.addInitScript(devices)
  const f = await lists.newPage()
  f.setDefaultTimeout(15000)
  lastPage = f
  const mapCalls = () => calls.filter((c) => c.url.startsWith('map/')).map((c) => c.url)
  const listsBefore = calls.length
  await f.goto(server.site)
  await f.waitForSelector('body[data-ready=true]')
  await f.fill('#to', 'Wales Millennium Centre')
  await f.locator('#to-results li', { hasText: 'Not in the built-in lists' }).waitFor()
  await f.fill('#from', 'Queen Street, Cardiff')
  await f.locator('#from-results button[data-kind=street]').first().waitFor()
  const offer = f.locator('#to-results button[data-kind=lists]')
  const otherOffer = f.locator('#from-results button[data-kind=lists]')
  await shot(f, 'search-offer')
  await offer.click()
  await f.locator('#consent').waitFor({ state: 'visible' })
  assert.match(await f.locator('#consent').innerText(), /Nothing about your search/)
  await shot(f, 'consent-lists')
  await f.locator('#consent button[value=no]').click()
  await f.locator('#status', { hasText: 'Full lists not downloaded' }).waitFor()
  assert.equal(await f.evaluate(() => document.activeElement?.id), 'to', 'Focus returns to the field')
  assert.deepEqual(mapCalls(), [], 'Refusing the full lists sends nothing')
  // A failed download leaves the built-in lists answering and offers a retry in both fields.
  mock.refuseLists = true
  await offer.click()
  await f.locator('#consent button[value=yes]').click()
  await f.locator('#status', { hasText: 'could not be downloaded' }).waitFor()
  await otherOffer.filter({ hasText: 'Try the full lists again' }).waitFor()
  await offer.filter({ hasText: 'Try the full lists again' }).waitFor()
  assert.ok(await f.locator('#from-results button[data-kind=street]').count(), 'The built-in lists still answer')
  assert.equal(mapCalls().length, 2, 'One attempt: the two files')
  mock.refuseLists = false
  // The other field's retry needs no second question: the answer holds for the visit.
  await otherOffer.click()
  const centre = f.locator('#to-results button[data-kind=place]', { hasText: 'Wales Millennium Centre' })
  await centre.first().waitFor()
  await f.locator('#status', { hasText: 'The full lists are ready' }).waitFor()
  assert.equal(await f.locator('#consent').isVisible(), false, 'No second question')
  assert.deepEqual(mapCalls().slice(2).sort(), ['map/streets.bin.gz', 'map/venues.json.gz'], 'The retry fetches the two shared files once')
  assert.ok(calls.slice(listsBefore).every((c) => c.method === 'GET' && c.body === null), 'The downloads carry no search text')
  assert.equal(await f.locator('.results button[data-kind=lists]').count(), 0, 'The offer goes from both fields once the lists are here')
  await shot(f, 'search-full')
  await centre.first().click()
  assert.equal(await f.locator('#to').inputValue(), 'Wales Millennium Centre · Main entrance')
  // Further searches use the downloaded lists and send nothing.
  const after = calls.length
  const fullSeen = []
  f.on('request', (r) => fullSeen.push(r.url()))
  await f.fill('#from', 'Bute Pl')
  await f.locator('#from-results button[data-kind=street]', { hasText: /^Bute Place/ }).first().waitFor()
  await f.fill('#from', 'Senedd Cymru Quayside')
  await f.locator('#from-results li', { hasText: 'Not in the full lists' }).waitFor()
  assert.equal(calls.length, after, 'Searching the full lists sends nothing')
  assert.deepEqual(fullSeen, [], 'Searching the full lists requests nothing')
  const stored = await f.evaluate(async () => {
    const urls = []
    for (const name of await caches.keys()) for (const r of await (await caches.open(name)).keys()) urls.push(r.url)
    return urls.filter((u) => /venues|streets\.bin/.test(u))
  })
  assert.deepEqual(stored, [], 'The full lists are not kept in any cache')
  assert.equal(mapCalls().length, 4, 'No other download')
  assert.deepEqual(await f.evaluate(() => window.__blocked), [], 'The page policy blocked nothing')
  await lists.close()
  console.log('full lists passed')

  // Choosing a point on the map: drawn on the device, so moving it sends nothing.
  const picking = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce', colorScheme: scheme })
  watch(picking)
  await picking.addInitScript(devices)
  const g = await picking.newPage()
  g.setDefaultTimeout(15000)
  lastPage = g
  await g.goto(server.site)
  await g.waitForSelector('body[data-ready=true]')
  const pickBefore = calls.length
  const pickSeen = []
  g.on('request', (r) => {
    if (!r.url().startsWith(server.site)) pickSeen.push(r.url())
  })
  const surface = g.locator('#picker .picker-map')
  const use = g.locator('#picker [data-pick=use]')
  // The drawing matches the map's size: the readout below the map wraps as it
  // changes, which moves the map's edge, and the map is then drawn again.
  const drawnAtSize = () =>
    g.waitForFunction(() => {
      const map = document.querySelector('#picker .picker-map')
      const view = map.querySelector('svg').viewBox.baseVal
      return view.width === Math.max(1, map.clientWidth) && view.height === Math.max(1, map.clientHeight)
    })
  // Drag a town's dot to the pin, in the middle of the map. A readout change can
  // still move the map between reading the dot and pressing on it, so aim again
  // (at most twice) until the town is under the pin.
  const toPin = async (name) => {
    const label = g.locator('#picker text.town-name', { hasText: new RegExp('^' + name + '$') }).first()
    let off = Infinity
    for (let tries = 0; tries < 3 && off > 3; tries++) {
      await drawnAtSize()
      const box = await surface.boundingBox()
      const at = await label.evaluate((t) => t.dataset.at.split(',').map(Number))
      await g.mouse.move(box.x + at[0], box.y + at[1])
      await g.mouse.down()
      await g.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 })
      await g.mouse.up()
      await drawnAtSize()
      const [x, y] = await label.evaluate((t) => t.dataset.at.split(',').map(Number))
      const [width, height] = await surface.evaluate((m) => [m.clientWidth, m.clientHeight])
      off = Math.hypot(x - width / 2, y - height / 2)
    }
    assert.ok(off <= 3, name + ' is under the pin, ' + off.toFixed(1) + ' px away')
  }
  // Leaving without a point changes nothing, and focus goes back to the button.
  await g.click('button.pick[data-field=from]')
  await g.locator('#picker').waitFor({ state: 'visible' })
  assert.equal(await g.locator('#picker-title').innerText(), 'Choose the start')
  await g.keyboard.press('Escape')
  await g.locator('#picker').waitFor({ state: 'hidden' })
  assert.equal(await g.locator('#from').inputValue(), '', 'Cancelling sets nothing')
  assert.equal(await g.evaluate(() => document.activeElement?.dataset.field), 'from', 'Focus returns to the button')

  await g.click('button.pick[data-field=to]')
  await g.locator('#picker').waitFor({ state: 'visible' })
  assert.equal(await g.locator('#picker-title').innerText(), 'Choose the destination')
  await g.locator('#picker text.town-name', { hasText: /^London$/ }).waitFor()
  assert.equal(await use.isDisabled(), true, 'The pin cannot be placed from the whole country')
  await g.locator('#picker .picker-readout', { hasText: 'Zoom in to place the pin' }).waitFor()
  await shot(g, 'picker-wide')
  await toPin('London')
  // Zoom by the buttons and the keys, keeping the pin where it is; then aim again closer in.
  for (let i = 0; i < 2; i++) await g.click('#picker [data-pick=in]')
  await surface.focus()
  for (let i = 0; i < 2; i++) await g.keyboard.press('+')
  await toPin('London')
  await g.keyboard.press('ArrowLeft')
  await g.keyboard.press('ArrowRight')
  let presses = 0
  while ((await use.isDisabled()) && presses < 12) {
    await g.click('#picker [data-pick=in]')
    presses++
  }
  assert.ok(presses >= 2, 'Still too wide after four doublings')
  assert.equal(await use.isDisabled(), false, 'Close enough to place the pin')
  // Once settled, the readout is the pin's point and the places drawn nearest it (London, dragged
  // under the pin, first); it no longer asks to zoom.
  await g.locator('#picker .picker-readout', { hasText: /^51\.50\d{3}, -0\.1\d{4}\. Near London( and .+)?$/ }).waitFor()
  await shot(g, 'picker-ready')
  await use.click()
  await g.locator('#status', { hasText: 'Destination set to the point on the map' }).waitFor()
  const [pinLat, pinLon] = (await g.locator('#to').inputValue()).split(', ').map(Number)
  // London's row in the town list: 51.50853, -0.12574.
  assert.ok(Math.abs(pinLat - 51.50853) < 0.003 && Math.abs(pinLon + 0.12574) < 0.005, 'The pin is where London was dragged: ' + pinLat + ', ' + pinLon)
  assert.equal(calls.length, pickBefore, 'Choosing on the map sends nothing to the service')
  assert.deepEqual(pickSeen, [], 'Choosing on the map requests nothing from elsewhere')
  assert.deepEqual(await g.evaluate(() => window.__blocked), [], 'The page policy blocked nothing')
  await picking.close()
  console.log('map picker passed')

  // A destination past where the road ends: each card says how far from it the route ends.
  const walks = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' })
  watch(walks)
  await walks.addInitScript(devices)
  const w = await walks.newPage()
  w.setDefaultTimeout(15000)
  await w.goto(server.site)
  await w.waitForSelector('body[data-ready=true]')
  const roadEnd = paths[0].at(-1)
  await w.fill('#to', (roadEnd[0] - 120 / 111_000).toFixed(5) + ', ' + roadEnd[1].toFixed(5))
  await w.locator('#to-results button').first().click()
  await w.fill('#from', castle.lat + ', ' + castle.lon)
  await w.locator('#from-results button').first().click()
  await w.click('#find')
  await w.locator('#consent button[value=yes]').click()
  await w.locator('#route-list .route-missed', { hasText: 'Ends about 120 m from the destination' }).first().waitFor()
  const missedSaid = await w.locator('#route-list input').first().getAttribute('aria-label')
  assert.match(missedSaid, /, ends about 120 m from the destination/, 'The card says it too: ' + missedSaid)
  await shot(w, 'routes-gap')
  await walks.close()
  console.log('route ends passed')

  // First and final walks: each is a separate, consented request for a walking
  // route between a pin and the road's end; guidance then runs in stages.
  const walking = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' })
  watch(walking)
  await walking.addInitScript(devices)
  const k = await walking.newPage()
  k.setDefaultTimeout(15000)
  await k.goto(server.site)
  await k.waitForSelector('body[data-ready=true]')
  const pin = [Number((roadEnd[0] - 120 / 111_000).toFixed(5)), Number(roadEnd[1].toFixed(5))]
  await k.fill('#to', pin.join(', '))
  await k.locator('#to-results button').first().click()
  await k.fill('#from', '51.48310, -3.18220')
  await k.locator('#from-results button').first().click()
  await k.click('#find')
  await k.locator('#consent button[value=yes]').click()
  await k.locator('#walks-section').waitFor()
  assert.ok((await k.locator('#check-first-walk').isVisible()) && (await k.locator('#check-walk').isVisible()), 'Both walks are offered')
  const routeCalls = () => calls.filter((c) => c.url === 'api/route')
  const asked = routeCalls().length
  await k.click('#check-walk')
  await k.locator('#consent-title', { hasText: 'Check the final walk' }).waitFor()
  assert.match(await k.locator('#consent-facts').innerText(), /Where the road route ends and your destination, nothing else\.\nWhoever runs this service sees\nYour IP address and these two points\./)
  await shot(k, 'consent-walk')
  await k.locator('#consent button[value=no]').click()
  await k.locator('#routes-status', { hasText: 'No request sent.' }).waitFor()
  assert.equal(routeCalls().length, asked, 'Refusing a walk check sends nothing')
  mock.refuseWalk = true
  await k.click('#check-walk')
  await k.locator('#consent button[value=yes]').click()
  await k.locator('#routes-status', { hasText: 'Could not confirm a walking connection. Check access across the 120 m gap.' }).waitFor()
  mock.refuseWalk = false
  await k.click('#check-walk')
  await k.locator('#consent-title', { hasText: 'Check the final walk' }).waitFor()
  await k.locator('#consent button[value=yes]').click()
  await k.locator('#routes-status', { hasText: /^Final walk added\.$/ }).waitFor()
  await k.locator('#walks-note', { hasText: /^Final walk · \d+ m · \d+ min\. Check parking and access\.$/ }).waitFor()
  await k.click('#check-first-walk')
  await k.locator('#consent-title', { hasText: 'Check the first walk' }).waitFor()
  await k.locator('#consent button[value=yes]').click()
  await k.locator('#routes-status', { hasText: /^First walk added\.$/ }).waitFor()
  await k.locator('#walks-note', { hasText: /^First walk · \d+ m · \d+ min · Final walk · \d+ m · \d+ min\. Check parking and access\.$/ }).waitFor()
  const checks = routeCalls().slice(asked)
  assert.equal(checks.length, 3, 'One request per consented check')
  const decoded = (p) => [Math.round(p[0] * 1e6) / 1e6, Math.round(p[1] * 1e6) / 1e6]
  const ends = [
    [decoded(paths[0].at(-1)), pin],
    [decoded(paths[0].at(-1)), pin],
    [[51.4831, -3.1822], decoded(paths[0][0])],
  ]
  checks.forEach((c, i) => {
    const body = JSON.parse(c.body)
    assert.equal(body.costing, 'pedestrian')
    assert.equal(body.alternates, undefined, 'A walk check asks for one route')
    assert.deepEqual(body.locations.map((l) => [l.lat, l.lon]), ends[i], 'A walk check carries only the two points')
    assert.deepEqual(Object.keys(body).sort(), ['costing', 'directions_type', 'language', 'locations', 'units'])
  })
  const card = k.locator('#route-list li').first()
  assert.match(await card.innerText(), /First walk · \d+ m · \d+ min · Final walk · \d+ m · \d+ min/)
  assert.equal(await card.locator('.route-missed').count(), 0, 'A checked walk replaces the straight-line gap')
  assert.match(await card.locator('input').getAttribute('aria-label'), /First walk · \d+ m · \d+ min · Final walk/)
  assert.ok(!(await k.locator('#check-first-walk').isVisible()) && !(await k.locator('#check-walk').isVisible()), 'A checked walk is not offered again')
  assert.match(await k.locator('#walks-note').textContent(), /\. Check parking and access\.$/)
  await shot(k, 'routes-walks')
  // Saved with both walks.
  await k.click('#save')
  await k.locator('#consent button[value=yes]').click()
  await k.locator('#routes-status', { hasText: 'Saved on this device' }).waitFor()
  // Stage 1, the first walk. Location starts on Start.
  await k.click('#start')
  await k.locator('#consent button[value=yes]').click()
  await k.locator('#guide').waitFor({ state: 'visible' })
  await k.waitForFunction(() => window.__geo.starts === 1)
  assert.equal(await k.locator('#turn-text').textContent(), 'Walk south on the footway.')
  assert.match(await k.locator('#eta').textContent(), /^First walk ends about \d\d:\d\d$/)
  const firstPath = mock.walks.at(-1)
  await k.evaluate(([pts]) => window.__emit(pts), [along(firstPath, 0, Infinity, 15)])
  await k.evaluate(([pts]) => window.__emit(pts, 4), [[firstPath.at(-1), firstPath.at(-1), firstPath.at(-1)]])
  await k.locator('#turn-text', { hasText: 'First walk ends here. Check access, then select Drive when ready.' }).waitFor()
  assert.equal(await k.locator('#turn-distance').textContent(), '')
  assert.equal(await k.locator('#next-stage').textContent(), 'Next · Drive')
  assert.equal(await k.locator('#stop').textContent(), 'Stop')
  assert.deepEqual(await k.evaluate(() => [window.__geo.watches.size, window.__geo.starts]), [0, 1], 'A stage end stops location')
  await shot(k, 'guide-first-walk-end')
  // Stage 2, the road, starts only on the tap.
  await k.click('#next-stage')
  await k.waitForFunction(() => window.__geo.starts === 2)
  assert.match(await k.locator('#eta').textContent(), /^Road route ends about \d\d:\d\d$/)
  await k.evaluate(([pts]) => window.__emit(pts), [along(paths[0], 0, 600, 40)])
  // Off the road: a new route runs to the road's end, never past it.
  const [olat, olon] = along(paths[0], 600, 600)[0]
  const off = Array.from({ length: 6 }, (_, n) => [olat, olon + (250 + n * 10) / 69000])
  for (let n = 0; n < off.length; n++) await k.evaluate(([pts, t]) => window.__emit(pts, 8, t), [[off[n]], n * 1000])
  await k.locator('#turn-distance', { hasText: 'Off route' }).waitFor()
  mock.rerouteShort = true
  await k.click('#reroute')
  await k.locator('#consent-title', { hasText: 'New route from here' }).waitFor()
  assert.match(await k.locator('#consent-facts').innerText(), /Your current position and where this part of the journey ends\./)
  await k.locator('#consent button[value=yes]').click()
  await k.locator('#guide-status', { hasText: 'No new route that keeps to this journey. Head back to the route.' }).waitFor()
  assert.equal(await k.evaluate(() => window.__geo.watches.size), 1, 'A refused replacement keeps location running')
  mock.rerouteShort = false
  await k.click('#reroute')
  await k.locator('#consent button[value=yes]').click()
  await k.locator('#guide-status', { hasText: 'New route ready.' }).waitFor()
  const reroutes = routeCalls().slice(asked + 3).map((c) => JSON.parse(c.body).locations.map((l) => [l.lat, l.lon]))
  assert.equal(reroutes.length, 2)
  for (const [from, to] of reroutes) {
    assert.deepEqual(from, off.at(-1), 'A new route starts at the last position')
    assert.deepEqual(to, decoded(paths[0].at(-1)), "and ends at the road's end, not the destination")
  }
  await k.evaluate(([pts]) => window.__emit(pts), [along(mock.rerouted.path, 0, Infinity, 25)])
  const roadLast = decoded(paths[0].at(-1))
  await k.evaluate(([pts]) => window.__emit(pts, 4), [[roadLast, roadLast, roadLast]])
  await k.locator('#turn-text', { hasText: /^Road route ends here\. Once stopped, select Final walk for the last \d+ min\. Check access\.$/ }).waitFor()
  assert.equal(await k.locator('#next-stage').textContent(), 'Next · Final walk', 'A new road route keeps the final walk')
  assert.equal(await k.evaluate(() => window.__geo.watches.size), 0)
  await shot(k, 'guide-road-end')
  // Stage 3, the final walk, to the pin.
  await k.click('#next-stage')
  await k.waitForFunction(() => window.__geo.starts === 3)
  assert.match(await k.locator('#eta').textContent(), /^Arrive about \d\d:\d\d$/)
  const finalPath = mock.walks.find((p) => Math.abs(p[0][0] - roadLast[0]) < 1e-5 && Math.abs(p.at(-1)[0] - pin[0]) < 1e-5)
  await k.evaluate(([pts]) => window.__emit(pts), [along(finalPath, 0, Infinity, 15)])
  await k.evaluate(([pts]) => window.__emit(pts, 4), [[finalPath.at(-1), finalPath.at(-1), finalPath.at(-1)]])
  await k.locator('#turn-distance', { hasText: 'Arrived' }).waitFor()
  assert.equal(await k.locator('#turn-text').textContent(), 'You have arrived.')
  assert.ok(!(await k.locator('#next-stage').isVisible()))
  assert.equal(await k.locator('#stop').textContent(), 'Done')
  assert.equal(await k.evaluate(() => window.__geo.watches.size), 0)
  assert.equal(routeCalls().length, asked + 5, 'Following the stages sent only the two new routes asked for')
  await k.click('#stop')
  await k.locator('#routes-status', { hasText: 'You arrived. Location is off.' }).waitFor()
  // The saved route keeps its walks, and starts with the first one.
  await k.reload()
  await k.waitForSelector('body[data-ready=true]')
  await k.locator('#open-saved').click()
  await k.locator('#route-list li', { hasText: /First walk · \d+ m · \d+ min · Final walk/ }).waitFor()
  await k.click('#start')
  await k.locator('#consent button[value=yes]').click()
  await k.waitForFunction(() => window.__geo.starts === 1) // counted afresh since the reload
  assert.match(await k.locator('#eta').textContent(), /^First walk ends about \d\d:\d\d$/)
  await k.evaluate(([pts]) => window.__emit(pts, 4), [[firstPath.at(-1), firstPath.at(-1), firstPath.at(-1)]])
  await k.locator('#next-stage', { hasText: 'Next · Drive' }).waitFor()
  // Stop at a stage end is a stop, not an arrival.
  await k.click('#stop')
  await k.locator('#routes-status', { hasText: 'Guidance stopped. Location is off.' }).waitFor()
  assert.equal(routeCalls().length, asked + 5, 'A saved journey with walks sends nothing')
  await walking.close()
  console.log('walks passed')

  // Trips with stops. Each leg is its own request, asked only after a consent of its own kind;
  // location stops at every stop and starts again only when the traveller says so.
  mock.stops.active = true
  const pinText = (p) => p.lat + ', ' + p.lon
  const pinName = (p) => stopNames.get(stopPins.indexOf(p)) ?? p.lat.toFixed(5) + ', ' + p.lon.toFixed(5)
  const [pinA, pinS1, pinS2, pinB] = stopPins
  const tripContext = async (viewport, { localVoice = false } = {}) => {
    const ctx = await browser.newContext({ viewport, timezoneId: 'Europe/London', reducedMotion: 'reduce', colorScheme: scheme })
    watch(ctx)
    await ctx.addInitScript(devices, { localVoice })
    await ctx.route('**/shared/landmarks.json.gz', (r) => r.fulfill({ status: 200, contentType: 'application/gzip', body: landmarks }))
    const p = await ctx.newPage()
    p.setDefaultTimeout(15000)
    await p.goto(server.site)
    await p.waitForSelector('body[data-ready=true]')
    return [ctx, p]
  }
  const placeIn = async (p, id, pin) => {
    // The list matches words, not commas: the part before one finds the place.
    await p.fill('#' + id, stopNames.get(stopPins.indexOf(pin))?.split(',')[0] ?? pinText(pin))
    await p.locator('#' + id + '-results button').first().click()
  }
  // A plain two-point route the mock answers: the castle to the Senedd.
  const planRoute = async (p) => {
    await placeIn(p, 'to', { lat: senedd.lat, lon: senedd.lon })
    await placeIn(p, 'from', { lat: 51.4821, lon: -3.1811 })
  }
  const planTrip = async (p, { stays = [20, 0] } = {}) => {
    await placeIn(p, 'to', pinB)
    await placeIn(p, 'from', pinA)
    for (const [i, pin] of [pinS1, pinS2].entries()) {
      await p.click('#add-stop')
      await placeIn(p, 'via-' + (i + 1), pin)
      await p.selectOption('#stay-' + (i + 1), String(stays[i]))
    }
  }
  const legCalls = () => calls.filter((c) => c.url === 'api/route')
  const answerConsent = async (p, title, answer) => {
    await p.locator('#consent-title', { hasText: title }).waitFor()
    await p.locator('#consent button[value=' + answer + ']').click()
    await p.locator('#consent').waitFor({ state: 'hidden' })
  }
  const emitAlong = (p, path, step = 30, accuracy = 5, from = 0, to = Infinity) => p.evaluate(([pts, a]) => window.__emit(pts, a), [along(path, from, to, step), accuracy])
  const until = async (test, what) => {
    for (let waited = 0; !test(); waited += 50) {
      assert.ok(waited < 10000, 'Timed out waiting for ' + what)
      await new Promise((done) => setTimeout(done, 50))
    }
  }
  const emitEnd = (p, path) => p.evaluate(([pts]) => window.__emit(pts, 4), [[path.at(-1), path.at(-1), path.at(-1)]])
  const watches = (p) => p.evaluate(() => window.__geo.watches.size)

  {
    // Order A: the two-point route is allowed first; a trip is still asked about, every time.
    const [ctx, t] = await tripContext({ width: 390, height: 844 })
    lastPage = t
    const $t = (id) => t.locator('#' + id)
    assert.ok(await $t('stops').isHidden(), 'No stops, no section')
    assert.equal(await t.locator('#stop-list li').count(), 0)
    assert.ok(await $t('add-stop').isVisible(), 'Add a stop is offered')
    assert.ok(await $t('reverse').isHidden(), 'Reverse waits for both ends')
    assert.ok(await $t('stops-full').isHidden())
    assert.equal(await $t('plan-announce').getAttribute('aria-live'), 'polite', 'The plan announcer is present from load')
    assert.match(await t.locator('.about').textContent(), /Requests from one IP address can be linked, so together they can show the whole trip\./)
    await shot(t, 'plan-calm')
    await planRoute(t)
    assert.ok(await $t('reverse').isVisible(), 'Reverse is offered once both ends are chosen')
    await $t('find').click()
    await answerConsent(t, 'Find routes online', 'yes')
    await $t('routes').waitFor({ state: 'visible' })
    const single = legCalls().at(-1)
    const singleKeys = Object.keys(JSON.parse(single.body)).sort()
    await $t('back').click()
    await $t('plan-title').waitFor()
    await $t('find').click()
    await $t('routes').waitFor({ state: 'visible' })
    assert.ok(await $t('consent').isHidden(), 'The route consent holds for this visit')
    await $t('back').click()
    await $t('plan-title').waitFor()

    // Stop rows: a numbered row each, in travel order, with the stay, arrows and Remove.
    await placeIn(t, 'to', pinB)
    await placeIn(t, 'from', pinA)
    await t.click('#add-stop')
    assert.equal(await t.evaluate(() => document.activeElement?.id), 'via-1', 'A new stop takes the focus')
    assert.ok(await $t('stops').isVisible())
    assert.equal(await $t('stops-title').textContent(), 'Stops on the way')
    assert.equal(await t.locator('label[for=via-1]').textContent(), 'Stop 1')
    assert.ok(await $t('stay-1').isVisible() && (await t.locator('#stay-1').getAttribute('aria-label')) === 'Stay at stop 1')
    assert.ok((await t.locator('#stop-list li').first().locator('button.arrow').first().isHidden()), 'No arrows with one stop')
    await t.click('#add-stop')
    assert.equal(await t.evaluate(() => document.activeElement?.id), 'via-2')
    const arrows = async (n) => t.locator('#stop-list li').nth(n).locator('button.arrow').evaluateAll((bs) => bs.map((b) => b.disabled))
    assert.deepEqual(await arrows(0), [true, false], 'The first stop cannot move earlier')
    assert.deepEqual(await arrows(1), [false, true], 'The last stop cannot move later')
    assert.deepEqual(await t.locator('#stay-1 option').allTextContents(), ['No stay', '5 min', '10 min', '15 min', '20 min', '25 min', '30 min', '45 min', '1 h', '1 h 30 min', '2 h'])
    // Errors under the stop itself.
    await placeIn(t, 'via-1', pinS1)
    const beforeFind = calls.length
    await $t('find').click()
    assert.equal(await $t('via-2-error').textContent(), 'Choose stop 2 from the list, or remove it.')
    assert.equal(await t.getAttribute('#via-2', 'aria-invalid'), 'true')
    assert.equal(await t.evaluate(() => document.activeElement?.id), 'via-2', 'Focus goes to the stop that needs choosing')
    assert.ok(await $t('consent').isHidden() && calls.length === beforeFind, 'An empty stop sends nothing and asks nothing')
    await shot(t, 'plan-stops-error')
    await placeIn(t, 'via-2', pinS1)
    await $t('find').click()
    assert.equal(await $t('via-2-error').textContent(), 'This is the same place as the one before it. Choose another, or remove it.')
    await placeIn(t, 'via-2', pinS2)
    assert.equal(await $t('via-2-error').isHidden(), true, 'Choosing clears the error')
    // Four stops, then back down: removing a stop moves the focus on.
    await t.click('#add-stop')
    await placeIn(t, 'via-3', pinS1)
    await t.click('#add-stop')
    await placeIn(t, 'via-4', pinS2)
    assert.ok((await $t('add-stop').isHidden()) && (await $t('stops-full').textContent()) === 'Up to four stops.')
    await shot(t, 'plan-stops-full')
    await t.click('#stop-list li:nth-child(1) button.text')
    assert.equal(await t.evaluate(() => document.activeElement?.id), 'via-1', 'Removing stop 1 puts the focus on the stop that is now first')
    assert.equal(await $t('via-1').inputValue(), pinName(pinS2))
    await t.waitForFunction(() => document.getElementById('plan-announce').textContent === 'Stop 1 removed.')
    await t.click('#stop-list li:nth-child(1) button.text')
    assert.equal(await $t('via-1').inputValue(), pinName(pinS1), 'The stops that stay keep their order')
    assert.ok(await $t('add-stop').isVisible(), 'Add a stop returns below four')
    await t.click('#add-stop')
    await t.click('#stop-list li:nth-child(3) button.text')
    assert.equal(await t.evaluate(() => document.activeElement?.id), 'via-2', 'Removing the last stop puts the focus on the one before it')
    assert.equal(await t.locator('#stop-list li').count(), 2)

    // A stay travels with its stop when it moves; the focus stays on a control in the moved row.
    await t.selectOption('#stay-1', '20')
    await t.selectOption('#stay-2', '0')
    await t.click('button[aria-label="Move stop 2 earlier"]')
    assert.equal(await $t('via-1').inputValue(), pinName(pinS2))
    assert.deepEqual([await $t('stay-1').inputValue(), await $t('stay-2').inputValue()], ['0', '20'], 'The stay moves with its stop')
    assert.equal(await t.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Move stop 1 later', 'At the end, focus moves to the arrow that still works')
    await t.waitForFunction(() => document.getElementById('plan-announce').textContent === 'Stop moved. It is now stop 1.')
    await t.click('button[aria-label="Move stop 1 later"]')
    assert.deepEqual([await $t('via-1').inputValue(), await $t('stay-1').inputValue(), await $t('stay-2').inputValue()], [pinName(pinS1), '20', '0'])
    // Reverse: [A, s1(20), s2(0), B] becomes [B, s2(0), s1(20), A].
    await t.click('#reverse')
    assert.deepEqual(
      [await $t('from').inputValue(), await $t('via-1').inputValue(), await $t('stay-1').inputValue(), await $t('via-2').inputValue(), await $t('stay-2').inputValue(), await $t('to').inputValue()],
      [pinName(pinB), pinName(pinS2), '0', pinName(pinS1), '20', pinName(pinA)],
    )
    await t.waitForFunction(() => document.getElementById('plan-announce').textContent === 'Trip reversed.')
    await t.click('#reverse')
    assert.deepEqual([await $t('from').inputValue(), await $t('via-2').inputValue(), await $t('stay-1').inputValue(), await $t('to').inputValue()], [pinName(pinA), pinName(pinS2), '20', pinName(pinB)])
    await shot(t, 'plan-stops')

    // The trip consent: its own kind, asked every time, and refusing sends nothing.
    const before = legCalls().length
    await $t('find').click()
    await t.locator('#consent-title', { hasText: 'Find routes with stops' }).waitFor()
    const facts = await $t('consent-facts').innerText()
    assert.match(facts, /3 requests, one for each leg\. Each carries only its leg's two points, how you travel and any roads to avoid\. Nothing else\./)
    assert.match(facts, /Requests from one IP address can be linked, so together they can show your whole trip\./)
    assert.match(facts, /Legs already requested have been sent\. The rest are not\./)
    assert.doesNotMatch(await $t('consent').innerText(), /anonymous|cannot be linked/i)
    await shot(t, 'consent-stops')
    await t.locator('#consent button[value=no]').click()
    await t.locator('#status', { hasText: /^No request sent\. Routes need a connection to / }).waitFor()
    assert.equal(legCalls().length, before, 'Refusing the trip sends nothing')

    // A leg that cannot be planned: the count says how many were sent.
    mock.stops.fail = { leg: 1, answer: routerErrors.noPath }
    await $t('find').click()
    await answerConsent(t, 'Find routes with stops', 'yes')
    await t.locator('#status', { hasText: 'No route for leg 2 of 3' }).waitFor()
    assert.match(await $t('status').textContent(), /^No route for leg 2 of 3: .* 2 of 3 requests were sent\.$/)
    assert.equal(legCalls().length, before + 2, 'No third request starts after a failure')
    assert.ok((await $t('find').isVisible()) && (await $t('cancel-find').isHidden()), 'Find routes returns')
    assert.equal(await $t('via-1').inputValue(), pinName(pinS1), 'Stops keep their values')
    assert.doesNotMatch(await $t('status').textContent(), /No request sent/)
    await $t('status').scrollIntoViewIfNeeded()
    await shot(t, 'plan-stops-failed')
    mock.stops.fail = null

    // A leg whose answer is a route far from its pins is not usable: the core says so, and the count is told.
    mock.stops.fail = { leg: 1, answer: { status: 200, body: { trip: edinburgh.trip } } }
    await $t('find').click()
    await answerConsent(t, 'Find routes with stops', 'yes')
    await t.locator('#status', { hasText: 'No usable route for leg 2 of 3.' }).waitFor()
    assert.equal(await $t('status').textContent(), 'No usable route for leg 2 of 3. One of its points is too far from a road. 2 of 3 requests were sent.')
    assert.equal(legCalls().length, before + 4, 'No third request after an unusable leg')
    mock.stops.fail = null

    // Cancelling while leg 2 is pending: the request in flight counts as sent, the rest never start.
    let release
    mock.stops.hold = { leg: 1, gate: new Promise((r) => (release = r)) }
    await $t('find').click()
    await answerConsent(t, 'Find routes with stops', 'yes')
    await t.locator('#status', { hasText: 'Finding leg 2 of 3…' }).waitFor()
    assert.ok((await $t('cancel-find').isVisible()) && (await $t('find').isHidden()), 'Cancel replaces Find routes while finding')
    await until(() => legCalls().length === before + 6, 'leg 2 to be requested')
    assert.equal(legCalls().length, before + 6, 'Leg 1 was answered and leg 2 is pending')
    await $t('status').scrollIntoViewIfNeeded()
    await shot(t, 'plan-stops-finding')
    await $t('cancel-find').click()
    await t.locator('#status', { hasText: 'Cancelled. 2 of 3 requests were sent; the rest were not.' }).waitFor()
    assert.ok(await $t('find').isVisible(), 'Find routes is back')
    await $t('status').scrollIntoViewIfNeeded()
    await shot(t, 'plan-stops-cancelled')
    release()
    await until(() => mock.stops.hold.passed, 'the pending answer to be sent')
    await t.evaluate(() => new Promise((done) => requestAnimationFrame(() => done())))
    assert.equal(legCalls().length, before + 6, 'Still two requests after the pending answer arrives')
    mock.stops.hold = null

    // The trip, found: exactly three requests, in travel order, one at a time.
    const first = legCalls().length
    mock.peak = 0
    await $t('find').click()
    await answerConsent(t, 'Find routes with stops', 'yes')
    await $t('routes').waitFor({ state: 'visible' })
    const sentLegs = legCalls().slice(first)
    assert.equal(sentLegs.length, 3, 'One request for each leg')
    assert.equal(mock.peak, 1, 'One at a time')
    sentLegs.forEach((c, k) => {
      const body = JSON.parse(c.body)
      assert.deepEqual(body.locations.map((l) => [l.lat, l.lon]), [[stopPins[k].lat, stopPins[k].lon], [stopPins[k + 1].lat, stopPins[k + 1].lon]], 'Leg ' + (k + 1) + ' carries only its own two points')
      assert.deepEqual(Object.keys(body).sort(), singleKeys, 'A leg carries what a single route carries, and nothing else')
      assert.equal(c.headers, single.headers, 'The same headers as a single route')
      assert.ok(!c.referer && c.cookie === undefined, 'No referrer and no cookie')
      assert.ok(!JSON.stringify(body).includes(String(stopPins[(k + 2) % 4].lat)), 'Nothing about another leg')
    })
    assert.ok(!legCalls().some((c) => c.referer))
    assert.equal(await $t('routes-title').textContent(), 'Trip to ' + pinName(pinB))
    assert.equal(await $t('routes-from').textContent(), 'From ' + pinName(pinA) + ' · 2 stops · Car')
    assert.equal(await t.evaluate(() => document.activeElement?.id), 'routes-title', 'Focus goes to the heading')
    assert.equal(await $t('route-list').isVisible(), false, 'No option cards on the trip screen')
    assert.equal(await t.locator('button.leg').count(), 3, 'One button for each leg')
    // Leg 1: both walks are offered, and the trip takes them in.
    await t.locator('button.leg').nth(0).click()
    assert.ok((await $t('check-first-walk').isVisible()) && (await $t('check-walk').isVisible()), 'The first leg offers both walks')
    await $t('check-first-walk').click()
    await t.locator('#consent-title', { hasText: 'Check the first walk' }).waitFor()
    assert.match(await $t('consent').innerText(), /added to this leg\./)
    await t.locator('#consent button[value=yes]').click()
    await $t('routes-status').filter({ hasText: /^First walk added\.$/ }).waitFor()
    await $t('check-walk').click()
    await t.locator('#consent-title', { hasText: 'Check the final walk' }).waitFor()
    assert.match(await $t('consent').innerText(), /from stop 1, in a straight line\./)
    await t.locator('#consent button[value=yes]').click()
    await $t('routes-status').filter({ hasText: /^Final walk added\.$/ }).waitFor()
    assert.match(await $t('leg-line').textContent(), /, with walks$/)
    await $t('back').click()
    assert.match(await t.locator('button.leg').nth(0).innerText(), /First walk · 161 m · 2 min · Final walk · 156 m · 2 min/)
    const tripWords = async () => ({
      time: await $t('trip-time').textContent(),
      km: await $t('trip-km').textContent(),
      stays: await $t('trip-stays').textContent(),
      ferry: await $t('trip-ferry').textContent(),
      spoken: await $t('trip-spoken').textContent(),
    })
    // The totals are the core's, for the fixture's walks on leg 1 (re-derived from bayStops: 10, 3 and 7 minutes and 20 of stay).
    assert.deepEqual(await tripWords(), { time: '40 min', km: '7.0 km', stays: 'Includes 20 min of stays', ferry: 'Includes a ferry. Check its times before you go.', spoken: 'Trip, 40 min, 7.0 km, includes 20 min of stays' })
    const labels = await t.locator('button.leg').evaluateAll((bs) => bs.map((b) => [b.getAttribute('aria-label'), [...b.children].filter((c) => !c.hasAttribute('aria-hidden')).map((c) => (c.classList.contains('tags') ? [...c.children].map((t) => t.textContent).join(' ') : c.innerText)).join(' ')]))
    assert.match(labels[0][0], new RegExp('^Leg 1 of 3, to stop 1, ' + pinName(pinS1) + '\\. 10 min, 2\\.8 km\\. Stay 20 min\\. First walk · 161 m · 2 min · Final walk · 156 m · 2 min\\. '))
    assert.match(labels[1][0], new RegExp('^Leg 2 of 3, to stop 2, ' + pinName(pinS2) + '\\. 3 min, 1\\.1 km\\. Unrouted · 66 m at start · 42 m at finish\\. Allow extra time\\. Route 1 of 2\\. Change\\.$'))
    assert.match(labels[2][0], new RegExp('^Leg 3 of 3, to the destination, ' + pinName(pinB) + '\\. 7 min, 3\\.2 km\\. Ferry, Tolls, Rough surface\\. Directions\\.$'))
    for (const [label, text] of labels) for (const word of text.split(/\s+/).filter((w) => /[a-z0-9]/i.test(w))) assert.ok(label.includes(word.replace(/[,.]$/, '')), 'The name has the visible word ' + word + ': ' + label)
    assert.deepEqual(await t.locator('button.leg .leg-time').allTextContents(), ['10 min', '3 min', '7 min'])
    assert.deepEqual(await t.locator('button.leg .leg-line').allTextContents().then((x) => x.filter((l) => / km/.test(l))), ['2.8 km · Stay 20 min', '1.1 km', '3.2 km'])
    assert.equal(await $t('save').isVisible(), true, 'A trip can be saved')
    assert.equal(await t.locator('#canvas polyline.route-main').count(), 3, 'Three legs on the map')
    assert.equal(await t.locator('#canvas .stop-num').allTextContents().then((x) => x.join()), '1,2', 'Numbered stop markers')
    assert.equal(await t.locator('#canvas .route-alt').count(), 0, 'No alternatives on the trip map')
    await shot(t, 'routes-stops')

    // A leg's own view: option cards, walks for that leg, and the trip updated by what is chosen.
    const stopsMark = (i) => t.locator('#canvas .stop-num').nth(i)
    await t.locator('button.leg').nth(1).click()
    assert.equal(await $t('routes-title').textContent(), 'Leg 2 of 3')
    assert.equal(await $t('routes-from').textContent(), pinName(pinS1) + ' to ' + pinName(pinS2) + ' · Car')
    assert.equal(await $t('leg-line').textContent(), 'In this trip: 3 min · 1.1 km')
    assert.equal(await t.locator('#route-list .route').count(), 2)
    assert.equal(await $t('start').textContent(), 'Start from this leg')
    assert.ok((await $t('check-walk').isVisible()) && (await $t('check-first-walk').isHidden()), 'A later leg offers the final walk only')
    assert.match(await $t('routes-from').textContent(), /Car$/)
    await $t('walks-section').scrollIntoViewIfNeeded()
    await shot(t, 'routes-stops-leg-walk')
    const askedWalk = legCalls().length
    await $t('check-walk').click()
    await t.locator('#consent-title', { hasText: 'Check the final walk' }).waitFor()
    const walkText = await $t('consent').innerText()
    assert.match(walkText, /The road route ends about 40 m from stop 2, in a straight line\./)
    assert.match(walkText, /Where the road route ends and stop 2, nothing else\./)
    assert.match(walkText, /A walk that reaches both points is added to this leg\. Check parking and access\./)
    assert.doesNotMatch(walkText, /destination/i)
    await shot(t, 'consent-walk-stop')
    await t.locator('#consent button[value=no]').click()
    await $t('routes-status').filter({ hasText: 'No request sent.' }).waitFor()
    assert.equal(legCalls().length, askedWalk, 'Refusing the walk sends nothing')
    await t.locator('#route-list .route').nth(1).click()
    assert.equal(await $t('leg-line').textContent(), 'In this trip: 3 min · 1.2 km')
    assert.equal(await t.locator('#canvas .route-alt').count(), 1, 'One grey and one amber line in the leg view')
    assert.deepEqual(await t.locator('#canvas .stop-num').allTextContents(), ['1', '2'], 'Between marker 1 and marker 2')
    await shot(t, 'routes-stops-leg')
    await $t('back').click()
    assert.equal(await t.evaluate(() => document.activeElement?.getAttribute('aria-label')?.startsWith('Leg 2 of 3')), true, 'Focus returns to the leg that opened')
    const row2 = await t.locator('button.leg').nth(1).innerText()
    assert.match(row2, /1\.2 km/)
    assert.match(row2, /Route 2 of 2 · Change/)
    assert.deepEqual(await tripWords().then((w) => [w.time, w.km]), ['40 min', '7.1 km'], 'The totals follow the choice')
    // The first option again: the trip goes back to what it was.
    await t.locator('button.leg').nth(1).click()
    await t.locator('#route-list .route').nth(0).click()
    assert.equal(await $t('leg-line').textContent(), 'In this trip: 3 min · 1.1 km')
    await $t('back').click()
    assert.deepEqual(await tripWords().then((w) => [w.time, w.km]), ['40 min', '7.0 km'])
    // A last leg with no gap offers no walk.
    await t.locator('button.leg').nth(2).click()
    assert.ok(await $t('walks-section').isHidden(), 'No gap, no walk offer')
    await $t('back').click()
    assert.equal(await $t('start').textContent(), 'Start')

    // Guidance across the legs. Leg 1: first walk, road, final walk to the first stop.
    const watchesBefore = calls.length
    const [firstWalk, lastWalk] = [walkFix.firstWalk.path, walkFix.walk.path]
    await $t('start').click()
    await t.locator('#consent-title', { hasText: 'Follow with your location' }).waitFor()
    await shot(t, 'consent-follow-trip')
    await t.locator('#consent button[value=yes]').click()
    await $t('guide').waitFor({ state: 'visible' })
    await t.waitForFunction(() => window.__geo.starts === 1)
    assert.match(await $t('eta').textContent(), /^First walk ends about \d\d:\d\d$/)
    await emitAlong(t, firstWalk, 15)
    await emitEnd(t, firstWalk)
    await $t('next-stage').filter({ hasText: 'Next · Drive' }).waitFor()
    assert.equal(await watches(t), 0, 'A stage end stops location')
    await $t('next-stage').click()
    await t.waitForFunction(() => window.__geo.starts === 2)
    assert.match(await $t('eta').textContent(), /^Road route ends about \d\d:\d\d$/)
    assert.ok(await $t('finish').isHidden(), 'With a ferry ahead the core gives no finish, so none is shown')
    await emitAlong(t, legPaths[0], 40)
    await emitEnd(t, legPaths[0])
    await $t('next-stage').filter({ hasText: 'Next · Final walk' }).waitFor()
    await $t('next-stage').click()
    await t.waitForFunction(() => window.__geo.starts === 3)
    assert.match(await $t('eta').textContent(), /^Arrive at stop 1 about \d\d:\d\d$/, 'The last stage of a part that ends at a stop says so')
    await emitAlong(t, lastWalk, 40, 5, 0, 80)
    await shot(t, 'guide-stop-leg')
    await emitAlong(t, lastWalk, 15, 5, 80)
    await emitEnd(t, lastWalk)
    await t.locator('#turn-text', { hasText: 'Stop 1 of 2. Planned stay 20 minutes.' }).waitFor()
    assert.equal(await $t('turn-distance').textContent(), '', 'No distance slot at a stop')
    assert.equal(await $t('next-stage').textContent(), 'Next · ' + pinName(pinS2))
    assert.equal(await watches(t), 0, 'Location is off at the stop')
    assert.equal(await t.evaluate(() => window.__geo.starts), 3)
    // With no voice, the core's own note is announced once; nothing is spoken.
    await t.waitForFunction(() => document.getElementById('guide-announce').textContent === 'Stop 1 of 2. Planned stay 20 minutes.')
    assert.deepEqual(await t.evaluate(() => window.__spoken), [], 'Nothing is spoken without an on-device voice')
    assert.ok(await $t('eta').isHidden(), 'No ETA at a stop')
    assert.doesNotMatch(await $t('guide').innerText(), /\bleft\b|Arrive (at stop \d )?about/)
    assert.equal(await $t('next-desc').textContent(), 'Starts leg 2 of 3 and turns location on.')
    assert.equal(await $t('next-stage').getAttribute('aria-describedby'), 'next-desc')
    assert.equal(await t.evaluate(() => document.activeElement?.id), 'next-stage', 'Focus goes to Next')
    assert.equal(await t.evaluate(() => { const n = document.getElementById('next-stage'); const a = document.getElementById('arrival'); return !!(n.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING) }), true, 'Next comes before the arrival line')
    assert.match(await $t('arrival').textContent(), /^Location stopped\. This app did not send your position/)
    await shot(t, 'guide-stop-end')
    // Stop here: Start resumes at the next leg.
    await $t('stop').click()
    await $t('routes').waitFor({ state: 'visible' })
    assert.equal(await $t('routes-status').textContent(), 'Guidance stopped at stop 1 of 2. Location is off.')
    assert.equal(await $t('start').textContent(), 'Start leg 2 of 3')
    await $t('start').click()
    await t.waitForFunction(() => window.__geo.starts === 4)
    assert.equal(await $t('turn-text').textContent(), 'Drive south on the bay road.')
    assert.equal(await $t('consent').isHidden(), true, 'The follow consent holds for the visit')
    assert.match(await $t('eta').textContent(), /^Arrive at stop 2 about \d\d:\d\d$/)
    // Stop on the road: Start comes back to this leg.
    await emitAlong(t, legPaths[1].slice(0, 20), 30)
    await $t('stop').click()
    assert.equal(await $t('routes-status').textContent(), 'Guidance stopped on leg 2 of 3. Location is off.')
    assert.equal(await $t('start').textContent(), 'Start leg 2 of 3')
    await shot(t, 'routes-stops-stopped')
    await $t('start').click()
    await t.waitForFunction(() => window.__geo.starts === 5)
    // Off the road on a stop leg: a new route is asked about with the staged wording.
    const [olat, olon] = along(legPaths[1], 300, 300)[0]
    await emitAlong(t, legPaths[1].slice(0, 12), 20)
    for (let n = 0; n < 6; n++) await t.evaluate(([pts, off]) => window.__emit(pts, 8, off), [[[olat, olon + (250 + n * 10) / 69000]], n * 1000])
    await $t('turn-distance').filter({ hasText: 'Off route' }).waitFor()
    await $t('reroute').click()
    await t.locator('#consent-title', { hasText: 'New route from here' }).waitFor()
    const rerouteText = await $t('consent').innerText()
    assert.match(rerouteText, /Your current position and where this part of the journey ends\./)
    assert.doesNotMatch(rerouteText, /the destination/)
    await shot(t, 'consent-reroute-stop')
    await t.locator('#consent button[value=no]').click()
    // Back on the road to its end, 42 m short of the pin.
    await emitAlong(t, legPaths[1], 30, 5, 330)
    await emitEnd(t, legPaths[1])
    await t.locator('#turn-text', { hasText: /^Road route ends here\. The pin is about \d+ metres away in a straight line\. Check access\. Stop 2 of 2\.$/ }).waitFor()
    assert.equal(await $t('next-stage').textContent(), 'Next · ' + pinName(pinB))
    assert.equal(await watches(t), 0)
    await shot(t, 'guide-stop-end-gap')
    await $t('next-stage').click()
    await t.waitForFunction(() => window.__geo.starts === 6)
    assert.match(await $t('eta').textContent(), /^Arrive about \d\d:\d\d$/, 'The last part arrives at the destination')
    await emitAlong(t, legPaths[2], 40)
    await emitEnd(t, legPaths[2])
    await $t('turn-distance').filter({ hasText: 'Arrived' }).waitFor()
    assert.equal(await $t('stop').textContent(), 'Done')
    assert.equal(await watches(t), 0)
    await shot(t, 'guide-trip-arrived')
    await $t('stop').click()
    assert.equal(await $t('routes-status').textContent(), 'You arrived. Location is off.')
    assert.equal(await $t('start').textContent(), 'Start', 'After Done, Start begins again')
    assert.equal(calls.length, watchesBefore, 'Guidance across the legs sent nothing')
    assert.equal(await t.evaluate(async () => (await caches.keys()).includes('navigation-journey-v1')), false, 'Nothing about progress or the trip is stored')
    // Order A, last step: with no stops the route consent holds, so no question is asked.
    await $t('back').click()
    await $t('plan-title').waitFor()
    assert.equal(await $t('via-2').inputValue(), pinName(pinS2), 'The stops are still there after the trip')
    await t.click('#stop-list li:nth-child(1) button.text')
    await t.click('#stop-list li:nth-child(1) button.text')
    assert.ok(await $t('stops').isHidden() && (await $t('add-stop').isVisible()))
    assert.equal(await t.evaluate(() => document.activeElement?.id), 'add-stop', 'Removing the last stop puts the focus on Add a stop')
    const twoPoint = legCalls().length
    await planRoute(t)
    await $t('find').click()
    await $t('routes').waitFor({ state: 'visible' })
    assert.equal(legCalls().length, twoPoint + 1, 'A two-point route after a trip is one request')
    assert.equal(await $t('consent').isHidden(), true, 'Only the route consent, already given, covers it')
    await ctx.close()
  }
  {
    // The finish line: the core's minutes after this stage, with no ferry ahead. Absent otherwise.
    mock.stops.noFerry = true
    const [ctx, t] = await tripContext({ width: 390, height: 844 })
    lastPage = t
    const $t = (id) => t.locator('#' + id)
    await planTrip(t)
    await $t('find').click()
    await answerConsent(t, 'Find routes with stops', 'yes')
    await $t('routes').waitFor({ state: 'visible' })
    const plans = stopsFix.legs.map((l) => nodeCore.plan(l.request, JSON.stringify(noFerry(l.response))))
    const tc = nodeCore.trip()
    plans.forEach((plan, k) => tc.set(k, plan, 0))
    const record = tc.record(stopPins.slice(1).map((_, k) => pinName(stopPins[k + 1])), [20, 0], 0)
    const sess = nodeCore.guidePart(record, 0, 'road')
    const info = sess.info()
    sess.free()
    assert.equal(typeof info.afterMinutes, 'number', 'The core gives minutes after the first leg when no ferry is ahead')
    const clock = (ms) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' })
    const lo = Date.now()
    await $t('start').click()
    await answerConsent(t, 'Follow with your location', 'yes')
    await $t('guide').waitFor({ state: 'visible' })
    await t.waitForFunction(() => window.__geo.starts === 1)
    const shown = await $t('finish').textContent()
    const hi = Date.now()
    const wanted = [clock(lo + (info.minutes + info.afterMinutes) * 60000), clock(hi + (info.minutes + info.afterMinutes) * 60000)]
    assert.match(shown, /^Finish about \d\d:\d\d, with stays$/)
    assert.ok(wanted.some((w) => shown === 'Finish about ' + w + ', with stays'), shown + ' against ' + wanted)
    await shot(t, 'guide-finish-stops')
    await emitAlong(t, legPaths[0], 40)
    await emitEnd(t, legPaths[0])
    assert.ok(await $t('finish').isHidden(), 'No finish line at a stop')
    await ctx.close()
    mock.stops.noFerry = false
  }
  {
    // Saved trips: one slot shared with a single route. Nothing is stored before consent.
    const [ctx, t] = await tripContext({ width: 390, height: 844 })
    lastPage = t
    const $t = (id) => t.locator('#' + id)
    const slot = () => t.evaluate(async () => { if (!(await caches.keys()).includes('navigation-journey-v1')) return null; const c = await caches.open('navigation-journey-v1'); const [k] = await c.keys(); return k ? (await (await c.match(k)).json()) : null })
    assert.equal(await slot(), null, 'Nothing is stored at the start')
    // A single route first: it takes the slot.
    await planRoute(t)
    await $t('find').click()
    await answerConsent(t, 'Find routes online', 'yes')
    await $t('routes').waitFor({ state: 'visible' })
    await $t('save').click()
    await t.locator('#consent-title', { hasText: 'Save for offline use' }).waitFor()
    assert.doesNotMatch(await $t('consent').innerText(), /Includes|Replaces/)
    await t.locator('#consent button[value=yes]').click()
    await $t('routes-status').filter({ hasText: /^Saved on this device/ }).waitFor()
    assert.equal((await slot()).journey.version, 1, 'A single route is a version 1 record')
    await $t('back').click()
    await $t('saved').waitFor({ state: 'visible' })
    assert.equal(await $t('saved-title').textContent(), 'Saved route')
    // Now a trip: its consent says what it includes and what it replaces; refusing stores nothing.
    await planTrip(t)
    await $t('find').click()
    await answerConsent(t, 'Find routes with stops', 'yes')
    await $t('routes').waitFor({ state: 'visible' })
    assert.ok(await $t('save').isVisible(), 'A trip can be saved')
    const before = JSON.stringify(await slot())
    await $t('save').click()
    await t.locator('#consent-title', { hasText: 'Save for offline use' }).waitFor()
    const text = await $t('consent').innerText()
    assert.match(text, /Includes\s*Your start, 2 stops and destination, the stay times, and the chosen route for each leg\./)
    assert.match(text, /Replaces\s*Your saved route to /)
    await shot(t, 'consent-save-stops')
    await t.locator('#consent button[value=no]').click()
    assert.equal(JSON.stringify(await slot()), before, 'Refusing stores nothing and keeps the saved route')
    await $t('save').click()
    await answerConsent(t, 'Save for offline use', 'yes')
    await $t('routes-status').filter({ hasText: /^Saved on this device/ }).waitFor()
    const saved = await slot()
    assert.deepEqual(Object.keys(saved.journey).sort(), ['index', 'parts', 'stays', 'version'], 'Only the record, with no progress')
    assert.deepEqual([saved.journey.version, saved.journey.index, saved.journey.stays, saved.journey.parts.length], [2, 0, [20, 0], 3])
    assert.deepEqual(saved.journey.parts.map((x) => x.name), [pinName(pinS1), pinName(pinS2), pinName(pinB)])
    assert.ok(!/position|progress|resume|stage|accuracy/i.test(Object.keys(saved.journey).concat(saved.journey.parts.flatMap(Object.keys)).join()), 'No position or progress is stored')
    // The plan's card.
    await $t('back').click()
    await $t('saved').waitFor({ state: 'visible' })
    assert.equal(await $t('saved-title').textContent(), 'Saved trip')
    assert.equal(await $t('saved-name').textContent(), 'Cardiff Castle')
    assert.match(await $t('saved-detail').textContent(), /^Car · 2 stops · saved \d{1,2} \w{3} \d{4}$/)
    assert.equal(await $t('open-saved').getAttribute('aria-label'), 'Open saved trip to Cardiff Castle')
    await shot(t, 'plan-saved-stops')
    // Reopen with the service unreachable: totals from the core, parts guided from the record.
    unreachable = true
    const sent = calls.length
    await $t('open-saved').click()
    await $t('routes').waitFor({ state: 'visible' })
    assert.equal(await $t('routes-title').textContent(), 'Trip to Cardiff Castle')
    assert.equal(await $t('routes-from').textContent(), 'Car · 2 stops · saved route')
    assert.equal(await t.locator('button.leg').count(), 3)
    const savedWords = await t.evaluate(() => ({ time: document.getElementById('trip-time').textContent, km: document.getElementById('trip-km').textContent, stays: document.getElementById('trip-stays').textContent }))
    const want = nodeCore.savedTripSummary(saved.journey)
    assert.equal(savedWords.time, want.durationMinutes + ' min', 'The totals are the core\'s own for the saved record')
    assert.equal(savedWords.km, want.distanceKm.toFixed(1) + ' km')
    assert.match(savedWords.stays, /20 min of stays/)
    assert.doesNotMatch(await $t('leg-list').innerText(), /Route \d of \d|Change/, 'No choice on a saved trip')
    assert.equal((await t.locator('button.leg').first().innerText()).match(/Directions/)?.length, 1)
    assert.ok(await $t('save').isHidden(), 'Nothing to save again')
    assert.ok(await $t('check-traffic').isHidden(), 'No traffic request on a saved trip')
    assert.equal(await $t('traffic-note').textContent(), 'Saved trip. Traffic reports are not stored with it.')
    assert.equal(await $t('start').textContent(), 'Start')
    await shot(t, 'routes-saved-stops')
    await t.locator('button.leg').nth(1).click()
    assert.equal(await $t('routes-title').textContent(), 'Leg 2 of 3')
    assert.ok(await $t('step-list').locator('li').count() > 1, 'The leg lists its directions')
    assert.equal(await $t('start').textContent(), 'Start from this leg')
    await $t('start').click()
    await answerConsent(t, 'Follow with your location', 'yes')
    await $t('guide').waitFor({ state: 'visible' })
    await t.waitForFunction(() => window.__geo.starts === 1)
    assert.equal(await $t('turn-text').textContent(), 'Drive south on the bay road.')
    assert.match(await $t('eta').textContent(), /^Arrive at stop 2 about \d\d:\d\d$/)
    await emitAlong(t, legPaths[1], 40)
    await emitEnd(t, legPaths[1])
    await t.locator('#turn-text', { hasText: /Stop 2 of 2\.$/ }).waitFor()
    assert.equal(await $t('next-stage').textContent(), 'Next · ' + pinName(pinB))
    await $t('stop').click()
    await $t('routes').waitFor({ state: 'visible' })
    assert.equal(calls.length, sent, 'Reopening and guiding a saved trip sends nothing')
    unreachable = false
    // Delete: a confirmation first, then the slot is empty.
    await $t('back').click()
    await $t('forget-saved').click()
    await t.locator('#consent-title', { hasText: 'Delete saved trip' }).waitFor()
    assert.match(await $t('consent').innerText(), /The trip to Cardiff Castle, with its 2 stops, is removed from this device\./)
    await shot(t, 'delete-confirm-stops')
    await t.locator('#consent button[value=no]').click()
    assert.equal((await slot()).journey.version, 2, 'Cancelling keeps the trip')
    await $t('forget-saved').click()
    await answerConsent(t, 'Delete saved trip', 'yes')
    await $t('saved').waitFor({ state: 'hidden' })
    assert.equal(await slot(), null, 'Deleting removes the trip')
    await ctx.close()
  }
  {
    // Traffic on a trip: one check for the whole trip, the two shared files once, never a request for a leg.
    mock.traffic = () => bayStopsBulletin(Date.now() - 60000)
    const [ctx, t] = await tripContext({ width: 390, height: 844 })
    lastPage = t
    const $t = (id) => t.locator('#' + id)
    const since = calls.length
    const files = () => calls.slice(since).filter((c) => /^traffic\//.test(c.url)).map((c) => c.url)
    // Everything the check must leave alone: totals, times, distances, stays and notes, as the page words them.
    const figures = () =>
      t.evaluate(() => ({
        totals: ['trip-time', 'trip-km', 'trip-stays', 'trip-ferry', 'trip-spoken'].map((i) => document.getElementById(i).textContent),
        legs: [...document.querySelectorAll('button.leg')].map((b) => [...b.children].filter((c) => !c.classList.contains('tags') && !c.hasAttribute('aria-hidden')).map((c) => c.textContent)),
      }))
    const chips = () => t.locator('button.leg').evaluateAll((bs) => bs.map((b) => [...b.querySelectorAll('.tag.traffic')].map((c) => c.textContent)))
    await planTrip(t)
    await $t('find').click()
    await answerConsent(t, 'Find routes with stops', 'yes')
    await $t('routes').waitFor({ state: 'visible' })
    assert.ok((await $t('check-traffic').isVisible()) && (await $t('traffic-section').isVisible()), 'A car trip offers the check')
    assert.equal(await $t('traffic-note').textContent(), 'Optional. Official reports for Wales and road works in Scotland.')
    const before = await figures()
    const legRequests = legCalls().length
    // Refusing sends nothing and changes nothing.
    await $t('check-traffic').click()
    await t.locator('#consent-title', { hasText: 'Check traffic reports' }).waitFor()
    await t.locator('#consent button[value=no]').click()
    assert.deepEqual(files(), [], 'Refusing fetches nothing')
    await $t('traffic-note').filter({ hasText: /^Not checked\. Routes are compared without reports\.$/ }).waitFor()
    assert.deepEqual(await chips(), [[], [], []])
    // Accepting fetches the two shared files once, and nothing for any leg.
    await $t('check-traffic').click()
    await answerConsent(t, 'Check traffic reports', 'yes')
    await $t('check-traffic').filter({ hasText: 'Check again' }).waitFor()
    assert.deepEqual(files().sort(), ['traffic/scotland-v1.json', 'traffic/wales-v1.json'], 'Exactly the two shared files, once')
    assert.equal(legCalls().length, legRequests, 'No request for any leg')
    assert.deepEqual(await chips(), [['1 report nearby'], ['No reports nearby'], ['1 report nearby']], 'Each leg has the chip of its own chosen option')
    assert.equal(await t.locator('button.leg').nth(2).locator('.tags').evaluate((e) => e.lastElementChild.className), 'tag traffic', 'The traffic chip comes last')
    assert.equal(await t.locator('button.leg').nth(2).locator('.tags').evaluate((e) => [...e.children].map((c) => c.textContent).join('|')), 'Ferry|Tolls|Rough surface|1 report nearby')
    assert.match(await t.locator('button.leg').nth(0).getAttribute('aria-label'), /1 report nearby\. Route 1 of 2\. Change\.$/)
    assert.deepEqual(await figures(), before, 'Times, distances, stays and totals are exactly as before')
    assert.match(await $t('traffic-note').textContent(), /Traffic Wales.*Reports are advisory and never change a route time\./)
    await $t('traffic-note').scrollIntoViewIfNeeded()
    await shot(t, 'routes-stops-traffic')
    // Leg 1's view lists only its chosen option's reports.
    await t.locator('button.leg').nth(0).click()
    assert.equal(await $t('traffic-title').textContent(), 'Reports on this leg')
    assert.ok(await $t('check-traffic').isHidden(), 'The check is on the trip screen only')
    assert.deepEqual(await t.locator('#alerts li').allTextContents().then((x) => x.map((l) => /Bute Street: lane closed/.test(l))), [true])
    assert.deepEqual(await t.locator('#route-list .tag.traffic').allTextContents(), ['1 report nearby', 'No reports nearby'])
    await t.locator('#alerts li').first().scrollIntoViewIfNeeded()
    await shot(t, 'routes-stops-traffic-leg')
    // Another option in that leg: its own chip and no reports, and the other legs stay as they were.
    await t.locator('#route-list .route').nth(1).click()
    assert.equal(await t.locator('#alerts li').count(), 0, 'The second option has no reports')
    await $t('back').click()
    assert.deepEqual(await chips(), [['No reports nearby'], ['No reports nearby'], ['1 report nearby']])
    await t.locator('button.leg').nth(0).click()
    await t.locator('#route-list .route').nth(0).click()
    await $t('back').click()
    assert.deepEqual(await chips(), [['1 report nearby'], ['No reports nearby'], ['1 report nearby']])
    assert.deepEqual(await figures(), before, 'Back to the first option, the figures are the first ones again')
    await t.locator('button.leg').nth(2).click()
    assert.match(await t.locator('#alerts li').first().textContent(), /Dock Road: broken-down vehicle/)
    assert.equal(await t.locator('#alerts li').count(), 1)
    await $t('back').click()
    // Once a visit: checking again asks nothing.
    await $t('check-traffic').click()
    await t.waitForFunction(() => document.getElementById('check-traffic').disabled === false)
    assert.ok(await $t('consent').isHidden(), 'The consent holds for the visit')
    await until(() => files().length === 4, 'the second check')
    assert.equal(legCalls().length, legRequests, 'Still no request for any leg')
    // Other trips: the check leaves with the trip.
    await $t('back').click()
    await $t('plan-title').waitFor()
    assert.equal(await $t('alerts').locator('li').count(), 0)
    await ctx.close()
    mock.traffic = () => bulletin(Date.now() - 60000)
  }
  {
    // With an on-device voice the note at a stop is spoken once and not announced.
    const [ctx, v] = await tripContext({ width: 390, height: 844 }, { localVoice: true })
    lastPage = v
    await planTrip(v)
    await v.click('#find')
    await answerConsent(v, 'Find routes with stops', 'yes')
    await v.locator('#routes').waitFor({ state: 'visible' })
    await v.click('#start')
    await answerConsent(v, 'Follow with your location', 'yes')
    await v.waitForFunction(() => window.__geo.starts === 1)
    await v.click('#voice')
    assert.equal(await v.getAttribute('#voice', 'aria-checked'), 'true')
    await emitAlong(v, legPaths[0], 40)
    await emitEnd(v, legPaths[0])
    await v.locator('#turn-text', { hasText: /Stop 1 of 2\. Planned stay 20 minutes\.$/ }).waitFor()
    const note = await v.locator('#turn-text').textContent()
    assert.deepEqual((await v.evaluate(() => window.__spoken)).filter((s) => s === 'Device voice: ' + note), ['Device voice: ' + note], 'The core note is spoken exactly once')
    assert.equal(await v.locator('#guide-announce').textContent(), '', 'Spoken, so not announced as well')
    await v.evaluate(([pts]) => window.__emit(pts, 4), [[legPaths[0].at(-1)]])
    assert.equal((await v.evaluate(() => window.__spoken)).filter((s) => s === 'Device voice: ' + note).length, 1, 'Not repeated on later fixes')
    await ctx.close()
  }
  {
    // Order B: the trip first. Its consent never covers a later two-point route.
    const [ctx, t] = await tripContext({ width: 390, height: 844 })
    lastPage = t
    const $t = (id) => t.locator('#' + id)
    // A position as the start can never be reversed into a destination or a stop.
    await t.evaluate(() => (window.__geo.position = { latitude: 51.4831, longitude: -3.1822 }))
    await t.click('#here')
    await answerConsent(t, 'Use your location', 'yes')
    await t.waitForFunction(() => /^Your location at/.test(document.getElementById('from').value))
    await placeIn(t, 'to', pinB)
    assert.ok(await $t('reverse').isHidden(), 'No Reverse from your location')
    await t.click('#add-stop')
    await placeIn(t, 'via-1', pinS1)
    assert.ok(await $t('reverse').isHidden(), 'Still none with a stop')
    await placeIn(t, 'from', pinA)
    assert.ok(await $t('reverse').isVisible(), 'A searched start can be reversed')
    await t.click('#add-stop')
    await placeIn(t, 'via-2', pinS2)
    await t.selectOption('#stay-1', '20')
    const start = legCalls().length
    await $t('find').click()
    await answerConsent(t, 'Find routes with stops', 'yes')
    await $t('routes').waitFor({ state: 'visible' })
    assert.equal(legCalls().length, start + 3)
    await $t('back').click()
    await t.click('#stop-list li:nth-child(1) button.text')
    await t.click('#stop-list li:nth-child(1) button.text')
    await planRoute(t)
    await $t('find').click()
    await t.locator('#consent-title', { hasText: 'Find routes online' }).waitFor()
    assert.match(await $t('consent-facts').innerText(), /Your start and destination, how you travel and any roads to avoid\. Nothing else\./)
    await t.locator('#consent button[value=no]').click()
    assert.equal(legCalls().length, start + 3, 'Refusing the two-point route sends nothing')
    await $t('find').click()
    await answerConsent(t, 'Find routes online', 'yes')
    await $t('routes').waitFor({ state: 'visible' })
    assert.equal(legCalls().length, start + 4)
    await ctx.close()
  }
  mock.stops.active = false
  console.log('stops passed')
  // The trip's screens in other shapes: no sideways scrolling, large targets, and the buttons that matter in view.
  mock.stops.active = true
  for (const [width, height] of [[320, 640], [844, 390], [1180, 820]]) {
    const [ctx, p] = await tripContext({ width, height })
    lastPage = p
    const size = width + 'x' + height
    const inView = (id) => p.evaluate((i) => ((r) => r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth)(document.getElementById(i).getBoundingClientRect()), id)
    const small = (root) => p.evaluate((r) => [...document.querySelectorAll(r + ' button, ' + r + ' select')].filter((b) => b.offsetParent && b.getBoundingClientRect().height < 44).map((b) => b.id || b.textContent), root)
    const overflow = () => p.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    await planTrip(p)
    assert.ok((await overflow()) <= 0, size + ' plan scrolls sideways')
    assert.deepEqual(await small('#plan'), [], size + ' plan has small targets')
    if (height < 480) assert.ok(await inView('find'), size + ' Find routes is out of view with two stops')
    await shot(p, 'plan-stops-' + size)
    await p.click('#find')
    await p.locator('#consent-title', { hasText: 'Find routes with stops' }).waitFor()
    await shot(p, 'consent-stops-' + size)
    await p.locator('#consent button[value=no]').scrollIntoViewIfNeeded()
    await p.locator('#consent button[value=yes]').click()
    await p.locator('#routes').waitFor({ state: 'visible' })
    assert.ok((await overflow()) <= 0, size + ' routes scroll sideways')
    assert.deepEqual(await small('#routes'), [], size + ' routes have small targets')
    assert.ok(await inView('start'), size + ' Start is out of view')
    await shot(p, 'routes-stops-' + size)
    assert.match(await p.locator('button.leg').nth(0).getAttribute('aria-label'), /^Leg 1 of 3, to stop 1, Senedd\. 6 min, 2\.4 km\. Stay 20 min\./, size + ' the leg is named for its stop')
    assert.equal(await p.locator('button.leg .leg-name').nth(1).textContent(), 'Wales Millennium Centre, Cardiff Bay')
    assert.ok(await p.evaluate(() => [...document.querySelectorAll('button.leg')].every((b) => b.scrollWidth <= b.clientWidth + 1)), size + ' a long stop name stays inside its row')
    await p.locator('button.leg').nth(1).click()
    assert.ok(await inView('start'), size + ' Start from this leg is out of view')
    assert.deepEqual(await small('#routes'), [], size + ' leg view has small targets')
    await shot(p, 'routes-stops-leg-' + size)
    await p.click('#back')
    await p.click('#start')
    await p.locator('#consent button[value=yes]').click()
    await p.locator('#guide').waitFor({ state: 'visible' })
    await p.waitForFunction(() => window.__geo.starts === 1)
    await p.evaluate(([pts]) => window.__emit(pts), [along(legPaths[0], 0, Infinity, 40)])
    await p.evaluate(([pts]) => window.__emit(pts, 4), [[legPaths[0].at(-1), legPaths[0].at(-1), legPaths[0].at(-1)]])
    await p.locator('#turn-text', { hasText: /Stop 1 of 2\. Planned stay 20 minutes\.$/ }).waitFor()
    assert.ok((await inView('next-stage')) && (await inView('stop')), size + ' Next and Stop are in view at a stop')
    assert.equal(await p.locator('#next-stage').textContent(), 'Next · Wales Millennium Centre, Cardiff Bay', size + ' the long name is shown whole')
    assert.ok(await p.evaluate(() => { const n = document.getElementById('next-stage'); return n.scrollWidth <= n.clientWidth + 1 && n.getBoundingClientRect().right <= innerWidth }), size + ' the long Next label stays on the screen')
    await shot(p, 'guide-stop-end-' + size)
    await p.click('#next-stage')
    await p.waitForFunction(() => window.__geo.starts === 2)
    assert.equal(await p.locator('#turn-text').textContent(), 'Drive south on the bay road.', size + ' Next opens the next leg')
    assert.ok(await p.locator('#consent').isHidden(), size + ' with no question on the tap')
    await p.evaluate(([pts]) => window.__emit(pts), [along(legPaths[1], 0, Infinity, 40)])
    await p.evaluate(([pts]) => window.__emit(pts, 4), [[legPaths[1].at(-1), legPaths[1].at(-1), legPaths[1].at(-1)]])
    await p.locator('#turn-text', { hasText: /Stop 2 of 2\.$/ }).waitFor()
    assert.ok((await inView('next-stage')) && (await inView('stop')), size + ' Next and Stop are in view at a stop with a road gap')
    await shot(p, 'guide-stop-end-gap-' + size)
    await ctx.close()
    console.log(size, 'trip layout passed')
  }
  mock.stops.active = false

  // With an on-device voice, prompts are spoken by that voice only.
  const spoken = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' })
  watch(spoken)
  await spoken.addInitScript(devices, { localVoice: true })
  const v = await spoken.newPage()
  v.setDefaultTimeout(15000)
  await v.goto(server.site)
  await v.waitForSelector('body[data-ready=true]')
  await v.fill('#to', '51.4643, -3.1631')
  await v.locator('#to-results button').first().click()
  await v.fill('#from', '51.4821, -3.1811')
  await v.locator('#from-results button').first().click()
  await v.click('#find')
  await v.locator('#consent button[value=yes]').click()
  await v.click('#start')
  await v.locator('#consent button[value=yes]').click()
  await v.locator('#guide').waitFor({ state: 'visible' })
  await v.waitForFunction(() => window.__geo.starts === 1)
  await v.click('#voice')
  assert.equal(await v.getAttribute('#voice', 'aria-checked'), 'true')
  await v.evaluate(([pts]) => window.__emit(pts), [along(paths[0], 0, 600, 20)])
  const said = await v.evaluate(() => window.__spoken)
  assert.equal(await v.textContent('#guide-announce'), '', 'With the voice on, nothing is announced')
  // A hidden page pauses location and the wake lock; showing it again says so.
  const toggle = (hidden) => v.evaluate((h) => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => h }); document.dispatchEvent(new Event('visibilitychange')) }, hidden)
  await toggle(true)
  assert.equal(await v.evaluate(() => window.__geo.watches.size), 0, 'A hidden page stops location')
  await toggle(false)
  await v.locator('#guide-status', { hasText: 'Guidance paused while this page was hidden.' }).waitFor()
  assert.equal(await v.evaluate(() => window.__wake.requests), 2, 'Returning asks for the wake lock again')
  assert.ok(said.length > 0, 'Prompts are spoken')
  assert.ok(said.every((s) => s.startsWith('Device voice: ')), 'Only the on-device voice speaks: ' + said.join(' | '))
  // Leaving the route is spoken only once it is sustained.
  const [vlat, vlon] = along(paths[0], 600, 600)[0]
  await v.evaluate(([pts, off]) => window.__emit(pts, 8, off), [[[vlat, vlon + 300 / 69000]], 1000])
  await v.locator('#turn-distance', { hasText: 'Off route' }).waitFor()
  assert.ok(!(await v.evaluate(() => window.__spoken)).some((t) => /Off route/.test(t)), 'One stray fix is not announced')
  for (let k = 1; k <= 6; k++) await v.evaluate(([pts, off]) => window.__emit(pts, 8, off), [[[vlat, vlon + (300 + k * 10) / 69000]], 1000 + k * 1000])
  assert.ok((await v.evaluate(() => window.__spoken)).some((t) => /Device voice: Off route\. Head \w/.test(t)), 'A sustained deviation is announced')
  await spoken.close()
  console.log('On-device voice passed:', said[0])

  // Scotland: a closure on the drive ends on the device while Welsh reports
  // stay current, and a stale Scottish file is refused on its own.
  const closureEnds = Date.now() + 8000
  mock.scotland = () =>
    scottishWorks(Date.now() - 3 * 3600000, [
      { id: 'EX002-SYNTHETIC/1', lat: 55.9519, lon: -3.1994, kind: 'closure', title: 'Princes Street, Edinburgh: road closed', detail: 'between Hanover Street and Frederick Street', status: 'active', start: Date.now() - 3600000, end: closureEnds },
      // Rose Street, about 120 m north of the drive: within the Welsh radius, beyond the Scottish one.
      { id: 'EX003-SYNTHETIC/1', lat: 55.9530, lon: -3.1994, kind: 'works', title: 'Rose Street, Edinburgh: lane closure', status: 'active', start: Date.now() - 3600000, end: Date.now() + 3600000 },
      // Scheduled to have started, but not reported as started.
      { id: 'EX004-SYNTHETIC/1', lat: 55.9504, lon: -3.2070, kind: 'works', title: 'Princes Street, Edinburgh: temporary traffic lights', status: 'planned', start: Date.now() - 2 * 3600000, end: Date.now() + 5 * 3600000 },
    ])
  mock.traffic = () => bulletin(Date.now() - 60000)
  const scot = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' })
  watch(scot)
  await scot.addInitScript(devices)
  const e = await scot.newPage()
  e.setDefaultTimeout(15000)
  await e.goto(server.site)
  await e.waitForSelector('body[data-ready=true]')
  await e.fill('#to', '55.9533, -3.1883')
  await e.locator('#to-results button').first().click()
  await e.fill('#from', '55.9496, -3.2105')
  await e.locator('#from-results button').first().click()
  await e.click('#find')
  await e.locator('#consent button[value=yes]').click()
  await e.locator('#routes').waitFor({ state: 'visible' })
  const scotBefore = calls.filter((c) => c.url === 'traffic/scotland-v1.json').length
  await e.click('#check-traffic')
  await e.locator('#consent button[value=yes]').click()
  await e.locator('#route-list .route', { hasText: '2 reports nearby, 1 planned' }).waitFor()
  const closure = await e.textContent('#alerts')
  assert.match(closure, /Road closed · .* along Princes Street, Edinburgh: road closed, between Hanover Street and Frederick Street \(until /)
  assert.match(closure, /Planned road works · .* along Princes Street, Edinburgh: temporary traffic lights \(planned from .*, not confirmed as started; until /)
  assert.doesNotMatch(closure, /Rose Street/, 'Works on a parallel street 120 m away are not on this drive')
  await e.locator('#route-list .route', { hasText: '1 report nearby, 1 planned' }).waitFor({ timeout: 15000 })
  assert.ok(Date.now() >= closureEnds, 'The closure dropped out when it ended')
  assert.doesNotMatch(await e.textContent('#alerts'), /Road closed/)
  assert.match(await e.textContent('#traffic-note'), /Traffic Wales © Crown copyright/, 'Welsh reports are still current')
  assert.equal(calls.filter((c) => c.url === 'traffic/scotland-v1.json').length, scotBefore + 1, 'No new download')
  // A route partly in Scotland is told which part was checked, never plainly
  // "No reports nearby".
  mock.scotland = () => scottishWorks(Date.now() - 3600000)
  await e.click('#back')
  await e.fill('#to', '55.1200, -3.3500')
  await e.locator('#to-results button').first().click()
  await e.fill('#from', '54.8920, -2.9320')
  await e.locator('#from-results button').first().click()
  await e.click('#find')
  await e.locator('#routes').waitFor({ state: 'visible' })
  await e.click('#check-traffic')
  await e.locator('#route-list .route', { hasText: 'No reports nearby in Scotland (rest of route not covered)' }).waitFor()
  mock.scotland = () => scottishWorks(Date.now() - 31 * 3600000)
  await e.click('#check-traffic') // consent for the shared files holds for this visit
  await e.locator('#traffic-note', { hasText: 'No current Scottish road works are available.' }).waitFor()
  assert.match(await e.textContent('#traffic-note'), /Traffic Wales © Crown copyright/)
  await scot.close()
  console.log('Scottish closure ended on the device and a stale Scottish file was refused, with Welsh reports current')
  // ---------- Stage 1: the key, error classes and redirects ----------
  {
    // No key stored: the page loads and asks for nothing.
    calls.length = 0
    const bare = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce', colorScheme: scheme })
    watch(bare)
    await bare.addInitScript(devices, { unpaired: true })
    const u = await bare.newPage()
    u.setDefaultTimeout(15000)
    await u.goto(server.site)
    await u.waitForSelector('body[data-ready=true]')
    assert.equal(calls.length, 0, 'Check 1: an unpaired browser requests nothing on load')
    assert.equal(await u.evaluate(() => localStorage.getItem('navigation-service-v1')), null, 'Nothing is stored without a pairing')
    await bare.close()

    // Every service request carries the key, and no URL or body holds it.
    assert.ok(calls.length === 0)
    const mark = calls.length
    const kp = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce', colorScheme: scheme })
    watch(kp)
    await kp.addInitScript(devices)
    const k = await kp.newPage()
    k.setDefaultTimeout(15000)
    await k.goto(server.site)
    await k.waitForSelector('body[data-ready=true]')
    await k.fill('#to', '51.4643, -3.1631')
    await k.locator('#to-results button').first().click()
    await k.fill('#from', '51.4821, -3.1811')
    await k.locator('#from-results button').first().click()
    await k.click('#find')
    await k.locator('#consent button[value=yes]').click()
    await k.locator('#routes').waitFor({ state: 'visible' })
    await k.click('#check-traffic')
    await k.locator('#consent button[value=yes]').click()
    await k.locator('#traffic-note', { hasText: /Traffic Wales/ }).waitFor()
    const sent = calls.slice(mark)
    assert.ok(sent.length >= 3, 'Route and traffic requests were made')
    assert.ok(sent.every((c) => c.authorized), 'Check 4: every request carries the key')
    assert.ok(sent.every((c) => !c.url.includes(fixtureKey) && !(c.body ?? '').includes(fixtureKey)), 'No URL or body holds the key')
    assert.ok(!(await k.evaluate(() => document.body.innerText + [...document.querySelectorAll('*')].flatMap((e) => [...e.attributes].map((a) => a.value)).join(' '))).includes(fixtureKey), 'Check 13: the key is on no part of the page')

    // A refused redirect never reaches the other host, and says so.
    const target = await new Promise((resolve) => {
      const sock = listen((s) => (target.hits++, s.destroy()))
      sock.listen(0, 'localhost', () => resolve(Object.assign(sock, { hits: 0 })))
    })
    mock.redirectTo = 'http://localhost:' + target.address().port + '/x'
    await k.click('#back')
    await k.click('#find')
    await k.locator('#status', { hasText: 'answered with a redirect. This app does not follow redirects, so nothing was sent on.' }).waitFor()
    assert.equal(target.hits, 0, 'Check 5: the other host saw no connection')
    assert.doesNotMatch(await k.textContent('#status'), /No route:|Service unavailable/)
    target.close()
    mock.redirectTo = null

    // Error classes in the page's words.
    const cases = [
      [{ key: 'x' }, /did not accept this key\. If the key was changed, open the new pairing link\./],
      [{ status: 429 }, /is busy\. Try again in a minute\./],
      [{ status: 500 }, /had a problem \(500\)\. Try again later\./],
    ]
    for (const [how, text] of cases) {
      if (how.key) mock.key = rotatedKey
      if (how.status) mock.refuse = how.status
      await k.click('#find')
      await k.locator('#status', { hasText: text }).waitFor()
      assert.doesNotMatch(await k.textContent('#status'), /No route:|Service unavailable \(/)
      mock.key = fixtureKey
      mock.refuse = null
    }
    await kp.close()
    for (const c of calls.slice(mark)) assert.ok(!c.url.includes(fixtureKey))
    console.log('The key travelled on every request, a redirect was refused, and each error class said its own words')
  }
  // ---------- Stages 2 and 3: Your service, and a browser that is not paired ----------
  {
    const host = new URL(server.site).host
    const esc = (t) => t.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
    const link = (key = fixtureKey) => server.site + '#pair=' + key
    const fresh = async (options = { unpaired: true }, size = { width: 390, height: 844 }) => {
      const ctx = await browser.newContext({ viewport: size, reducedMotion: 'reduce', colorScheme: scheme })
      watch(ctx)
      await ctx.addInitScript(devices, options)
      const pg = await ctx.newPage()
      pg.setDefaultTimeout(15000)
      await pg.goto(server.site)
      await pg.waitForSelector('body[data-ready=true]')
      return { ctx, pg }
    }
    calls.length = 0
    const { ctx: nctx, pg: n } = await fresh()
    lastPage = n
    const N = (id) => n.locator('#' + id)
    const pick = async (field, text) => {
      await n.fill('#' + field, text)
      await n.locator('#' + field + '-results button').first().click()
    }

    // Check 1 and 20: the first-run card heads the plan, the field is still on screen, nothing is requested or asked.
    assert.equal(calls.length, 0, 'Check 1: an unpaired browser sends nothing')
    assert.equal(await N('service-card').isVisible(), true)
    assert.equal(await n.evaluate(() => document.getElementById('service-card').parentElement.id), 'card-top', 'The card heads the plan on first run')
    assert.equal(await N('service-card-title').textContent(), 'Pair this browser')
    assert.match(await N('service-card-body').textContent(), new RegExp('^Routes and other online features come from ' + esc(host) + ', the service that serves this page, once this browser is paired with it\\. Search, the map and saved routes work without it\\.$'))
    assert.deepEqual(await n.locator('#service-card button:visible').allTextContents(), ['Pair this browser', 'Not now'])
    const field = await N('to').boundingBox()
    assert.ok(field.y + field.height <= 844, 'Check 20: the destination field is on screen with the card above it')
    assert.equal(await n.evaluate(() => document.getElementById('consent').open), false, 'No modal at launch')
    assert.match(await N('privacy-line').textContent(), new RegExp('^This browser is not paired with ' + esc(host) + ' yet\\. Until it is, nothing is sent to it except loading this page\\. No account, ads, analytics or tracking\\.$'))
    await shot(n, 'plan-not-paired')
    assert.equal(await N('open-service').getAttribute('aria-label'), 'Your service, not connected')

    // Check 21: Find routes with nothing filled sends nothing, asks nothing and explains, with the card under the status.
    await N('find').click()
    await N('status').getByText('Finding routes needs this browser to be paired with ' + host + '. Pair it below.').waitFor()
    assert.equal(calls.length, 0, 'Check 21: no request')
    assert.equal(await n.evaluate(() => document.getElementById('consent').open), false, 'no consent')
    assert.equal(await N('to-error').isVisible(), false, 'no field error first')
    assert.equal(await n.evaluate(() => document.getElementById('status').nextElementSibling.id + '/' + document.getElementById('service-card').parentElement.id), 'card-foot/card-foot', 'the card sits directly under the status')
    assert.equal(await n.evaluate(() => document.getElementById('status').getAttribute('role') + document.getElementById('status').getAttribute('aria-live')), 'statuspolite', 'the status is announced')
    assert.equal(await n.evaluate(() => document.activeElement?.id), 'find', 'focus stays on Find routes')
    assert.deepEqual(await n.locator('#service-card button:visible').allTextContents(), ['Pair this browser'], 'Not now is gone once the card has moved')
    await shot(n, 'plan-not-paired-find')
    // It stays in the footer after a reload.
    await n.reload()
    await n.waitForSelector('body[data-ready=true]')
    assert.equal(await n.evaluate(() => document.getElementById('service-card').parentElement.id), 'card-foot', 'Check 20: still in the footer after a reload')
    await shot(n, 'plan-not-paired-moved')

    // Check 22: match rows follow the service.
    await n.fill('#to', 'CF10 3RB')
    await N('to-results').locator('li.hint').first().waitFor()
    assert.equal(await N('to-results').textContent(), 'Postcodes are looked up on ' + host + ' once this browser is paired. Try a place, a street or coordinates.')
    assert.equal(await N('to-results').locator('button').count(), 0, 'a hint, not a button')
    await n.fill('#to', 'qzxqzxqzx')
    await n.waitForFunction(() => /Not in the built-in lists/.test(document.getElementById('to-results').textContent))
    assert.equal(await N('to-results').textContent(), 'Not in the built-in lists. Try a town or coordinates.')
    assert.equal(await N('to-results').locator('.more').count(), 0, 'no Search the full lists row')
    await n.fill('#to', '')
    assert.equal(calls.length, 0)

    // Check 9: Your service, not paired. One filled button, the toggle, no address field.
    await N('card-connect').click()
    await N('service').waitFor({ state: 'visible' })
    assert.equal(await n.evaluate(() => document.activeElement?.id), 'paste', 'Paste is focused when opened from the card')
    assert.equal(await N('service-intro').textContent(), 'This browser is not paired with ' + host + ' yet. Paste the pairing link or the key to find routes here.')
    assert.equal(await n.locator('#service .primary:visible').count(), 1, 'Paste pairing link is the only filled button')
    assert.equal(await N('paste').textContent(), 'Paste pairing link')
    assert.equal(await N('key-toggle').getAttribute('aria-expanded'), 'false')
    assert.equal(await N('svc-nolink').textContent(), "No pairing link? Whoever runs " + host + " can make one with the setup's pair step.")
    await shot(n, 'service-not-paired')

    // Check 12: the typed key, invalid, sends nothing.
    await N('key-toggle').click()
    await N('key').fill(fixtureKey.slice(0, 42))
    await N('key-connect').click()
    assert.equal(await N('key-error').textContent(), 'This key is not complete. Paste it again, or open the pairing link.')
    assert.equal(calls.length, 0, 'Check 12: no request on an invalid key')
    await shot(n, 'service-form-error')
    await N('key').fill('')
    await N('key-toggle').click()

    // Clipboard cases, none sends anything.
    await N('paste').click()
    await n.locator('#service-status', { hasText: 'The clipboard has no pairing link. Copy it from your service' }).waitFor()
    await n.evaluate(() => (window.__clip = 'https://nav.example.org/#pair=fixture-key-do-not-use-00000000000000000000'))
    await N('paste').click()
    await n.locator('#service-status', { hasText: 'This link is for another service' }).waitFor()
    await n.evaluate(() => (window.__clip = 'https://nav.example.org/#service=%2Frendezvous%2F'))
    await N('paste').click()
    await n.locator('#service-status', { hasText: 'This pairing link is not complete. Ask whoever runs the service for a new one.' }).waitFor()
    await n.evaluate(() => (window.__clipDenied = true))
    await N('paste').click()
    await n.locator('#service-status', { hasText: 'Paste the pairing link or key into the field.' }).waitFor()
    assert.equal(await n.evaluate(() => document.activeElement?.id), 'key', 'a denied clipboard opens the form and focuses the key')
    await n.evaluate(() => (window.__clipDenied = false))
    assert.equal(calls.length, 0)

    // Checks 10 and 11: a link opens the Connect consent; Not now sends nothing and stores nothing.
    await n.evaluate((l) => (window.__clip = l), link())
    await N('paste').click()
    await N('consent').waitFor({ state: 'visible' })
    assert.equal(await N('consent-title').textContent(), 'Connect to ' + host)
    const facts = await N('consent-facts').innerText()
    assert.match(facts, new RegExp('Sent to\\n' + esc(host)))
    assert.match(facts, /Whoever runs this service sees\nYour IP address now\. Later, the points of each route you ask for, and when\./)
    assert.doesNotMatch(facts, /Replaces/)
    await shot(n, 'consent-connect')
    await n.locator('#consent button[value=no]').click()
    await N('service-status').getByText('Not connected. Nothing was sent.').waitFor()
    assert.equal(calls.length, 0, 'Check 11: refusing sends nothing')
    assert.equal(await n.evaluate(() => localStorage.getItem('navigation-service-v1')), null, 'nothing stored')

    // Connect: exactly one request, with the key; the facts and the five features.
    await N('paste').click()
    await consentOn(n)
    await N('service-status').getByText('Connected to ' + host + '.').waitFor()
    assert.deepEqual(calls.map((c) => c.method + ' ' + c.url + ' ' + c.authorized), ['GET info.json true'], 'Check 10: one info request, with the key')
    assert.equal(await n.evaluate(() => document.activeElement?.id), 'service-title', 'focus moves to the heading')
    const sheet = await N('svc-facts').innerText()
    assert.match(sheet, new RegExp('Address\\n' + esc(server.site + 'rendezvous/') + '\\nName\\nHome\\nKey\\nEnding 0000\\nChecked\\n'))
    const rows = await n.locator('#svc-features li').allTextContents()
    assert.deepEqual(rows.map((r) => r.replace(/\s+/g, ' ').trim().split(' offered')[0]).length, 5)
    assert.match(rows[0], /Routes, with lanes and walks, offeredMap data from 12 Dec 2026/)
    assert.match(rows[1], /Postcodes, offeredGeoNames, 16 Dec 2026/)
    assert.match(rows[3], /Welsh traffic reports, offeredLast updated /)
    assert.match(rows[4], /Scottish road works, offeredLast updated /)
    assert.match(await N('svc-sees').textContent(), new RegExp('^Whoever runs ' + esc(host) + ' sees the start and end of each route you find, your IP address and when you asked\\. Every device paired with this service uses the same key\\.$'))
    assert.match(await N('svc-credit-list').textContent(), /Service software 1\.0\.0/)
    // Check 13: the key is on no part of the page.
    assert.ok(!(await n.evaluate(() => document.body.innerText + [...document.querySelectorAll('*')].flatMap((e) => [...e.attributes].map((a) => a.value)).join(' '))).includes(fixtureKey), 'Check 13: no key on the page')
    assert.equal(await n.evaluate(() => document.getElementById('key').value), '', 'the key field is cleared')
    await shot(n, 'service-connected')

    // The Plan now names the service.
    await N('service-back').click()
    assert.equal(await N('service-card').isVisible(), false)
    assert.equal(await n.evaluate(() => document.activeElement?.id), 'open-service', 'focus returns to the control that opened it')
    assert.equal(await N('open-service').getAttribute('aria-label'), 'Your service, ' + host)
    assert.equal(await N('privacy-line').textContent(), 'Routes and other online features come from your service, ' + host + ', only after you agree. Whoever runs it sees each request and your IP address. No account, ads, analytics or tracking.')
    await shot(n, 'plan-connected')

    // Check 26: Privacy and data, connected.
    await n.locator('.about summary').click()
    const privacy = await N('plan').locator('.about').innerText()
    assert.match(privacy, new RegExp('Every request carries your service key and shows ' + esc(host) + ' your IP address\\. Whoever runs it can see each request\\.'))
    assert.match(privacy, /Your service key is sent only to your service, with every request\. It is not a device ID: every device paired with the service uses the same key\./)
    assert.match(privacy, /This app sends nothing to its makers\. They run no service for it\./)
    assert.match(privacy, /This browser keeps your service key until you unpair it\./)
    assert.match(privacy, /Road routes are calculated by your service, with Valhalla, from/)
    assert.match(privacy, /Your service lists its own data and dates under Your service\./)
    await n.locator('.about summary').click()

    // Check 7: a route answer is remembered for this service, and asked again once it is paired anew.
    await pick('to', '51.4643, -3.1631')
    await pick('from', '51.4821, -3.1811')
    await N('find').click()
    await N('consent').waitFor({ state: 'visible' })
    assert.match(await N('consent-facts').innerText(), new RegExp('Sent to\\n' + esc(host) + '\\n'))
    assert.match(await N('consent-facts').innerText(), /Whoever runs this service sees/)
    assert.doesNotMatch(await N('consent-facts').innerText(), /The server sees/)
    await n.locator('#consent button[value=yes]').click()
    await N('routes').waitFor({ state: 'visible' })
    await N('save').click()
    await n.locator('#consent button[value=yes]').click()
    await N('back').click()
    await N('find').click()
    await N('routes').waitFor({ state: 'visible' })
    assert.equal(await n.evaluate(() => document.getElementById('consent').open), false, 'a remembered answer is not asked again')
    await N('back').click()

    // Check 15: Test connection, one request, and a failed one changes nothing.
    await N('open-service').click()
    calls.length = 0
    await N('svc-test').click()
    await N('service-status').getByText(/^Connected\. Checked at \d\d:\d\d\.$/).waitFor()
    assert.deepEqual(calls.map((c) => c.method + ' ' + c.url), ['GET info.json'], 'Check 15: one request per tap')
    const stored = await n.evaluate(() => JSON.parse(localStorage.getItem('navigation-service-v1')).key)
    mock.key = rotatedKey
    calls.length = 0
    await N('svc-test').click()
    await N('service-status').getByText(host + ' did not accept this key. If the key was changed, open the new pairing link.').waitFor()
    assert.equal(await n.evaluate(() => JSON.parse(localStorage.getItem('navigation-service-v1')).key), stored, 'a failed test changes nothing stored')
    assert.match(await N('svc-facts').innerText(), /Ending 0000/)
    mock.key = fixtureKey
    await shot(n, 'service-test-failed')

    // Check 17: Unpair, with a saved route. The saved route stays, at the top, with the no-service line.
    await N('svc-forget').click()
    await N('consent').waitFor({ state: 'visible' })
    assert.equal(await N('consent-title').textContent(), 'Unpair this browser')
    assert.equal(await N('consent-text').textContent(), 'The key for ' + host + ' is removed from this browser. Your saved route stays. To find routes here again, pair this browser.')
    await shot(n, 'consent-unpair')
    await n.locator('#consent button[value=yes]').click()
    await N('service-status').getByText('Service forgotten. Your saved route stays on this device.').waitFor()
    assert.equal(await n.evaluate(() => localStorage.getItem('navigation-service-v1')), null, 'Check 17: the key is gone from storage')
    assert.equal(await n.evaluate(() => document.activeElement?.id), 'connect-title', 'focus goes to the Connect label')
    await N('service-back').click()
    assert.equal(await N('saved').isVisible(), true)
    assert.equal(await n.evaluate(() => document.getElementById('saved').parentElement.className), 'plan-a', 'Check 23: the saved card is at the top')
    assert.equal(await N('saved-offline').textContent(), 'No service is connected. Your saved route works; a new route needs a service.')
    assert.equal(await n.evaluate(() => document.getElementById('service-card').parentElement.id), 'card-foot', 'the service card sits below it')
    calls.length = 0
    await N('open-saved').click()
    await N('routes').waitFor({ state: 'visible' })
    assert.equal(calls.length, 0, 'Check 23: opening a saved route sends nothing')
    // Check 24: no Traffic section and no walk buttons with no service.
    assert.equal(await N('traffic-section').isVisible(), false, 'Check 24: no Traffic section')
    assert.equal(await N('check-walk').isVisible(), false)
    assert.equal(await N('start').isVisible(), true)
    await N('back').click()

    // Check 7 again: paired anew, the route consent is asked again.
    mock.features = { wales: true }
    await N('open-service').click()
    await n.evaluate((l) => (window.__clip = l), link())
    await N('paste').click()
    await consentOn(n)
    await N('service-status').getByText('Connected to ' + host + '.').waitFor()
    // Check 14: partial features, in words.
    const partialRows = (await n.locator('#svc-features li').allTextContents()).map((r) => r.replace(/\s+/g, ' ').trim())
    assert.equal(partialRows.filter((r) => /not offered by this service/.test(r)).length, 3, 'Check 14: three features not offered')
    assert.equal(partialRows.filter((r) => /Not offered by this service$/.test(r)).length, 3)
    await shot(n, 'service-connected-partial')
    await N('service-back').click()
    // Check 22: with the partial fixture the postcode hint says the service lacks it, and no lists row.
    await n.fill('#to', 'CF10 3RB')
    await N('to-results').locator('li.hint').first().waitFor()
    assert.equal(await N('to-results').textContent(), 'Your service does not look up postcodes. Try a place, a street or coordinates.')
    await n.fill('#to', 'qzxqzxqzx')
    await n.waitForFunction(() => /Not in the built-in lists/.test(document.getElementById('to-results').textContent))
    assert.equal(await N('to-results').locator('.more').count(), 0)
    await n.fill('#to', '')
    await pick('to', '51.4643, -3.1631')
    await pick('from', '51.4821, -3.1811')
    await N('find').click()
    await N('consent').waitFor({ state: 'visible' })
    assert.match(await N('consent-title').textContent(), /Find routes|Routes|route/i)
    await n.locator('#consent button[value=yes]').click()
    await N('routes').waitFor({ state: 'visible' })
    // Check 24: the Welsh-only traffic hint and consent.
    assert.equal(await N('traffic-note').textContent(), 'Optional. Official reports for Wales.')
    calls.length = 0
    await N('check-traffic').click()
    await N('consent').waitFor({ state: 'visible' })
    assert.equal(await N('consent-text').textContent(), 'One shared file, the same for everyone.')
    assert.match(await N('consent-facts').innerText(), /On this device\nMatching reports to your routes\. Welsh reports expire after 20 minutes\.$/)
    await shot(n, 'consent-traffic-wales')
    await n.locator('#consent button[value=yes]').click()
    await n.locator('#traffic-note', { hasText: /Traffic Wales/ }).waitFor()
    assert.deepEqual(calls.map((c) => c.url), ['traffic/wales-v1.json'], 'only the offered file is fetched')
    await shot(n, 'routes-traffic-wales')
    mock.features = everything
    await nctx.close()
    // Check 9, 19 and 27 evidence: the screens at the four sizes, with the key field focused in the form.
    for (const [width, height] of [[390, 844], [844, 390], [820, 1180], [1280, 800]]) {
      const tag = width + 'x' + height
      const { ctx, pg } = await fresh({ unpaired: true }, { width, height })
      lastPage = pg
      await shot(pg, 'plan-not-paired-' + tag)
      await pg.click('#card-connect')
      await pg.locator('#service').waitFor({ state: 'visible' })
      await shot(pg, 'service-not-paired-' + tag)
      await pg.click('#key-toggle')
      await pg.focus('#key')
      await pg.fill('#key', fixtureKey.slice(0, 42))
      await pg.click('#key-connect')
      assert.ok(await pg.locator('#key-connect').isVisible() && (await pg.locator('#key-connect').boundingBox()).y + 40 <= height + 400, 'the form is reachable')
      await shot(pg, 'service-form-error-' + tag)
      await pg.fill('#key', '')
      await pg.evaluate((l) => (window.__clip = l), link())
      await pg.click('#paste')
      await consentOn(pg)
      await pg.locator('#service-status', { hasText: 'Connected to' }).waitFor()
      await shot(pg, 'service-connected-' + tag)
      await pg.click('#service-back')
      await shot(pg, 'plan-connected-' + tag)
      await ctx.close()
    }
    mock.features = everything
    // Check 30: a page opened with #pair= takes the fragment out first, then shows the pair view on touch or the consent directly.
    {
      const androidAgent = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0 Mobile Safari/537.36'
      const opened = async ({ touch, agent, hash }) => {
        const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: touch, isMobile: touch, userAgent: agent, reducedMotion: 'reduce', colorScheme: scheme })
        watch(ctx)
        await ctx.addInitScript(devices, { unpaired: true })
        // Records where the address stood at every fetch: the key must never be in it.
        await ctx.addInitScript(() => {
          window.__seen = []
          const first = window.fetch.bind(window)
          window.fetch = (...args) => (window.__seen.push(location.href), first(...args))
        })
        const pg = await ctx.newPage()
        pg.setDefaultTimeout(15000)
        await pg.goto(server.site + hash)
        await pg.waitForSelector('body[data-ready=true]')
        return { ctx, pg }
      }
      const good = '#pair=' + fixtureKey + '&service=%2Frendezvous%2F'
      calls.length = 0
      let { ctx: tctx, pg: t } = await opened({ touch: true, agent: androidAgent, hash: good })
      lastPage = t
      const seen = await t.evaluate(() => window.__seen)
      assert.ok(seen.length > 0 && seen.every((h) => !h.includes('#pair') && !h.includes(fixtureKey)), 'Check 30: no request saw the key in the address')
      assert.ok(!t.url().includes('pair') && !t.url().includes(fixtureKey), 'The fragment is gone from the address bar')
      assert.equal(await t.evaluate(() => history.state), null)
      assert.equal(calls.length, 0, 'The pair view asks nothing of the service')
      assert.equal(await t.locator('#pair').isVisible(), true, 'Touch: the pair view shows')
      assert.equal(await t.locator('#pair-title').textContent(), 'Connect to ' + new URL(server.site).host)
      assert.equal(await t.evaluate(() => document.activeElement.id), 'pair-title', 'The heading is focused')
      const href = await t.locator('#open-app').getAttribute('href')
      assert.match(href, /^intent:\/\/pair#Intent;scheme=evenway;package=dev\.forgesworn\.navigation\.placeholder;S\.service=/)
      assert.ok(href.endsWith(';S.key=' + fixtureKey + ';end'), 'The key travels as an extra')
      assert.equal(decodeURIComponent(href.match(/S\.service=([^;]*);/)[1]), server.site + 'rendezvous/')
      await shot(t, 'pair-view')
      await t.evaluate(() => document.getElementById('open-app').addEventListener('click', (e) => e.preventDefault()))
      await t.click('#open-app')
      assert.equal(await t.locator('#pair-status').textContent(), 'Opening the app. If nothing happens, install the app, or use this browser.')
      await t.click('#pair-browser')
      await consentOn(t)
      await t.locator('#service-status', { hasText: 'Connected to' }).waitFor()
      assert.equal(calls.filter((c) => c.url === 'info.json').length, 1, 'Use in this browser sends one request, after the consent')
      await tctx.close()
      // Other platforms get the evenway: link; Not now drops the key and the link.
      ;({ ctx: tctx, pg: t } = await opened({ touch: true, agent: undefined, hash: good }))
      assert.match(await t.locator('#open-app').getAttribute('href'), /^evenway:\/\/pair#service=.*&key=/)
      await t.click('#pair-later')
      assert.equal(await t.locator('#pair').isHidden(), true)
      assert.equal(await t.locator('#open-app').getAttribute('href'), '#', 'Not now drops the key from the page')
      await tctx.close()
      // A pointer-only device goes straight to the consent.
      calls.length = 0
      ;({ ctx: tctx, pg: t } = await opened({ touch: false, agent: undefined, hash: good }))
      await t.locator('#consent').waitFor({ state: 'visible' })
      assert.equal(calls.length, 0, 'Nothing is sent before the consent')
      await consentOn(t)
      await t.locator('#service-status', { hasText: 'Connected to' }).waitFor()
      await tctx.close()
      // A link that is not complete says so on the plan, and sends nothing.
      calls.length = 0
      ;({ ctx: tctx, pg: t } = await opened({ touch: true, agent: undefined, hash: '#pair=short&service=%2Frendezvous%2F' }))
      assert.equal(await t.locator('#status').textContent(), 'This pairing link is not complete. Ask whoever runs the service for a new one.')
      assert.equal(calls.length, 0)
      await tctx.close()
      // A link for another service is refused before anything is asked.
      ;({ ctx: tctx, pg: t } = await opened({ touch: true, agent: undefined, hash: '#pair=' + fixtureKey + '&service=%2Felsewhere%2F' }))
      assert.equal(await t.locator('#status').textContent(), 'This link is for another service. To use it, open its address.')
      assert.equal(calls.length, 0)
      await tctx.close()
    }
    // Stage 5: a key the service refuses asks to pair again, and pairing again clears it.
    {
      const { ctx: rctx, pg: r } = await fresh({})
      lastPage = r
      mock.key = rotatedKey
      await r.click('#open-service')
      await r.click('#svc-test')
      await r.locator('#service-status', { hasText: 'did not accept this key' }).waitFor()
      await r.click('#service-back')
      await r.locator('#service-card-title', { hasText: 'Pair again with your service' }).waitFor()
      assert.equal(await r.evaluate(() => document.getElementById('service-card').parentElement.id), 'card-foot', 'The card sits in the footer')
      assert.match(await r.locator('#card-lead').textContent(), /did not accept this device's key\. If the key was changed, open the new pairing link\./)
      await shot(r, 'plan-key-refused')
      await r.evaluate((l) => (window.__clip = l), link(rotatedKey))
      await r.click('#card-connect')
      await r.click('#paste')
      await consentOn(r)
      await r.locator('#service-status', { hasText: 'Connected to' }).waitFor()
      await r.click('#service-back')
      assert.equal(await r.locator('#service-card').isHidden(), true, 'Pairing again clears the card')
      mock.key = fixtureKey
      await rctx.close()
    }
    console.log('Your service, the not-paired plan, feature gating, consent wording and Privacy and data passed')
  }

  // ---------- The street map ----------
  {
    // Another host on this machine: a redirect or a stray style source must never reach it.
    const other = { hits: 0 }
    const stray = listen((socket) => (other.hits++, socket.destroy()))
    await new Promise((done) => stray.listen(0, 'localhost', done))
    const strayPort = stray.address().port
    const checked = readInfo(Buffer.from(JSON.stringify(serviceInfo({ features: everything }))), 'x')
    const record = JSON.stringify({ key: fixtureKey, checked: Date.now(), info: checked })
    const open = async () => {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'Europe/London', reducedMotion: 'reduce', colorScheme: scheme })
      await ctx.addInitScript(devices)
      await ctx.addInitScript((r) => {
        try {
          localStorage.setItem('navigation-service-v1', r)
        } catch {}
      }, record)
      watch(ctx)
      const pg = await ctx.newPage()
      lastPage = pg
      pg.setDefaultTimeout(20000)
      return { ctx, pg }
    }
    const toRoutes = async (pg) => {
      await pg.goto(server.site)
      await pg.waitForSelector('body[data-ready=true]')
      await pg.fill('#to', '51.4643, -3.1631')
      await pg.locator('#to-results button').first().click()
      await pg.fill('#from', '51.4821, -3.1811')
      await pg.locator('#from-results button').first().click()
      await pg.click('#find')
      await pg.locator('#consent button[value=yes]').click()
      await pg.locator('#routes').waitFor({ state: 'visible' })
    }
    const pgid = (pg, id) => pg.locator('#' + id)
    const tilesCalls = () => calls.filter((c) => c.url.startsWith('tiles/') || c.url === 'api/tiles')
    {
      const { ctx, pg } = await open()
      const first = calls.length
      await pg.goto(server.site)
      await pg.waitForSelector('body[data-ready=true]')
      await pg.waitForTimeout(5000)
      assert.equal(calls.length, first, 'Launch sends nothing, with a service that offers the street map')
      assert.equal(await pg.locator('#street-pill').isVisible(), false, 'Plan has no street map pill')
      await toRoutes(pg)
      assert.equal(tilesCalls().length, 0, 'No tile is asked for before the person agrees')
      const pill = pg.locator('#street-pill')
      assert.equal(await pill.isVisible(), true)
      // Not now: nothing is sent, nothing is remembered.
      await pill.click()
      await pgid(pg, 'consent').waitFor({ state: 'visible' })
      const facts = await pg.locator('#consent-facts').innerText()
      assert.match(await pg.locator('#consent-title').textContent(), /^Show the street map$/)
      assert.ok(facts.includes(new URL(server.site).host), 'The consent names the service it sends to')
      for (const label of ['Sent to', 'What is sent', 'Whoever runs this service sees', 'While you follow a route', 'On this device', 'Remembered']) assert.ok(facts.includes(label), 'The consent has the fact ' + label)
      await pg.locator('#consent button[value=no]').click()
      await pgid(pg, 'consent').waitFor({ state: 'hidden' })
      assert.equal(tilesCalls().length, 0, 'Not now sends nothing')
      await pg.locator('#routes-status', { hasText: 'Street map off. Nothing was sent.' }).waitFor()
      await pg.reload()
      await toRoutes(pg)
      assert.equal(await pill.isVisible(), true, 'After a refusal the pill is still offered')
      assert.equal(await pgid(pg, 'consent').isVisible(), false, 'The consent does not open by itself')
      assert.equal(tilesCalls().length, 0)
      // Show street map: squares are asked for and roads are drawn.
      await pill.click()
      await pg.locator('#consent button[value=yes]').click()
      await pg.waitForFunction(() => (window.__street?.roads?.() ?? 0) >= 10, null, { timeout: 40000 })
      const names = await pg.evaluate(() => [...new Set(window.__street.map().queryRenderedFeatures({ layers: ['service', 'minor', 'c', 'b', 'a', 'trunk', 'mway'] }).map((f) => f.properties.name).filter(Boolean))])
      assert.ok(names.some((n) => roadNames.includes(n)), 'A named road from the fixture is drawn: ' + names.join(', '))
      assert.ok(tilesCalls().some((c) => c.url.startsWith('tiles/islands/')), 'Squares were fetched from the service')
      assert.deepEqual(await pg.evaluate(() => window.__street.errors), [], 'The map reports no error while loading the style and squares')
      assert.deepEqual(await pg.evaluate(() => window.__street.counts), { refused: 0, failed: 0 })
      for (const c of tilesCalls()) {
        assert.equal(c.authorized, true, 'Every tile request carries the key: ' + c.url)
        assert.equal(c.auth, 'Bearer ' + fixtureKey)
        assert.ok(!c.url.includes(fixtureKey), 'The key is never in a URL')
      }
      assert.equal(await pg.locator('#street').getAttribute('aria-hidden'), 'true', 'The map is hidden from screen readers')
      assert.equal(await pg.evaluate(() => window.__street.map().getCanvas().getAttribute('tabindex')), '-1')
      const seen = []
      for (let k = 0; k < 40; k++) {
        await pg.keyboard.press('Tab')
        seen.push(await pg.evaluate(() => (document.activeElement?.tagName ?? '') + ':' + (document.activeElement?.closest?.('#street') ? 'map' : '')))
      }
      assert.ok(!seen.some((s) => s.endsWith(':map')), 'Keyboard focus never lands in the map')
      await pg.waitForFunction(() => window.__street.seen())
      await pg.waitForTimeout(400)
      await shot(pg, 'routes-street-map')
      // Comparing is silent: no request and no camera move.
      await pg.waitForTimeout(2000)
      const calm = tilesCalls().length
      const camera = await pg.evaluate(() => window.__street.camera())
      const cards = pg.locator('#route-list .route')
      await cards.nth(1).click()
      await cards.nth(0).click()
      await pg.waitForTimeout(1500)
      assert.equal(tilesCalls().length, calm, 'Choosing another option asks for nothing')
      const after = await pg.evaluate(() => window.__street.camera())
      assert.deepEqual([after.lat, after.lon, after.zoom], [camera.lat, camera.lon, camera.zoom], 'Choosing another option does not move the camera')
      // Start: one corridor, named in the consent, from the route alone.
      const batches = () => calls.filter((c) => c.url === 'api/tiles')
      await pg.click('#start')
      await pgid(pg, 'consent').waitFor({ state: 'visible' })
      assert.ok((await pg.locator('#consent-facts').innerText()).includes('The map along the route is fetched in one go'), 'The follow consent names the corridor')
      await pg.locator('#consent button[value=yes]').click()
      await pgid(pg, 'guide').waitFor({ state: 'visible' })
      await pg.waitForFunction(() => window.__street?.template?.()?.startsWith('corridor://'), null, { timeout: 40000 })
      const sent = batches().map((c) => JSON.parse(c.body))
      assert.ok(sent.length > 0 && sent.every((b) => [10, 12, 14, 15].includes(b.zoom) && b.tiles.length <= 128), 'Batches are at the four levels, at most 128 squares each')
      assert.deepEqual(sent.flatMap((b) => b.tiles.map(([x, y]) => [b.zoom, x, y])), nodeCore.mapCorridor(paths[0]), 'The batches are the core corridor, in order')
      assert.ok(batches().every((c) => c.auth === 'Bearer ' + fixtureKey && c.agent), 'Batches carry the key')
      // Following asks for nothing at all.
      const quiet = calls.length
      const trace = along(paths[0], 0, 900, 25)
      for (let i = 0; i < trace.length; i += 8) {
        await pg.evaluate(([pts]) => window.__emit(pts, 5, 0), [trace.slice(i, i + 8)])
        await pg.waitForTimeout(150)
      }
      await pg.waitForFunction(() => window.__street.roads() > 0, null, { timeout: 20000 })
      assert.equal(calls.length, quiet, 'Following a route sends nothing')
      assert.equal(await pg.evaluate(() => window.__street.camera().duration), 0, 'With reduced motion no camera move is animated')
      await pg.waitForFunction(() => window.__street.seen())
      await pg.waitForTimeout(400)
      await shot(pg, 'guide-street-map')
      // The orientation control switches to north up and is remembered.
      const heading = await pg.locator('#street-orient').getAttribute('aria-label')
      await pg.click('#street-orient')
      assert.notEqual(await pg.locator('#street-orient').getAttribute('aria-label'), heading)
      await pg.waitForTimeout(500)
      assert.equal(Math.round((await pg.evaluate(() => window.__street.camera().bearing)) + 360) % 360, 0, 'North up points the map north')
      await pg.click('#street-orient')
      // A drag pauses following; C brings it back.
      const box = await pg.locator('#street').boundingBox()
      await pg.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await pg.mouse.down()
      await pg.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 + 40, { steps: 5 })
      await pg.mouse.up()
      await pg.locator('#street-recentre').waitFor({ state: 'visible' })
      await pg.keyboard.press('c')
      await pg.locator('#street-recentre').waitFor({ state: 'hidden' })
      assert.equal(calls.length, quiet, 'Moving the map asks for nothing')
      // Accepting a new route fetches exactly one more corridor, then nothing.
      const beforeBatches = batches().length
      const [awayLat, awayLon] = along(paths[0], 300, 300)[0]
      for (let k = 0; k < 6; k++) await pg.evaluate(([pts, off]) => window.__emit(pts, 8, off), [[[awayLat, awayLon + (250 + k * 10) / 69000]], k * 1000])
      await pg.locator('#turn-distance', { hasText: 'Off route' }).waitFor()
      await pg.click('#reroute')
      assert.ok((await pg.locator('#consent-facts').innerText()).includes('The map along the new route, once.'), 'The new route consent names its map')
      await pg.locator('#consent button[value=yes]').click()
      await pg.locator('#guide-status', { hasText: 'New route ready' }).waitFor()
      await pg.waitForFunction((n) => window.__street.template?.()?.startsWith('corridor://') && true, beforeBatches)
      await pg.waitForTimeout(1500)
      const added = batches().slice(beforeBatches).map((c) => JSON.parse(c.body))
      assert.ok(added.length > 0 && added.every((b) => b.tiles.length <= 128), 'A new route fetches its own corridor')
      const settled = calls.length
      await pg.waitForTimeout(1500)
      assert.equal(calls.length, settled, 'Then nothing')
      await pg.click('#stop')
      await ctx.close()
    }
    // Two different traces on the same route fetch the same squares.
    {
      const run = async (offset) => {
        const { ctx, pg } = await open()
        await toRoutes(pg)
        await pg.click('#street-pill')
        await pg.locator('#consent button[value=yes]').click()
        const from = calls.length
        await pg.click('#start')
        await pg.locator('#consent button[value=yes]').click()
        await pg.waitForFunction(() => window.__street?.template?.()?.startsWith('corridor://') || document.getElementById('street-caption')?.textContent.startsWith('Street map not loaded'), null, { timeout: 40000 })
        await pg.evaluate(([pts]) => window.__emit(pts, 5), [along(paths[0], offset, offset + 200, 20)])
        await pg.waitForTimeout(500)
        const log = calls.slice(from).filter((c) => c.url === 'api/tiles').map((c) => c.body)
        await ctx.close()
        return log
      }
      const one = await run(0)
      const two = await run(150)
      assert.ok(one.length > 0)
      assert.deepEqual(one, two, 'The corridor never depends on a position')
    }
    // A corridor that fails: one failed batch, no retry, the route line stays and guidance goes on.
    {
      const { ctx, pg } = await open()
      mock.tiles.fail = 500
      await toRoutes(pg)
      await pg.click('#street-pill')
      await pg.locator('#consent button[value=yes]').click()
      const from = calls.length
      await pg.click('#start')
      await pg.locator('#consent button[value=yes]').click()
      await pg.locator('#street-caption', { hasText: 'Street map not loaded. Guidance continues on the route line.' }).waitFor()
      await pg.waitForTimeout(1500)
      assert.equal(calls.slice(from).filter((c) => c.url === 'api/tiles').length, 1, 'Exactly one failed batch and no retry')
      await pg.evaluate(([pts]) => window.__emit(pts, 5), [along(paths[0], 0, 300, 25)])
      await pgid(pg, 'guide').waitFor({ state: 'visible' })
      assert.ok(await pgid(pg, 'turn-text').textContent(), 'Guidance carries on')
      await shot(pg, 'guide-map-failed')
      mock.tiles.fail = null
      await ctx.close()
    }
    // Hardening: a redirect is not followed and a refused key stops further tile requests.
    {
      const { ctx, pg } = await open()
      mock.tiles.redirect = 'http://localhost:' + strayPort + '/t'
      await toRoutes(pg)
      await pg.click('#street-pill')
      await pg.locator('#consent button[value=yes]').click()
      await pg.locator('#street-caption', { hasText: 'Some of the street map did not load.' }).waitFor({ timeout: 40000 })
      assert.equal(other.hits, 0, 'A redirect to another host is never followed')
      // The browser's tools list the refused target; the listener above shows no connection reached it.
      for (let i = unexpected.length - 1; i >= 0; i--) if (unexpected[i].startsWith('http://localhost:' + strayPort + '/t')) unexpected.splice(i, 1)
      mock.tiles.redirect = null
      await ctx.close()
      const next = await open()
      mock.tiles.keyRefused = true
      await toRoutes(next.pg)
      await next.pg.waitForTimeout(3000)
      const refused = tilesCalls().filter((c) => c.url.startsWith('tiles/')).length
      await next.pg.waitForTimeout(2000)
      assert.equal(tilesCalls().filter((c) => c.url.startsWith('tiles/')).length, refused, 'After a refused key no further tile is asked for')
      mock.tiles.keyRefused = false
      await next.ctx.close()
    }
    // A stray style source never reaches another host.
    {
      const { ctx, pg } = await open()
      await toRoutes(pg)
      await pg.click('#street-pill')
      await pg.locator('#consent button[value=yes]').click()
      await pg.waitForFunction(() => (window.__street?.roads?.() ?? 0) > 0, null, { timeout: 40000 })
      const refusedBefore = await pg.evaluate(() => window.__street.counts.refused)
      await pg.evaluate((port) => {
        const map = window.__street.map()
        map.addSource('stray', { type: 'vector', tiles: ['http://localhost:' + port + '/x/{z}/{x}/{y}.mvt'] })
        map.addLayer({ id: 'stray', type: 'fill', source: 'stray', 'source-layer': 'roads' })
      }, strayPort)
      await pg.waitForTimeout(2500)
      assert.equal(other.hits, 0, 'A source on another host is never contacted')
      assert.ok((await pg.evaluate(() => window.__street.counts.refused)) > refusedBefore, 'The request layer refused it')
      await ctx.close()
    }
    // With WebGL unavailable the drawn map stays and no pill is offered.
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'Europe/London', reducedMotion: 'reduce' })
      await ctx.addInitScript(devices)
      await ctx.addInitScript((r) => {
        try {
          localStorage.setItem('navigation-service-v1', r)
        } catch {}
      }, record)
      await ctx.addInitScript(() => {
        const real = HTMLCanvasElement.prototype.getContext
        HTMLCanvasElement.prototype.getContext = function (kind, ...rest) {
          return /webgl/.test(kind) ? null : real.call(this, kind, ...rest)
        }
      })
      watch(ctx)
      const pg = await ctx.newPage()
      lastPage = pg
      await toRoutes(pg)
      assert.equal(await pg.locator('#street-pill').isVisible(), false, 'No pill without WebGL')
      assert.ok((await pg.locator('#canvas path, #canvas polyline').count()) > 0, 'The drawn route stays')
      await ctx.close()
    }
    stray.close()
    console.log('Street map consent, tiles, corridor, follow, failure and hardening passed')
  }
  assert.deepEqual(unexpected, [], 'No context requested anything outside the app origin')
  assert.deepEqual(errors, [], 'No page in any context reported an error')
} catch (e) {
  failures++
  console.error(e)
  console.error('Page errors:', errors)
  if (lastPage && !lastPage.isClosed()) {
    const seen = await lastPage
      .evaluate(() => ['status', 'routes-status', 'guide-status', 'turn-distance', 'turn-text'].map((id) => id + ': ' + document.getElementById(id)?.textContent))
      .catch((e) => [String(e)])
    console.error(seen.join('\n'))
    // With the map open: what it shows, so a missing name can be told from a missed drag.
    const picker = await lastPage
      .evaluate(() => {
        const dialog = document.getElementById('picker')
        if (!dialog?.open) return null
        const map = dialog.querySelector('.picker-map')
        const names = [...dialog.querySelectorAll('text.town-name')].slice(0, 12).map((t) => t.textContent + '@' + t.dataset.at)
        return 'Picker ' + map.clientWidth + 'x' + map.clientHeight + ': ' + dialog.querySelector('.picker-readout')?.textContent + ' | ' + names.join(', ')
      })
      .catch((e) => String(e))
    if (picker) console.error(picker)
    // The street map, when there is one: what it was asked to draw and what it said.
    const drawn = await lastPage.evaluate(() => window.__street && { template: window.__street.template(), seen: window.__street.seen(), errors: window.__street.errors.slice(0, 5), counts: window.__street.counts, roads: window.__street.roads() }).catch((e) => String(e))
    if (drawn) console.error('Street map:', JSON.stringify(drawn))
    console.error('Service requests:', calls.map((c) => c.method + ' ' + c.url).join(', '))
    console.error('Controlled by a service worker:', await lastPage.evaluate(() => !!navigator.serviceWorker?.controller).catch(() => 'unknown'))
  }
} finally {
  await browser.close()
  await server.close()
}
process.exit(failures ? 1 : 0)
