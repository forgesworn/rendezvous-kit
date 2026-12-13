// Public landmarks only. Never send browser location or real user input.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { encodeLine } from './route-fixture.mjs'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const site = process.env.SITE_URL || 'http://127.0.0.1:48185/'
const server = process.env.SITE_URL
  ? null
  : spawn(process.execPath, ['scripts/preview.mjs'], { env: { ...process.env, PREVIEW_PORT: '48185' } })
let browser
try {
  if (server) await once(server.stdout, 'data')
  browser = await chromium.launch()
  for (const width of [1280, 390, 320]) {
    const page = await browser.newPage({
      viewport: { width, height: width === 320 ? 650 : 840 },
      reducedMotion: 'reduce',
      hasTouch: width < 500,
    })
    page.setDefaultTimeout(30000)
    const errors = [],
      contacts = [],
      packs = []
    page.on('pageerror', (e) => {
      errors.push(e.message)
      console.error(e.stack)
    })
    page.on('request', (r) => {
      if (!r.url().startsWith('http')) return
      if (r.url().endsWith('venues.json.gz')) packs.push(r.url())
      if (!r.url().startsWith(site) || /\/(api|postal|tiles)\//.test(r.url())) contacts.push(r)
    })
    const el = (id) => page.locator('#' + id)
    const click = (id) => el(id).click()
    const shot = async (name) => {
      if (process.env.CAPTURE)
        await page.screenshot({ path: process.env.CAPTURE + '/' + name + width + '.png' })
    }
    const consent = async (allow) => page.locator('#consent [value=' + (allow ? 'yes' : 'no') + ']').click()
    await page.goto(site + '#route')
    await el('solo').waitFor()
    await click('custom')
    await page.locator('#planner:not([inert])').waitFor()
    assert.equal(await el('direct').count(), 1)
    await el('where').fill('York Minster')
    await page.locator('#matches button').filter({ hasText: 'York Minster' }).first().click()
    if (width === 1280) {
      await el('where').fill('York, UK')
      await page.locator('#matches button').first().click()
      await el('find').click()
      await el('lookup')
        .filter({ hasText: /places found/ })
        .waitFor()
      assert.ok((await page.locator('.result').count()) > 1)
      await page.locator('.result').nth(1).click()
    }
    const group = await el('picked').innerText()
    await click('direct')
    await el('from').fill('British Museum, London')
    await page.locator('#from-list button').filter({ hasText: 'British Museum' }).first().waitFor()
    await el('from').press('ArrowDown')
    await el('from').press('Enter')
    await el('to').fill('Tower of London')
    await page
      .locator('#to-list button')
      .filter({ hasText: /Tower of London.*attraction/ })
      .first()
      .click()
    assert.equal(await el('from').inputValue(), 'British Museum')
    assert.equal(await el('to').inputValue(), 'Tower of London')
    await el('solo-status')
      .filter({ hasText: /Straight-line/ })
      .waitFor()
    await shot('estimates')
    await click('reverse')
    assert.equal(await el('to').inputValue(), 'British Museum')
    await click('reverse')
    await click('get-routes')
    assert.match(await el('disclosure').innerText(), /walk.*cycl.*driv/i)
    await consent(false)
    assert.equal(contacts.length, 0)
    assert.deepEqual(packs, [site + 'map/venues.json.gz'])
    assert.ok(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth + 1 &&
          document.querySelector('#sheet').scrollWidth <= document.querySelector('#sheet').clientWidth + 1,
      ),
    )
    if (server || width === 1280) {
      if (server)
        await page.route('https://dl.forgesworn.dev/rendezvous/api/route', (r) => {
          const body = r.request().postDataJSON()
          const [a, b] = body.locations
          const seconds = { pedestrian: 1020, auto: 405, bicycle: 512 }[body.costing]
          return r.fulfill({
            json: {
              trip: {
                summary: { time: seconds, length: 4.6 },
                legs: [
                  {
                    shape: encodeLine([
                      { ...a, lat: a.lat - 0.0005 },
                      { lat: a.lat, lon: b.lon },
                      { ...b, lat: b.lat + 0.001 },
                    ]),
                    maneuvers: [
                      {
                        instruction: 'Head east.',
                        time: 10,
                        begin_shape_index: 0,
                        ferry: body.costing === 'auto',
                      },
                      { instruction: 'Turn right.', time: seconds - 10, begin_shape_index: 1 },
                      { instruction: 'Arrive.', time: 0, begin_shape_index: 2 },
                    ],
                  },
                ],
              },
            },
          })
        })
      await click('get-routes')
      await consent(true)
      await el('start-trip').waitFor({ timeout: 30000 })
      assert.equal(contacts.length, 3)
      const modes = []
      for (const req of contacts) {
        assert.equal(req.url(), 'https://dl.forgesworn.dev/rendezvous/api/route')
        const data = req.postDataJSON()
        assert.deepEqual(data.locations, [
          { lat: 51.51931, lon: -0.1267 },
          { lat: 51.50822, lon: -0.07619 },
        ])
        assert.doesNotMatch(req.postData(), /Museum|London|Minster|York/)
        modes.push(data.costing)
      }
      assert.deepEqual(modes.sort(), ['auto', 'bicycle', 'pedestrian'])
      for (const m of ['cycle', 'drive', 'walk']) {
        await click('by-' + m)
        if (!server) console.log(m, await el('by-' + m).innerText(), await el('solo-status').innerText())
        assert.equal(await page.locator('path.solo-road').count(), 1)
        const status = await el('solo-status').innerText()
        if (server) assert.match(status, /56 m at start.*111 m at finish/)
        if (server && m === 'drive') assert.match(status, /ferry/i)
        else assert.doesNotMatch(status, /ferry/i)
      }
      await el('solo-time').fill('2034-03-10T00:02')
      await el('solo-time').press('Tab')
      assert.match(await el('leave-time').innerText(), /9 Mar/)
      if (server) assert.match(await el('leave-time').innerText(), /extra time/)
      await shot('roads')
      await click('start-trip')
      await el('guide').waitFor()
      assert.equal(await el('guide-name').innerText(), 'Tower of London')
      await click('guide-next')
      if (server) {
        await click('guide-next')
        assert.match(await el('guide-turn').innerText(), /111 metres/)
        assert.doesNotMatch(await el('guide-turn').innerText(), /arriv/i)
      }
      await click('guide-close')
      await el('guide').waitFor({ state: 'hidden' })
      assert.equal(contacts.length, 3)
      await click('reverse')
      assert.ok(await el('start-trip').isHidden())
      assert.equal(await page.locator('path.solo-road').count(), 0)
      assert.equal(contacts.length, 3)
    }
    if (server && width === 1280) {
      await page.evaluate(() => {
        window.originalFetch = window.fetch
        window.pendingRoutes = []
        window.fetch = (url, options) => {
          if (!String(url).endsWith('/api/route')) return window.originalFetch(url, options)
          window.pendingRoutes.push(options.signal)
          return new Promise((_, reject) =>
            options.signal.addEventListener('abort', () => reject(options.signal.reason)),
          )
        }
      })
      await click('get-routes')
      await consent(true)
      await page.waitForFunction(() => window.pendingRoutes.length === 3)
      await click('reverse')
      assert.ok(await page.evaluate(() => window.pendingRoutes.every((s) => s.aborted)))
      await page.evaluate(() => {
        window.fetch = window.originalFetch
        window.fixes = []
        Object.defineProperty(navigator, 'geolocation', {
          value: {
            getCurrentPosition(success) {
              window.fixes.push(() => success({ coords: { latitude: 51.51931, longitude: -0.1267 } }))
            },
          },
        })
      })
      await click('solo-here')
      await consent(false)
      assert.equal(await page.evaluate(() => window.fixes.length), 0)
      await click('solo-here')
      await consent(true)
      // A visible input can still contain the old selection while the dialog
      // is closing. Deliver fixes explicitly, including one after a swap.
      await page.waitForFunction(() => window.fixes.length === 1)
      const destination = await el('to').inputValue()
      await click('reverse')
      await page.evaluate(() => window.fixes.shift()())
      assert.equal(await el('from').inputValue(), destination)
      await click('reverse')
      await click('solo-here')
      await consent(true)
      await page.waitForFunction(() => window.fixes.length === 1)
      await page.evaluate(() => window.fixes.shift()())
      await page.waitForFunction(() => document.getElementById('from').value === 'My location')
      assert.equal(await el('from').inputValue(), 'My location')
      await click('reverse')
      assert.ok(await el('use-place').isHidden())
      await el('from').fill('SW1A 0AA')
      await page.locator('#from-list button').first().click()
      assert.match(await el('disclosure').innerText(), /area SW/)
      assert.doesNotMatch(await el('disclosure').innerText(), /SW1A/)
      await consent(false)
      assert.equal(contacts.length, 3)
    }
    await click('custom')
    assert.match(await el('people').innerText(), /York Minster/)
    assert.doesNotMatch(await el('people').innerText(), /Museum|Tower/)
    assert.equal(await el('picked').innerText(), group)
    assert.equal(await el('from').inputValue(), '')
    if (width === 1280) {
      await click('direct')
      await el('to').fill('Bettys cafe, Harrogate')
      await page.locator('#to-list button').first().click()
      await click('use-place')
      await el('picked')
        .filter({ hasText: /Bettys Caf/ })
        .waitFor()
      assert.equal(await page.locator('.traveller').count(), 2)
    }
    assert.deepEqual(errors, [])
    await page.close()
    console.log(width, 'on-device named places, keyboard, swap, consent and group separation passed')
  }
} finally {
  await browser?.close()
  server?.kill()
}
