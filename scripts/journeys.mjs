import { encodeLine } from './route-fixture.mjs'
import { strict as assert } from 'node:assert'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const base = process.env.SITE_URL || 'http://127.0.0.1:48162/'
const server = process.env.SITE_URL ? null : spawn(process.execPath, ['scripts/preview.mjs'])
let browser
try {
  if (server) await once(server.stdout, 'data')
  browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] })
  for (const width of [1280, 390]) {
    const errors = [],
      contacts = []
    const context = await browser.newContext({
      viewport: { width, height: 850 },
      reducedMotion: 'reduce',
      permissions: ['clipboard-read', 'clipboard-write', 'geolocation'],
      geolocation: { latitude: 53.9932, longitude: -1.5312 },
    })
    const page = await context.newPage()
    page.setDefaultTimeout(60000)
    page.on('pageerror', (e) => {
      errors.push(String(e))
      console.error(e)
    })
    context.on('request', (r) => {
      if (r.url().startsWith('http') && !r.url().startsWith(base)) contacts.push(r.url())
    })
    const el = (id) => page.locator('#' + id)
    await page.goto(base)
    await page.locator('#planner:not([inert])').waitFor()
    assert.equal(await el('custom').getAttribute('aria-pressed'), 'true')
    assert.equal(await page.locator('.traveller').count(), 0)
    await el('start').click()
    await el('where').fill('Soho, UK')
    await page.locator('#matches button').filter({ hasText: 'Soho' }).first().waitFor()
    await el('where').fill('Harrogate')
    await page.locator('#matches button').first().click()
    await el('locate').click()
    await page.locator('.result').first().waitFor()
    assert.equal(await page.locator('.traveller').count(), 2)
    assert.doesNotMatch(await el('status').textContent(), /sample/i)
    assert.deepEqual(contacts, [])
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    if (width === 1280) {
      const clipboard = () => page.evaluate(() => navigator.clipboard.readText())
      await el('invite').click()
      await page.waitForFunction(() => document.querySelector('#invited').textContent.includes('Copied'))
      const invite = await clipboard()
      assert.ok(invite.includes('#invite=') && !invite.includes('53.993'))
      await page.evaluate(async (url) => {
        const { open } = await import('./session.js')
        const { encode, decode } = await import('./lib/geohash/core.js')
        const [secret, packet] = url.split('#invite=')[1].split('.')
        const { places } = await open(packet, secret, 'invite')
        const [, lat, lon, type] = places[0]
        const area = decode(encode(lat, lon, 6))
        if (type !== 'centroid' || area.lat !== lat || area.lon !== lon)
          throw Error('Expected a rounded invitation centre')
      }, invite)
      const friend = await context.newPage()
      await friend.goto(invite)
      await friend.locator('#planner:not([inert])').waitFor()
      assert.ok(!friend.url().includes('#invite'))
      assert.equal(await friend.locator('.traveller').count(), 2)
      await friend.locator('#manual').click()
      await friend.locator('#coords').fill('53.991, -1.536')
      await friend.locator('#add').click()
      await friend.locator('#my-vote').selectOption('0')
      await friend.locator('#reply').click()
      await friend.waitForFunction(() => document.querySelector('#replied').textContent.includes('Copied'))
      const reply = await friend.evaluate(() => navigator.clipboard.readText())
      assert.match(reply, /^rv1\./)
      await friend.close()
      await page.bringToFront()
      for (let i = 0; i < 2; i++) {
        await el('incoming').fill(reply)
        await el('merge').click()
        await page.waitForFunction(
          (text) => document.querySelector('#merged').textContent.includes(text),
          i ? 'duplicate' : 'Added',
        )
        assert.equal(await page.locator('.traveller').count(), 3)
      }
      assert.match(await el('vote-total').textContent(), / · 1$/)
      await el('when').fill('2035-12-12T14:30')
      await el('finalise').click()
      await el('send-meeting').click()
      await page.waitForFunction(() => document.querySelector('#meeting').textContent.includes('Copied'))
      const meeting = await clipboard()
      assert.ok(meeting.includes('#meet=') && !meeting.includes('53.993'))
      const guest = await context.newPage()
      await guest.goto(meeting)
      await guest.locator('#confirmed').waitFor()
      assert.equal(await guest.locator('.traveller').count(), 0)
      assert.match(await guest.locator('#meeting').textContent(), /2035/)
      assert.ok(
        (await guest.locator('#calendar').evaluate(async (e) => await (await fetch(e.href)).text())).includes(
          'BEGIN:VEVENT',
        ),
      )
      await guest.locator('#where').fill('Harrogate')
      await guest.locator('#matches button').first().click()
      await guest.locator('#departures time').waitFor({ timeout: 3000 })
      assert.equal(await guest.locator('.traveller').count(), 1)
      assert.equal(await guest.locator('#invite').isVisible(), false)
      assert.equal(await guest.locator('#calendar').isVisible(), true)
      assert.equal(await guest.locator('#arrive-by').inputValue(), '2035-12-12T14:30')
      await guest.locator('#directions').click()
      await guest.locator('#consent button[value=no]').click()
      assert.equal(await guest.locator('#steps').textContent(), '')
      await guest.locator('#clear').click()
      assert.equal(await guest.locator('#confirmed').isVisible(), false)
      assert.equal(await guest.locator('.traveller').count(), 0)
      await guest.close()
      assert.deepEqual(contacts, [])
      console.log('Invite, response, duplicate, calendar and destination-only link passed')
    }
    await el('show').click()
    await el('custom').click()
    assert.equal(await page.locator('.traveller').count(), width === 1280 ? 3 : 2)
    await el('clear').click()
    assert.equal(await page.locator('.traveller').count(), 0)
    await el('where').fill('HG1 1QS')
    const allow = async (id) => {
      await el(id).click()
      await page.locator('#consent button[value=yes]').click()
    }
    await el('online').click()
    await page.locator('#consent button[value=no]').click()
    assert.deepEqual(contacts, [])
    const demo = 'https://example.org'
    const configure = async (id, url) => {
      await el('settings').click()
      await el(id).evaluate((e, u) => (e.value = u), url)
      await page.locator('.close').click()
    }
    await configure('photon', demo + '/search')
    await configure('overpass', demo + '/venues')
    await configure('valhalla', demo + '/valhalla')
    let leaks = 0
    const tripTimes = []
    let routeCalls = 0
    await page.route(demo + '/**', async (route) => {
      const req = route.request(),
        path = new URL(req.url()).pathname
      const data = req.postData()
      if (path === '/search')
        return route.fulfill({
          json: {
            features: [
              { properties: { name: 'Harrogate station' }, geometry: { coordinates: [-1.537, 53.992] } },
            ],
          },
        })
      if (path === '/venues') {
        if (data.includes('53.992') || data.includes('53.9932')) leaks++
        return route.fulfill({
          json: {
            elements: [
              {
                lat: 53.9925,
                lon: -1.534,
                tags: {
                  name: 'Test café <b>text</b>',
                  amenity: 'cafe',
                  wheelchair: 'yes',
                  opening_hours: 'Mo-Fr 09:00-18:00',
                },
              },
              { lat: 53.993, lon: -1.536, tags: { name: 'Other', amenity: 'pub' } },
            ],
          },
        })
      }
      if (path.endsWith('/isochrone')) {
        const {
          locations: [{ lat, lon }],
          costing,
          contours,
        } = JSON.parse(data)
        assert.equal(costing, 'pedestrian')
        assert.equal(contours[0].time, 30)
        const ring = [
          [lon - 0.01, lat],
          [lon, lat - 0.01],
          [lon + 0.01, lat],
          [lon, lat + 0.01],
          [lon - 0.01, lat],
        ]
        return route.fulfill({ json: { features: [{ geometry: { type: 'Polygon', coordinates: [ring] } }] } })
      }
      if (path.endsWith('sources_to_targets')) {
        tripTimes.push(JSON.parse(data))
        return route.fulfill({
          json: {
            sources_to_targets: [
              [
                { time: 360, distance: 1 },
                { time: 480, distance: 1.1 },
              ],
              [
                { time: 180, distance: 1 },
                { time: 600, distance: 1.1 },
              ],
            ],
          },
        })
      }
      if (path.endsWith('/route')) {
        const [start, finish] = JSON.parse(data).locations
        routeCalls++
        if (routeCalls === 3) return route.fulfill({ status: 503 })
        return route.fulfill({
          json: {
            trip: {
              summary: { time: 280, length: 1 },
              legs: [
                {
                  shape: encodeLine([
                    start,
                    routeCalls === 2 ? { ...finish, lat: finish.lat + 0.001 } : finish,
                  ]),
                  maneuvers: [
                    {
                      instruction: 'Turn left',
                      time: 230,
                      length: 1,
                      begin_shape_index: 0,
                      end_shape_index: 1,
                    },
                    {
                      instruction: 'You have arrived',
                      time: 0,
                      length: 0,
                      begin_shape_index: 1,
                      end_shape_index: 1,
                    },
                  ],
                },
              ],
            },
          },
        })
      }
      return route.abort()
    })
    await allow('online')
    await page.locator('#matches button').first().click()
    await el('locate').click()
    await page.locator('.result').first().waitFor()
    await el('radius').selectOption('0')
    await allow('find')
    await page.waitForFunction(() => document.querySelector('#lookup').textContent.includes('places found'))
    assert.equal(leaks, 0)
    assert.equal(await page.locator('#picked b').count(), 0)
    assert.match(await el('metadata').textContent(), /09:00/)
    await el('roads').click()
    assert.match(await el('disclosure').textContent(), /up to 5 destination/)
    await page.locator('#consent [value=yes]').click()
    await page.waitForFunction(() =>
      document.querySelector('#status').textContent.includes('Live travel times'),
    )
    assert.equal(tripTimes.length, 1)
    assert.equal(tripTimes[0].sources.length, 2)
    assert.match(await el('results').textContent(), /6 min/)
    assert.equal(await page.locator('path.road-reach').count(), 2)
    assert.match(await el('lookup').textContent(), /road reach/i)
    await page.waitForFunction(() => document.querySelectorAll('#steps details').length === 2)
    assert.match(await el('steps').textContent(), /Turn left/)
    await el('next-place').click()
    assert.equal(await el('picked').textContent(), 'Other')
    assert.match(await el('difference').textContent(), /[+]4 min/)
    await el('previous-place').click()
    assert.equal(await page.locator('path.road-route').count(), 2)
    await el('fairness').selectOption('min_total')
    await page.locator('.result').first().waitFor()
    assert.match(await el('status').textContent(), /Live travel times/)
    assert.equal(await page.locator('path.road-route').count(), 2)
    await el('fairness').selectOption('min_variance')
    await el('picked').filter({ hasText: 'Other' }).waitFor()
    assert.equal(await page.locator('path.road-route').count(), 0)
    assert.equal(await page.locator('path.road-reach').count(), 2)
    await page.locator('.result').nth(1).click()
    assert.equal(await page.locator('path.road-route').count(), 2)
    assert.equal(tripTimes.length, 1)
    assert.equal(routeCalls, 2)
    await page.locator('#steps li button').first().click()
    assert.equal(await page.locator('path.turn-highlight').count(), 1)
    assert.ok(await el('turn-card').isVisible(), 'The active turn needs to stay on the map')
    assert.match(await el('turn-card').textContent(), /1 of 2.*Turn left/)
    assert.equal(await el('previous-turn').isDisabled(), true)
    await el('next-turn').click()
    assert.match(await el('turn-card').textContent(), /2 of 2.*You have arrived/)
    assert.equal(await el('next-turn').isDisabled(), true)
    assert.equal(await page.locator('#steps li button[aria-current]').textContent(), 'You have arrived')
    assert.match(await page.locator('#steps details').nth(1).textContent(), /111 m at finish/)
    assert.doesNotMatch(await page.locator('#steps details').nth(1).textContent(), /You have arrived/)
    assert.equal(await page.locator('path.turn-highlight').count(), 1)
    await el('previous-turn').click()
    assert.equal(await page.locator('.turn-arrow').count(), 1)
    await el('close-turn').click()
    assert.ok(await el('turn-card').isHidden())
    assert.equal(await page.locator('#steps li button[aria-current]').count(), 0)
    assert.equal(routeCalls, 2)
    await page.evaluate(() => window._map.setZoom(10, { animate: false }))
    assert.equal(await page.locator('#map .spot:visible').count(), 1, 'Hide crowded alternatives')
    await page.evaluate(() => window._map.setZoom(18, { animate: false }))
    assert.equal(await page.locator('#map .spot:visible').count(), 2)
    await page.locator('#steps li button').first().click()
    await el('extent').click()
    assert.equal(await page.locator('path.turn-highlight').count(), 0)
    assert.ok(await el('turn-card').isHidden())
    await el('jump-places').click()
    await el('filter').fill('other')
    await page.waitForFunction(() => document.querySelectorAll('.result').length === 1)
    assert.equal(await el('picked').textContent(), 'Other')
    assert.match(await el('status').textContent(), /Live travel times/)
    await el('filter').fill('')
    await page.waitForFunction(() => document.querySelectorAll('.result').length === 2)
    assert.equal(tripTimes.length, 1)
    assert.equal(routeCalls, 2)
    if (width === 1280) {
      await allow('directions')
      await el('steps').filter({ hasText: 'Directions unavailable' }).waitFor()
      assert.equal(await page.locator('path.road-route').count(), 1)
      assert.equal(await page.locator('#steps details').count(), 1)
      assert.equal(await page.locator('path.journey').count(), 1)
      const pending = page.waitForRequest((req) => req.url().endsWith('/sources_to_targets'))
      let resume
      const held = new Promise((resolve) => (resume = resolve))
      await page.route('**/sources_to_targets', async (route) => {
        await held
        await route.abort().catch(() => {})
      })
      await allow('roads')
      await pending
      await page.locator('#people select').first().selectOption('cycle')
      resume()
      await page.waitForFunction(() =>
        document.querySelector('#status').textContent.includes('Straight-line'),
      )
      assert.equal(await el('steps').textContent(), '')
      assert.equal(await page.locator('path.road-reach').count(), 0)
      await page.unroute('**/sources_to_targets')
      await page.route('**/sources_to_targets', (route) => route.fulfill({ status: 503 }))
      await allow('roads')
      await page.waitForFunction(() => document.querySelector('#lookup').textContent.includes('unavailable'))
      assert.match(await el('status').textContent(), /Straight-line/)
      await page.locator('#people select').first().selectOption('public_transit')
      await el('roads').click()
      assert.match(await el('lookup').textContent(), /timetable/)
    }
    console.log(width, 'consent, address, venue details, route matrix and directions passed')

    assert.deepEqual(errors, [])
    console.log(width, 'fresh plan, town search, location, privacy passed')
    await context.close()
  }
} finally {
  await browser?.close()
  server?.kill()
}
