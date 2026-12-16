// Simulate a walk on a deterministic route. Nothing in this test needs a live service.
import { strict as assert } from 'node:assert'
import { pair, startPreview } from './preview.mjs'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const server = await startPreview()
const base = server.site
let browser
try {
  browser = await chromium.launch()
  for (const width of [1280, 320, 740, 393]) {
    const context = await browser.newContext({
      viewport: { width, height: width === 740 ? 360 : 825 },
      hasTouch: width < 500,
      reducedMotion: 'reduce',
    })
    const page = await context.newPage()
    page.setDefaultTimeout(30000)
    page.setDefaultNavigationTimeout(60000)
    const errors = [],
      contacts = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('request', (r) => {
      if (/^https?:/.test(r.url())) contacts.push(r.url())
    })
    await page.addInitScript(() => {
      window.calls = 0
      window.utterances = []
      Object.defineProperty(window, 'speechSynthesis', {
        value: {
          getVoices: () => [{ lang: 'en-GB', localService: true }],
          speak: (s) => window.utterances.push(s.text),
          cancel() {},
        },
      })
      Object.defineProperty(window, 'SpeechSynthesisUtterance', {
        value: class {
          constructor(text) {
            this.text = text
          }
        },
      })
      window.activeWatches = new Set()
      Object.defineProperty(navigator, 'geolocation', {
        configurable: true,
        value: {
          watchPosition(fix, error) {
            window.sendFix = (lat, lon, accuracy = 5) =>
              fix({ coords: { latitude: lat, longitude: lon, accuracy }, timestamp: Date.now() })
            window.failFix = () => error({ code: 1 })
            window.activeWatches.add(++window.calls)
            return window.calls
          },
          clearWatch(id) {
            window.activeWatches.delete(id)
          },
        },
      })
    })
    const el = (id) => page.locator('#' + id),
      click = (id) => el(id).click()
    const watches = () => page.evaluate(() => window.activeWatches.size)
    const fix = (...data) => page.evaluate((d) => window.sendFix(...d), data)
    const shot = async (name) => {
      if (process.env.CAPTURE)
        await page.screenshot({ path: process.env.CAPTURE + '/' + name + width + '.png' })
    }
    await pair(page)
    await page.goto(base + '#planner')
    await page.locator('#planner:not([inert])').waitFor()
    await page.evaluate(
      async (gap) => {
        const { openJourney } = await import('./journey.js')
        openJourney({
          version: 1,
          mode: 'walk',
          name: 'Market Square',
          endGap: gap,
          path: [
            [51.513, -0.13],
            [51.513, -0.128],
            [51.513, -0.126],
            [51.515, -0.126],
          ],
          steps: [
            { index: 0, street: 'High Street', text: 'Walk east on High Street.', minutes: 4 },
            { index: 2, street: 'Market Street', text: 'Turn left onto Market Street.', minutes: 3 },
            { index: 3, text: 'You have arrived.', minutes: 0 },
          ],
        })
      },
      width === 393 ? 200 : undefined,
    )
    assert.equal(await watches(), 0)
    await click('guide-next')
    assert.match(await el('guide-turn').innerText(), /Turn left/)
    await click('guide-prev')
    await shot('preview')
    assert.ok(await page.evaluate(() => document.querySelector('#guide').scrollWidth <= innerWidth))
    await click('guide-start')
    await page.locator('#consent [value=no]').click()
    assert.equal(await watches(), 0)
    assert.ok(
      await page
        .locator('#guide-map .guide-past')
        .evaluateAll((paths) => paths.every((p) => !p.getTotalLength())),
      'No progress retained in preview',
    )
    await click('guide-start')
    await page.locator('#consent [value=yes]').click()
    await page.waitForFunction(() => window.activeWatches.size === 1)
    const initial = contacts.length
    const origin = await page.evaluate(() => window._map.getCenter())
    await fix(51.513, -0.128)
    assert.match(await el('guide-turn').innerText(), /Turn left/)
    assert.match(await el('guide-distance').innerText(), /1[23]\d m/)
    assert.ok(await page.locator('.guide-arrow').isVisible())
    assert.ok((await page.locator('.guide-street').count()) > 0)
    assert.ok(
      await page.evaluate(() => {
        const a = document.querySelector('.guide-arrow').getBoundingClientRect()
        return [...document.querySelectorAll('.guide-street')].every((label) => {
          const b = label.getBoundingClientRect()
          return a.bottom <= b.top || a.top >= b.bottom || a.left >= b.right || a.right <= b.left
        })
      }),
    )
    const past = page.locator('#guide-map .guide-past')
    assert.ok((await past.count()) > 0, 'Distinguish travelled road')
    assert.ok(
      await past.evaluateAll((lines) => {
        const pin = document.querySelector('.my-position').getBoundingClientRect()
        const dot = { x: pin.left + pin.width / 2, y: pin.top + pin.height / 2 }
        return lines.some((path) => {
          if (path.getTotalLength() < 20) return false
          const at = path.getPointAtLength(path.getTotalLength()).matrixTransform(path.getScreenCTM())
          return Math.hypot(at.x - dot.x, at.y - dot.y) < 2
        })
      }),
      'The travelled stroke ends at the accepted route position',
    )
    await shot('follow')
    // The turn is east of the fix. Route up should put it above the
    // traveller, with north to the left. Leave the planner map untouched.
    const compass = el('guide-compass')
    const position = () =>
      page.evaluate(() => {
        const rect = (s) => document.querySelector(s).getBoundingClientRect()
        const dot = rect('.my-position')
        const arrow = rect('.guide-arrow')
        return {
          dx: arrow.left + arrow.width / 2 - dot.left - dot.width / 2,
          dy: arrow.top + arrow.height / 2 - dot.top - dot.height / 2,
          above: dot.top - rect('#guide-banner').bottom,
          below: rect('#guide-maptools').top - dot.bottom,
        }
      })
    assert.ok(await compass.isVisible(), 'Missing orientation control')
    assert.equal(await compass.getAttribute('aria-pressed'), 'true')
    const facing = await position()
    assert.ok(facing.dy < -40 && facing.dx < 0, JSON.stringify(facing))
    assert.ok(facing.above > facing.below && facing.below > 0, JSON.stringify(facing))
    await compass.click()
    assert.equal(await compass.getAttribute('aria-pressed'), 'false')
    const north = await position()
    assert.ok(north.dx > 40 && north.dy < 0, JSON.stringify(north))
    await shot('north')
    await fix(51.513, -0.1279)
    assert.ok((await position()).dx > 40)
    await compass.click()
    await click('guide-fit')
    assert.ok(await compass.isHidden())
    await fix(51.513, -0.1278)
    assert.ok(await el('guide-centre').isVisible())
    await click('guide-centre')
    assert.ok((await position()).dy < -40)
    assert.equal(await compass.getAttribute('aria-pressed'), 'true')
    await page.locator('#guide-map .leaflet-control-zoom-out').click()
    assert.ok(await el('guide-centre').isVisible(), 'Allow a manual zoom to persist')
    const size = await position()
    await fix(51.513, -0.1278)
    assert.deepEqual(await position(), size)
    assert.ok(
      await page.evaluate(() => {
        const tools = document.querySelector('#guide-maptools').getBoundingClientRect()
        const zoom = document.querySelector('#guide-map .leaflet-control-zoom').getBoundingClientRect()
        return tools.right < zoom.left
      }),
      'Map controls must not overlap',
    )
    assert.ok(
      await page.evaluate(() => {
        const pin = document.querySelector('.my-position').getBoundingClientRect()
        return [...document.querySelectorAll('.guide-street')].every((el) => {
          const label = el.getBoundingClientRect()
          return (
            label.right < pin.left - 6 ||
            label.left > pin.right + 6 ||
            label.bottom < pin.top - 6 ||
            label.top > pin.bottom + 6
          )
        })
      }),
      'Street names should leave the position marker clear',
    )
    await shot('free')
    await click('guide-centre')
    assert.ok((await position()).dy < size.dy * 1.5)
    await fix(51.513, -0.1278, 35)
    assert.ok(await compass.isHidden(), 'Avoid rotation when position quality falls')
    await fix(51.515, -0.126, 120)
    assert.match(await el('guide-status').innerText(), /accuracy/i)
    assert.ok(await compass.isHidden())
    await fix(51.516, -0.13)
    assert.match(await el('guide-status').innerText(), /off route/i)
    assert.ok(await compass.isHidden())
    await fix(51.514, -0.126)
    assert.match(await el('guide-turn').innerText(), width === 393 ? /route ends/i : /arriv/i)
    assert.deepEqual(await page.evaluate(() => window._map.getCenter()), origin)
    assert.equal(contacts.length, initial)
    await click('guide-stop')
    assert.equal(await watches(), 0)
    assert.ok(
      await page
        .locator('#guide-map .guide-past')
        .evaluateAll((paths) => paths.every((p) => !p.getTotalLength())),
      'No progress retained in preview',
    )
    await click('guide-start')
    await page.locator('#consent [value=yes]').click()
    await page.waitForFunction(() => window.activeWatches.size === 1)
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true })
      document.dispatchEvent(new Event('visibilitychange'))
      delete document.hidden
    })
    assert.equal(await watches(), 0)
    await fix(51.511, -0.122)
    assert.equal(await page.locator('.my-position').count(), 0)
    await click('guide-start')
    await page.locator('#consent [value=yes]').click()
    await page.waitForFunction(() => window.activeWatches.size === 1)
    await page.evaluate(() => window.failFix())
    assert.equal(await watches(), 0)
    assert.match(await el('guide-status').innerText(), /denied/i)
    if (width === 393) {
      await click('guide-save')
      await page.locator('#consent [value=yes]').click()
      await el('guide-status').filter({ hasText: 'Saved' }).waitFor({ timeout: 60000 })
      await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated')
      // Simulate a real outage even on engines that skip workers in offline emulation.
      await server.close()
      if (browser.browserType().name() !== 'webkit') await context.setOffline(true)
      await page.reload()
      await click('settings')
      await click('open-journey')
      await el('guide').waitFor()
      assert.equal(await el('guide-name').innerText(), 'Market Square')
      await click('guide-voice')
      assert.equal(await watches(), 0)
    }
    await click('guide-start')
    await page.locator('#consent [value=yes]').click()
    await page.waitForFunction(() => window.activeWatches.size === 1)
    await fix(51.515, -0.126)
    await fix(51.515, -0.126)
    if (width === 393) {
      assert.match(await el('guide-status').innerText(), /route ended/i)
      const spoken = await page.evaluate(() => window.utterances.at(-1))
      assert.match(spoken, /200 metres/)
      assert.doesNotMatch(spoken, /arrived/i)
      assert.match(await el('guide-turn').innerText(), /200 metres/)
      assert.doesNotMatch(await el('guide-turn').innerText(), /arriv/i)
    } else assert.match(await el('guide-status').innerText(), /arrived/i)
    assert.equal(await watches(), 0)
    await click('guide-close')
    await page.waitForFunction(() => document.querySelector('#guide-map').childElementCount === 0)
    // A cluster of three junctions sits between two fixes. The last road
    // is shorter than the reported accuracy. Test the actual voice and UI.
    const begin = async (parallel) => {
      await page.evaluate(async (parallel) => {
        const { openJourney } = await import('./journey.js')
        window.utterances = []
        window.point = (x, y) => [51.51 + y / 111195, -0.12 + x / 69200]
        const points = parallel
          ? [
              [0, 0],
              [1000, 0],
              [1000, 14],
              [0, 14],
            ]
          : [
              [0, 0],
              [90, 0],
              [90, 4],
              [95, 4],
              [95, 12],
            ]
        const directions = parallel
          ? ['Head east.', 'Turn left.', 'Head west.', 'Arrive.']
          : ['Set off.', 'Turn left.', 'Take the path.', 'Turn right.', 'Arrive.']
        openJourney({
          version: 1,
          name: 'Gallery',
          mode: parallel ? 'drive' : 'walk',
          path: points.map(([x, y]) => window.point(x, y)),
          steps: directions.map((text, index) => ({ index, text, minutes: 1 })),
        })
      }, parallel)
      await click('guide-voice')
      await click('guide-start')
      await page.locator('#consent [value=yes]').click()
      await page.waitForFunction(() => window.activeWatches.size === 1)
    }
    const move = async (x, y) => page.evaluate(([x, y]) => window.sendFix(...window.point(x, y), 10), [x, y])
    const close = async () => {
      await click('guide-close')
      await page.waitForFunction(() => !document.querySelector('#guide-map').childElementCount)
    }
    const before = contacts.length
    await begin(true)
    for (const [i, y] of [0, 9, 10, 9, 0].entries()) {
      await move(200 + i * 10, y)
      assert.match(await el('guide-turn').innerText(), /Turn left/)
      assert.match(await el('guide-left').innerText(), /1.8 km/)
    }
    assert.equal(
      await page.evaluate(() => window.utterances.filter((t) => t.includes('Turn left')).length),
      1,
    )
    // The second arm runs in the opposite direction. A held fix must not
    // flip the camera. A confirmed return should turn it right round.
    const dial = () => compass.locator('svg').evaluate((s) => new DOMMatrix(getComputedStyle(s).transform).b)
    assert.ok((await dial()) < -0.98)
    await move(245, 14)
    assert.ok((await dial()) < -0.98)
    await move(230, 14)
    assert.ok((await dial()) > 0.98)
    await shot('return')
    await close()
    await begin(false)
    await move(70, 0)
    assert.ok(await compass.isVisible(), 'Route up must also work offline')
    assert.match(await el('guide-turn').innerText(), /Turn left.*4 m.*Take the path.*5 m.*Turn right/s)
    assert.match(
      await page.evaluate(() => window.utterances.at(-1)),
      /Turn left.*4 metres.*Take the path.*5 metres.*Turn right/,
    )
    assert.ok(
      await page.evaluate(() => {
        const banner = document.querySelector('#guide-banner')
        return banner.scrollHeight <= banner.clientHeight + 1
      }),
    )
    await shot('cluster')
    await move(95, 12)
    await move(95, 6)
    assert.equal(await watches(), 1)
    await move(95, 12)
    assert.equal(await watches(), 0)
    assert.match(await el('guide-status').innerText(), /arrived/i)
    assert.equal(
      await page.evaluate(() => window.utterances.filter((x) => x === 'You have arrived.').length),
      1,
    )
    assert.equal(contacts.length, before)
    await close()
    if (width === 393) {
      await click('settings')
      // Journey storage is independent of optional map file access.
      await page.evaluate(async () => {
        const key = (await caches.keys()).find((k) => k.startsWith('rendezvous-journey:'))
        window.restoreFixture = async () => (await caches.open(key)).put('./saved-journey', Response.json({}))
      })
      await click('forget-journey')
      await el('journey-message').filter({ hasText: 'Deleted' }).waitFor()
      const keys = await page.evaluate(() => caches.keys())
      assert.ok(!keys.some((k) => k.startsWith('rendezvous-journey:')))
      assert.ok(keys.some((k) => k.startsWith('rendezvous-shell:')))
      await page.evaluate(async () => {
        await window.restoreFixture()
        Object.defineProperty(navigator.storage, 'getDirectory', {
          value: async () => {
            throw new Error('No file access')
          },
        })
      })
      await click('forget')
      await el('stored').filter({ hasText: 'Deleted offline planner and saved journey' }).waitFor()
      assert.match(await el('stored').innerText(), /could not verify map deletion/i)
      assert.deepEqual(
        await page.evaluate(async () => (await caches.keys()).filter((k) => k.startsWith('rendezvous-'))),
        [],
      )
    }
    assert.deepEqual(errors, [])
    assert.ok(contacts.every((url) => url.startsWith(base)))
    console.log(width, 'local guidance, consent, movement, errors, arrival and teardown passed')
    await context.close()
  }
} finally {
  await browser?.close()
  await server.close()
}
