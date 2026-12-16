// A short road ending, a disconnected path and a walk with a bend.
// All service responses are local fixtures.
import assert from 'node:assert/strict'
import { pair, startPreview } from './preview.mjs'
import { PbfWriter } from 'pbf'
import { encodeLine } from './route-fixture.mjs'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const server = await startPreview()
const site = server.site
const home = server.site + 'rendezvous/'
const endpoint = home + 'api/route'
const join = { lat: 51.5, lon: -0.12 },
  stop = { lat: 51.501, lon: -0.12 },
  target = { lat: 51.50203, lon: -0.12 }
// A vector tile with one line in the roads layer.
const tile = new PbfWriter()
tile.writeMessage(3, (_, layer) => {
  layer.writeVarintField(15, 2)
  layer.writeStringField(1, 'roads')
  layer.writeStringField(3, 'kind')
  layer.writeMessage(4, (_, value) => value.writeStringField(1, 'minor_road'))
  layer.writeMessage(2, (_, feature) => {
    feature.writePackedVarint(2, [0, 0])
    feature.writeVarintField(3, 2)
    feature.writePackedVarint(4, [9, 0, 4096, 10, 8192, 0])
  })
})
const street = Buffer.from(tile.finish())
let browser
try {
  browser = await chromium.launch()
  for (const [width, height] of [
    [1280, 840],
    [320, 640],
    [740, 360],
    [390, 820],
  ]) {
    const context = await browser.newContext({
      viewport: { width, height },
      hasTouch: width < 800,
      reducedMotion: 'reduce',
    })
    const page = await context.newPage()
    page.setDefaultTimeout(12000)
    const errors = [],
      contacts = [],
      tiles = []
    let broken = false,
      hold
    page.on('pageerror', (e) => errors.push(e.message))
    await page.addInitScript(() => {
      window.watches = 0
      Object.defineProperty(navigator, 'geolocation', {
        configurable: true,
        value: {
          watchPosition(fn) {
            window.finish = (latitude) => {
              for (let i = 0; i < 2; i++)
                fn({ timestamp: Date.now(), coords: { latitude, longitude: -0.12, accuracy: 5 } })
            }
            return ++window.watches
          },
          clearWatch() {
            window.watches--
          },
        },
      })
    })
    await page.route('**/*', async (r) => {
      const url = r.request().url()
      if (url === site + 'map/venues.json.gz')
        return r.fulfill({
          json: [['Glass Gallery', 'museum', 5150210, -12020, [[5150203, -12000, 'main']]]],
        })
      if ((url.startsWith(site) && !url.startsWith(site + 'rendezvous/')) || url.startsWith('blob:' + site)) return r.continue()
      if (url === home + 'map.json') {
        tiles.push(url)
        return r.fulfill({ json: { tiles: [home + 'tiles/islands/{z}/{x}/{y}.mvt'] } })
      }
      if (url.startsWith(home + 'tiles/islands/15/')) {
        tiles.push(url)
        return r.fulfill({ body: street })
      }
      assert.equal(url, endpoint)
      const request = r.request().postDataJSON()
      contacts.push(request)
      const [a, b] = request.locations
      const final = a.lat === stop.lat && a.lon === stop.lon
      const first =
        request.costing === 'pedestrian' && a.lat !== 51.48 && b.lat === join.lat && b.lon === join.lon
      const path = first
        ? [a, { lat: 51.50003, lon: -0.121 }, join]
        : final
          ? [
              broken ? { ...a, lat: a.lat - 0.0002 } : a,
              { lat: 51.5017, lon: -0.12067 },
              { lat: 51.502, lon: -0.12 },
            ]
          : request.costing === 'pedestrian'
            ? [a, b]
            : [a.lon === -0.122 ? join : { ...a, lat: a.lat + 0.001 }, stop]
      // A proposed detour ends 28 metres away from the confirmed start of the walk.
      if (a.lat === 51.48) path[1] = { ...b, lat: b.lat - 0.00025 }
      if (final && hold) await hold
      return r.fulfill({
        json: {
          trip: {
            summary: { time: first ? 99 : final ? 135 : 480, length: first ? 0.14 : final ? 0.148 : 0.3 },
            legs: [
              {
                shape: encodeLine(path),
                maneuvers: path.map((_, i) => ({
                  instruction:
                    i === path.length - 1
                      ? 'Arrive.'
                      : i
                        ? 'Turn right.'
                        : final
                          ? 'Follow the lane.'
                          : first
                            ? 'Walk to the road.'
                            : 'Head east.',
                  time: i === path.length - 1 ? 0 : first ? (i ? 49 : 50) : final ? (i ? 45 : 90) : 480,
                  begin_shape_index: i,
                })),
              },
            ],
          },
        },
      })
    })
    const el = (id) => page.locator('#' + id),
      click = (id) => el(id).click(),
      consent = (ok = true) => page.locator('#consent [value=' + (ok ? 'yes' : 'no') + ']').click()
    const check = async () => {
      await click('guide-check-walk')
      await consent()
    }
    const status = async (pattern) => el('guide-status').filter({ hasText: pattern }).waitFor()
    const close = async () => {
      await click('guide-close')
      await el('guide').waitFor({ state: 'hidden' })
    }
    const arrive = async (lat) => {
      await click('guide-start')
      await consent()
      await page.waitForFunction(() => window.watches === 1)
      assert.ok(await el('guide-legs').isHidden())
      assert.ok(await el('guide-detail').isHidden())
      await page.evaluate((y) => window.finish(y), lat)
      assert.equal(await page.evaluate(() => window.watches), 0)
    }
    await pair(page)
    await page.goto(site + '#route')
    await el('from').fill('51.5,-0.122')
    await page.locator('#from-list button').first().click()
    await el('to').fill('Glass Gallery')
    await page.locator('#to-list button').first().click()
    await click('by-drive')
    await click('get-routes')
    await consent()
    await el('start-trip').waitFor()
    await el('solo-time').fill('2034-03-10T15:00')
    await el('solo-time').press('Tab')
    assert.match(await el('leave-time').innerText(), /14:52.*extra time/)
    await click('start-trip')
    assert.ok(await el('guide-check-first').isVisible(), 'Driving gap should offer a first walk')
    assert.match(await el('guide-check-first').innerText(), /138 m/)
    await click('guide-check-first')
    assert.match(await el('disclosure').innerText(), /your service\).*start.*IP/)
    await consent(false)
    assert.ok(await el('guide-check-walk').isVisible(), 'Driving gap should offer a final walk')
    assert.match(await el('guide-check-walk').innerText(), /115 m/)
    await click('guide-check-walk')
    assert.match(await el('disclosure').innerText(), /127\.0\.0\.1.*destination.*IP/)
    await consent(false)
    assert.equal(contacts.length, 3)
    broken = true
    await check()
    await status(/Could not confirm/)
    assert.ok(await el('guide-legs').isHidden())
    await click('guide-next')
    assert.match(await el('guide-turn').innerText(), /115 metres/)
    broken = false
    await check()
    await status(/148 m.*3 min/)
    assert.equal(contacts.length, 5)
    assert.deepEqual(contacts.at(-1).locations, [stop, target])
    assert.equal(contacts.at(-1).costing, 'pedestrian')
    assert.ok(!('alternates' in contacts.at(-1)))
    assert.doesNotMatch(JSON.stringify(contacts.at(-1)), /Gallery|51\.5,|0\.122/)
    assert.equal(await el('guide-walk').getAttribute('aria-pressed'), 'true')
    assert.match(await el('guide-turn').innerText(), /Follow the lane/)
    assert.match(await el('guide-status').innerText(), /138 m at start/)
    assert.ok(await el('guide').evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
    assert.ok(await el('guide-map').evaluate((e) => e.offsetHeight >= 230))
    const clear = await page.evaluate(() => {
      const banner = document.querySelector('#guide-banner').getBoundingClientRect()
      const controls = document.querySelector('#guide-maptools').getBoundingClientRect()
      const pins = Array.from(
        document.querySelectorAll('#guide-map path.leaflet-interactive, #guide-map path[fill-opacity="1"]'),
      )
      return (
        pins.length >= 2 &&
        pins.every((el) => {
          const rect = el.getBoundingClientRect()
          return rect.top >= banner.bottom && rect.bottom <= controls.top
        })
      )
    })
    assert.ok(clear, 'The banner and buttons must leave the walking route endpoints visible')
    if (process.env.CAPTURE) await page.screenshot({ path: process.env.CAPTURE + '/walk' + width + '.png' })
    assert.ok(await el('guide-detail').isVisible(), 'A fixed arrival map should be available on request')
    await click('guide-detail')
    assert.match(await el('disclosure').innerText(), /your service\).*IP/)
    await consent(false)
    assert.equal(tiles.length, 0)
    await click('guide-detail')
    await consent()
    await status(/Arrival map loaded/)
    assert.equal(tiles.length, 10)
    assert.equal(new Set(tiles).size, 10)
    await page.locator('#guide-overview[data-detail="15"]').waitFor()
    await click('guide-road')
    await click('guide-fit')
    await click('guide-walk')
    assert.equal(tiles.length, 10)
    await close()
    assert.match(await el('leave-time').innerText(), /14:49/)
    assert.match(await el('leave-time').innerText(), /extra time/)
    assert.match(await el('solo-status').innerText(), /138 m at start/)
    await click('start-trip')
    await click('guide-check-first')
    await consent()
    await status(/First walk.*140 m.*2 min/)
    assert.deepEqual(contacts.at(-1).locations, [{ lat: 51.5, lon: -0.122 }, join])
    assert.equal(contacts.at(-1).costing, 'pedestrian')
    assert.doesNotMatch(JSON.stringify(contacts.at(-1)), /Gallery|51\.502/)
    assert.match(await el('guide-status').innerText(), /13 min total/)
    assert.ok(await el('guide').evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
    assert.ok(await el('guide-map').evaluate((e) => e.offsetHeight >= 230))
    assert.equal(await el('guide-detail').innerText(), 'Start map')
    await click('guide-detail')
    assert.match(await el('disclosure').innerText(), /your service\).*planned start/)
    await consent(false)
    assert.equal(tiles.length, 10)
    await click('guide-detail')
    await consent()
    await status(/Start map loaded/)
    assert.equal(tiles.length, 20)
    assert.ok(await el('guide-detail').isHidden())
    assert.equal(await el('guide-first').getAttribute('aria-pressed'), 'true')
    await click('guide-road')
    assert.equal(await el('guide-detail').innerText(), 'Arrival map')
    if (width === 1280) {
      await click('guide-detail')
      await consent()
      await status(/Arrival map loaded/)
      assert.equal(await el('guide-walk').getAttribute('aria-pressed'), 'true')
      assert.ok(await el('guide-detail').isHidden())
    }
    await click('guide-first')
    assert.ok(await el('guide-detail').isHidden())
    assert.equal(tiles.length, width === 1280 ? 30 : 20)
    if (process.env.CAPTURE) await page.screenshot({ path: process.env.CAPTURE + '/first' + width + '.png' })
    await close()
    assert.match(await el('leave-time').innerText(), /14:47/)
    assert.doesNotMatch(await el('leave-time').innerText(), /extra time/)
    assert.match(await el('solo-summary').innerText(), /13 min.*588 m/)
    assert.equal(await page.locator('path.first-walk').count(), 1)
    assert.match(await el('solo-status').innerText(), /148 m.*3 min/)
    assert.equal(await page.locator('path.final-walk').count(), 1)
    await click('by-cycle')
    assert.equal(await page.locator('path.final-walk').count(), 0)
    await click('by-drive')
    await click('start-trip')
    assert.equal(await el('guide-first').getAttribute('aria-pressed'), 'true')
    await click('guide-next')
    await click('guide-steps')
    assert.match(await page.locator('.turn-item').last().innerText(), /select Drive/i)
    await click('turns-close')
    const previousTiles = tiles.length
    assert.equal(await el('guide-detail').innerText(), 'Turn map')
    await click('guide-detail')
    assert.match(await el('disclosure').innerText(), /your service\).*IP.*planned turn/)
    await consent(false)
    assert.equal(tiles.length, previousTiles)
    await click('guide-detail')
    await consent()
    await status(/Turn map loaded/)
    assert.equal(tiles.length, previousTiles + 10)
    assert.match(await el('guide-turn').innerText(), /Turn right/)
    assert.ok(await el('guide-detail').isHidden())
    await click('guide-fit')
    await click('guide-prev')
    assert.equal(await el('guide-detail').innerText(), 'Start map')
    await click('guide-next')
    assert.ok(await el('guide-detail').isHidden())
    assert.equal(tiles.length, previousTiles + 10)
    await click('guide-next')
    assert.match(await el('guide-turn').innerText(), /select Drive/i)
    if (width === 1280) {
      await click('guide-start')
      await consent()
      await page.waitForFunction(() => window.watches === 1)
      await page.evaluate(() => window.finish(51.48))
      await click('guide-reroute')
      await consent()
      await status(/Could not find a new route|New route/)
      assert.match(await el('guide-status').innerText(), /Could not find a new route/)
      assert.equal(contacts.at(-1).costing, 'pedestrian')
      assert.deepEqual(contacts.at(-1).locations[1], join)
      await click('guide-stop')
    }
    await arrive(join.lat)
    assert.match(await el('guide-status').innerText(), /Location stopped/)
    assert.doesNotMatch(await el('guide-turn').innerText(), /arriv/i)
    assert.match(await el('guide-continue').textContent(), /Drive/)
    await click('guide-continue')
    assert.equal(await el('guide-road').getAttribute('aria-pressed'), 'true')
    assert.equal(await page.evaluate(() => window.watches), 0)
    await arrive(stop.lat)
    assert.match(await el('guide-status').innerText(), /Location stopped/)
    assert.match(await el('guide-turn').innerText(), /walk/i)
    assert.doesNotMatch(await el('guide-turn').innerText(), /arrived/i)
    assert.match(await el('guide-continue').textContent(), /Final walk/)
    await click('guide-continue')
    assert.equal(await page.evaluate(() => window.watches), 0)
    await arrive(51.502)
    assert.match(await el('guide-status').innerText(), /You have arrived/)
    if (width === 390) {
      await click('guide-save')
      await consent()
      await el('guide-status')
        .filter({ hasText: /Saved\./ })
        .waitFor({ timeout: 65000 })
      const saved = await page.evaluate(async () => (await import('./saved.js')).readJourney())
      assert.equal(saved.mode, 'drive')
      assert.equal(saved.firstWalk.mode, 'walk')
      assert.equal(saved.walk.mode, 'walk')
      assert.doesNotMatch(JSON.stringify(saved), /51\.50203|destination|origin|participants/)
      await close()
      await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated')
      // Browser offline emulation can intercept navigation before the worker.
      // Stop the actual origin and remove the network fixtures instead.
      await page.unrouteAll()
      await server.close()
      await page.reload()
      await click('settings')
      await click('open-journey')
      await el('guide').waitFor()
      assert.match(await el('guide-turn').innerText(), /Walk to the road/)
      assert.ok(await el('guide-remove-first').isHidden())
      assert.ok(await el('guide-check-first').isHidden())
      await click('guide-walk')
      assert.match(await el('guide-turn').innerText(), /Follow the lane/)
      assert.ok(await el('guide-remove').isHidden())
      await click('guide-road')
      await close()
    } else {
      await click('guide-remove')
      await close()
      assert.match(await el('leave-time').innerText(), /14:50.*extra time/)
      assert.equal(await page.locator('path.first-walk').count(), 1)
      await click('start-trip')
      await click('guide-remove-first')
      await close()
      assert.match(await el('leave-time').innerText(), /14:52.*extra time/)
    }
    assert.equal(contacts.length, width === 1280 ? 7 : 6)
    if (width === 1280) {
      await click('by-cycle')
      await click('start-trip')
      let resume
      hold = new Promise((done) => (resume = done))
      const sent = page.waitForRequest(endpoint)
      await check()
      await sent
      assert.ok(await el('guide-start').isDisabled())
      assert.ok(await el('guide-save').isDisabled())
      await close()
      resume()
      await click('start-trip')
      assert.ok(await el('guide-legs').isHidden())
      await close()
      await el('valhalla').evaluate((e) => (e.value = 'https://example.invalid'))
      await click('start-trip')
      assert.ok(await el('guide-check-walk').isHidden())
      assert.ok(await el('guide-check-first').isHidden())
      await close()
      await el('valhalla').evaluate((e, v) => (e.value = v), home + 'api')
      await click('custom')
      for (const town of ['Soho, UK', 'Bloomsbury, UK']) {
        await el('where').fill(town)
        await page.locator('#matches button').first().click()
      }
      await page.locator('#people select').first().selectOption('cycle')
      await page.locator('.result').first().waitFor()
      await click('direct')
      await el('to').fill('Glass Gallery')
      await page.locator('#to-list button').first().click()
      await click('use-place')
      await el('picked').filter({ hasText: 'Glass Gallery' }).waitFor()
      await el('arrive-by').fill('2034-03-10T15:00')
      await el('arrive-by').press('Tab')
      await click('directions')
      await consent()
      const follow = page.locator('#steps .follow-route').first()
      await follow.waitFor()
      const board = () =>
        page.locator('#departures time').evaluateAll((rows) => rows.map((r) => Date.parse(r.dateTime)))
      const before = await board()
      assert.equal(before.length, 2)
      await follow.click()
      assert.ok(await el('guide-check-walk').isVisible(), 'Cyclist should be able to add the final walk')
      await check()
      await status(/148 m.*3 min/)
      await close()
      assert.deepEqual(await board(), [before[0] - 180000, before[1]])
      assert.match(await page.locator('#steps summary').first().innerText(), /Final walk/)
      assert.equal(await page.locator('path.final-walk').count(), 1)
      assert.equal(contacts.length, 11)
      assert.deepEqual(contacts.at(-1).locations, [stop, target])
      await follow.click()
      await click('guide-check-first')
      await consent()
      await status(/First walk/)
      const cyclist = contacts.findLast((request) => request.costing === 'bicycle')
      assert.deepEqual(contacts.at(-1).locations[0], cyclist.locations[0])
      await close()
      assert.deepEqual(await board(), [before[0] - 660000, before[1]])
      assert.equal(await page.locator('path.first-walk').count(), 1)
      await follow.click()
      await click('guide-remove-first')
      await click('guide-road')
      await click('guide-start')
      await consent()
      await page.waitForFunction(() => window.watches === 1)
      await page.evaluate(() => window.finish(51.48))
      await click('guide-reroute')
      await consent()
      await status(/Could not find a new route|New route/)
      assert.match(await el('guide-status').innerText(), /Could not find a new route/)
      await click('guide-stop')
      await click('guide-remove')
      await close()
      assert.deepEqual(await board(), before)
      assert.equal(await page.locator('path.final-walk').count(), 0)
    }
    assert.equal(tiles.length, previousTiles + 10)
    assert.deepEqual(errors, [])
    await context.close()
    console.log(width, 'first and final walks, consent, departure and handovers passed')
  }
} finally {
  await browser?.close()
  await server.close()
}
