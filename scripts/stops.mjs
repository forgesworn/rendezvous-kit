// All service calls are intercepted. The stop text, dwell times and deadline stay in the tab.
import assert from 'node:assert/strict'
import { pair, startPreview } from './preview.mjs'
import { encodeLine } from './route-fixture.mjs'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
let server = await startPreview()
let base = server.site + 'rendezvous/api/'
const browser = await chromium.launch()
try {
  for (const [width, height] of [
    [1280, 840],
    [320, 640],
    [390, 844],
    [740, 360],
  ]) {
    const context = await browser.newContext({
      viewport: { width, height },
      timezoneId: 'Europe/London',
      reducedMotion: 'reduce',
    })
    const page = await context.newPage()
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'geolocation', {
        value: {
          watchPosition(fix) {
            window.sendLegPosition = () =>
              fix({
                timestamp: Date.now(),
                coords: { latitude: 51.51, longitude: -0.12, accuracy: 4 },
              })
            return 1
          },
          clearWatch() {
            delete window.sendLegPosition
          },
        },
      })
    })
    const errors = [],
      calls = [],
      unexpected = []
    let hold,
      block = false,
      failed = false
    page.on('pageerror', (error) => {
      console.log(error.message)
      errors.push(error.message)
    })
    page.setDefaultTimeout(16000)
    await context.route('**/*', async (route) => {
      const req = route.request(),
        url = req.url()
      if ((url.startsWith(server.site) && !url.startsWith(server.site + 'rendezvous/'))) return route.continue()
      if (![base + 'route', base + 'sources_to_targets'].includes(url)) {
        unexpected.push(url)
        return route.abort()
      }
      const body = req.postDataJSON()
      calls.push(body)
      assert.equal(req.headers().referer, undefined)
      if (body.sources) {
        assert.equal(body.costing, 'pedestrian')
        return route.fulfill({
          json: {
            sources_to_targets: [
              [600, 120, 600],
              [0, 600, 120],
              [120, 0, 600],
            ].map((r) => r.map((time) => ({ time, distance: 1 }))),
          },
        })
      }
      if (block) await hold
      if (failed && body.costing === 'auto' && body.locations[0].lon === -0.12) return route.abort()
      const [a, b] = body.locations
      const part = (road, time) => ({
        trip: {
          summary: { length: 1, time },
          legs: [
            {
              shape: encodeLine([
                a,
                { lat: (a.lat + b.lat) / 2 + (time === 180 ? -0.0002 : 0.0001), lon: (a.lon + b.lon) / 2 },
                b,
              ]),
              maneuvers: [
                {
                  instruction: 'Follow ' + road,
                  street_names: [road],
                  begin_shape_index: 0,
                  time,
                  length: 1,
                },
                { instruction: 'Arrive', begin_shape_index: 2, time: 0 },
              ],
            },
          ],
        },
      })
      return route.fulfill({
        json: { ...part('North Street', 300), alternates: [part('South Street', 180)] },
      })
    })
    const el = (id) => page.locator('#' + id),
      click = (id) => el(id).click()
    const accept = async (ok = true) => page.locator('#consent [value=' + (ok ? 'yes' : 'no') + ']').click()
    const set = async (id, text) => {
      await el(id).fill(text)
      await page
        .locator('#' + id + '-list button')
        .first()
        .click()
    }
    const snap = async (name) => {
      if (process.env.CAPTURE)
        await page.screenshot({ path: process.env.CAPTURE + '/' + name + width + '.png' })
    }
    const fits = async () =>
      assert.ok(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <= innerWidth + 1 &&
            document.querySelector('#sheet').scrollWidth <= document.querySelector('#sheet').clientWidth + 1,
        ),
      )
    await pair(page)
    await page.goto(server.site + '#route')
    await set('from', '51.51, -0.13')
    await set('to', '51.51, -0.10')
    await click('add-stop')
    await el('via-1').waitFor()
    assert.ok(await el('get-routes').isDisabled())
    await set('via-1', '51.51, -0.11')
    await el('stay-1').selectOption('15')
    await click('add-stop')
    await set('via-2', '51.51, -0.12')
    assert.equal(await page.locator('.solo-pin.stop-pin').count(), 2)
    assert.equal(await page.locator('path.solo-estimate').count(), 3)
    await click('reverse')
    assert.equal(await el('stay-2').inputValue(), '15')
    await click('reverse')
    await click('up-2')
    assert.equal(await el('stay-2').inputValue(), '15')
    await click('down-1')
    assert.equal(await el('stay-1').inputValue(), '15')
    await el('solo-time').fill('2026-12-16T10:00')
    await el('solo-time').dispatchEvent('change')
    await fits()
    await snap('stop-fields')
    await click('optimise')
    await accept(false)
    await click('get-routes')
    assert.match(await el('disclosure').textContent(), /4 .*points.*9 requests/)
    await accept(false)
    assert.deepEqual(calls, [])
    await click('optimise')
    await accept()
    await el('apply-order').waitFor()
    assert.equal(calls.length, 1)
    assert.deepEqual(
      calls[0].sources.map((p) => p.lon),
      [-0.13, -0.11, -0.12],
    )
    assert.deepEqual(
      calls[0].targets.map((p) => p.lon),
      [-0.11, -0.12, -0.1],
    )
    assert.match(await el('order-result').textContent(), /24 min/)
    assert.equal(await el('stay-1').inputValue(), '15')
    await click('apply-order')
    assert.equal(await el('stay-2').inputValue(), '15')
    assert.equal(calls.length, 1)
    failed = width === 320
    await click('get-routes')
    await accept()
    await el('start-trip').waitFor()
    assert.equal(calls.filter((c) => c.costing === 'pedestrian' && c.locations).length, 3)
    assert.deepEqual(
      calls
        .filter((c) => c.costing === 'pedestrian' && c.locations)
        .map((c) => c.locations.map((x) => x.lon)),
      [
        [-0.13, -0.12],
        [-0.12, -0.11],
        [-0.11, -0.1],
      ],
    )
    if (failed) assert.match(await el('by-drive').textContent(), /Unavailable/)
    for (const req of calls)
      for (const p of req.locations ?? [...req.targets, ...req.sources])
        assert.deepEqual(Object.keys(p).sort(), ['lat', 'lon'])
    const count = calls.length
    assert.equal(await page.locator('path.solo-road').count(), 3)
    assert.match(await el('leave-time').textContent(), /09:30/)
    assert.match(await el('road-legs').textContent(), /09:35.*09:40.*15 min.*10:00/s)
    await el('part-route-1').selectOption('1')
    assert.match(await el('leave-time').textContent(), /09:32/)
    await click('by-cycle')
    assert.match(await el('leave-time').textContent(), /09:30/)
    await click('by-walk')
    assert.equal(await el('part-route-1').inputValue(), '1')
    await el('stay-2').selectOption('10')
    assert.match(await el('leave-time').textContent(), /09:37/)
    assert.equal(calls.length, count)
    await el('road-legs').evaluate((e) => e.scrollIntoView({ block: 'nearest' }))
    await fits()
    await snap('stop-legs')
    await click('start-trip')
    await el('guide-part').waitFor()
    assert.match(await el('guide-turn').textContent(), /South Street/)
    await el('guide-part').selectOption('1')
    await el('guide-turn').filter({ hasText: 'North Street' }).waitFor()
    assert.equal(await el('guide-part').inputValue(), '1')
    await snap('stop-guide')
    assert.ok(
      await page.evaluate(
        () =>
          document.getElementById('guide').scrollWidth <= document.getElementById('guide').clientWidth + 1,
      ),
    )
    if (width === 740)
      assert.ok(
        await page.evaluate(() => {
          const controls = document.querySelector('.guide-controls')
          return controls.scrollHeight <= controls.clientHeight + 1
        }),
        'Landscape guidance controls are cut off',
      )
    if (width === 1280) {
      await page.clock.setFixedTime(new Date('2026-12-16T09:35:00Z'))
      await click('guide-start')
      await accept()
      await page.waitForFunction(() => typeof window.sendLegPosition === 'function')
      await page.evaluate(() => window.sendLegPosition())
      assert.match(await el('guide-estimate').innerText(), /09:40.*09:55.*5 min early/s)
      await click('guide-stop')
      await click('guide-save')
      assert.match(await el('disclosure').textContent(), /3 legs/)
      await accept()
      await el('guide-status').filter({ hasText: 'Saved' }).waitFor({ timeout: 90000 })
    }
    await click('guide-close')
    await click('remove-1')
    assert.equal(await el('stay-1').inputValue(), '10')
    assert.equal(await page.locator('path.solo-road').count(), 0)
    if (width === 390) {
      let release
      hold = new Promise((resolve) => (release = resolve))
      block = true
      await click('get-routes')
      const begun = page.waitForRequest((r) => r.url() === base + 'route')
      await accept()
      await begun
      await click('remove-1')
      block = false
      release()
      await el('solo-status').filter({ hasText: 'Straight-line' }).waitFor()
      assert.equal(await page.locator('path.solo-road').count(), 0)
    }
    if (width === 320) {
      await click('add-stop')
      await click('add-stop')
      await click('add-stop')
      assert.ok(await el('add-stop').isHidden())
      await fits()
      await click('remove-4')
      assert.ok(await el('add-stop').isVisible())
    }
    await click('solo-clear')
    assert.ok(await el('via-1').isHidden())
    assert.equal(await el('via-1').inputValue(), '')
    assert.equal(await el('road-legs').textContent(), '')
    if (width === 1280) {
      await page.waitForFunction(() => !!navigator.serviceWorker.controller)
      // Stop serving the app. Request interception can disable service worker
      // navigation in some browser engines, so remove it for this check.
      await context.unrouteAll()
      await server.close()
      await page.reload()
      await click('settings')
      await click('open-journey')
      await el('guide-part').waitFor()
      assert.equal(await el('guide-part').inputValue(), '1')
      await click('guide-start')
      await accept()
      await page.waitForFunction(() => typeof window.sendLegPosition === 'function')
      await page.evaluate(() => window.sendLegPosition())
      assert.match(await el('guide-estimate').innerText(), /09:40.*09:55/s)
      assert.equal(await el('guide-delta').textContent(), '', 'The deadline stays out of saved journeys')
      await click('guide-stop')
      await el('guide-part').selectOption('0')
      await el('guide-turn').filter({ hasText: 'South Street' }).waitFor()
      await click('guide-close')
      await click('settings')
      await click('forget-journey')
      await el('journey-message').filter({ hasText: 'Deleted' }).waitFor()
      assert.equal(calls.length, count)
    }
    assert.deepEqual(errors, [])
    assert.deepEqual(unexpected, [])
    await context.close()
    if (width === 1280) {
      server = await startPreview()
      base = server.site + 'rendezvous/api/'
    }
    console.log(width, 'multi-stop search, consent, order, stays, choices and guidance passed')
  }
} finally {
  await browser.close()
  await server.close()
}
