// Simulated positions on a synthetic three-leg trip. No routing or map service.
import assert from 'node:assert/strict'
import { pair, startPreview } from './preview.mjs'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const preview = await startPreview()
const site = process.env.SITE_URL ?? preview.site
let browser
try {
  browser = await chromium.launch()
  for (const [width, height] of [
    [390, 844],
    [320, 640],
    [740, 360],
    [640, 320],
    [1280, 840],
  ]) {
    const page = await browser.newPage({
      viewport: { width, height },
      timezoneId: 'Europe/London',
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    })
    const errors = [],
      leaks = []
    page.on('pageerror', (e) => {
      errors.push(e.message)
      console.log(e.message)
    })
    await page.context().route('**/*', (r) => {
      const url = r.request().url()
      if (
        url.startsWith('blob:') ||
        ((url.startsWith(site) && !url.startsWith(site + 'rendezvous/')) &&
          !url.includes('?') &&
          !/\/(tiles|api|postal)\//.test(url) &&
          r.request().method() === 'GET')
      )
        return r.continue()
      leaks.push(url)
      return r.abort()
    })
    await page.addInitScript(() => {
      window.watches = 0
      window.minute = 0
      Date.now = () => Date.UTC(2026, 11, 16, 23, 50 + window.minute)
      Object.defineProperty(navigator, 'geolocation', {
        value: {
          watchPosition(handler) {
            window.watches++
            window.fix = (lon, accuracy = 4) =>
              handler({ timestamp: Date.now(), coords: { longitude: lon, latitude: 51.51, accuracy } })
            return 5
          },
          clearWatch() {
            window.watches--
          },
        },
      })
    })
    const el = (id) => page.locator('#guide-' + id)
    const click = (id) => el(id).click()
    const fix = (x, acc) => page.evaluate(([x, a]) => window.fix(x, a), [x, acc])
    const arrive = async (x) => {
      await fix(x)
      await fix(x)
      assert.equal(await page.evaluate(() => window.watches), 0)
    }
    const start = async () => {
      await click('start')
      await page.locator('#consent [value=yes]').click()
      await el('stop').waitFor()
      assert.equal(await page.evaluate(() => window.watches), 1)
    }
    const check = async (name) => {
      if (process.env.CAPTURE)
        await page.screenshot({ path: process.env.CAPTURE + '/' + name + width + '.png' })
      assert.ok(
        await page.evaluate(() => {
          const dialog = document.querySelector('#guide'),
            button = document.querySelector('#guide-continue:not([hidden]),#guide-stop:not([hidden])')
          return (
            dialog.scrollWidth <= innerWidth + 1 &&
            button.getBoundingClientRect().bottom <= innerHeight + 1 &&
            document.querySelector('#guide-map').clientHeight > 155
          )
        }),
        name + ' layout at ' + width,
      )
    }
    await pair(page)
    await page.goto(site + '#route')
    await page.locator('#solo').waitFor()
    page.setDefaultTimeout(15000)
    await page.evaluate(async () => {
      const { openItinerary } = await import('./journey.js')
      window.trip = (gap) => {
        const parts = ['Town Hall', 'Riverside Market', 'Central Station'].map((name, i) => ({
          name,
          version: 1,
          mode: 'walk',
          endGap: i === 0 ? gap : undefined,
          path: [
            [51.51, -0.13 + i * 0.01],
            [51.51, -0.12 + i * 0.01],
          ],
          steps: [
            // The planned first leg takes just over four minutes and displays as five.
            { index: 0, text: 'Go east.', minutes: i === 0 ? 4.2 : 5 },
            { index: 1, text: 'Arrive.', minutes: 0 },
          ],
        }))
        openItinerary({ version: 2, parts, index: 0, stays: [10, 0] }, undefined, {
          arriveBy: Date.UTC(2026, 11, 17, 0, 20),
        })
      }
      window.trip()
    })
    assert.equal(await el('eta').isVisible(), false)
    await start()
    await fix(-0.13)
    assert.ok(await el('eta').isVisible(), 'Show estimated arrivals during guidance')
    const summary = () => el('estimate').innerText()
    assert.match(await summary(), /23:55.*00:15.*5 min early/s)
    await check('following')
    await click('estimate')
    assert.match(
      await el('timeline').innerText(),
      /Town Hall.*23:55.*10 min.*Riverside Market.*00:10.*Central Station.*00:15/s,
    )
    await check('times')
    await fix(-0.13, 90)
    assert.ok(await el('eta').isHidden())
    await fix(-0.14)
    assert.ok(await el('eta').isHidden())
    await fix(-0.125)
    assert.match(await summary(), /00:1[23]/)
    await page.evaluate(() => (window.minute = 6))
    await arrive(-0.12)
    assert.match(await el('status').innerText(), /Location stopped/)
    assert.match(await el('turn').innerText(), /Riverside Market/)
    assert.match(await el('distance').innerText(), /Stop 1 of 2/)
    assert.match(await el('left').innerText(), /00:06/)
    assert.match(await el('time').innerText(), /10 min left/)
    assert.match(await summary(), /00:16.*4 min early/s)
    await check('break')
    await click('estimate')
    await check('rest-times')
    await click('estimate')
    assert.ok(await page.locator('#guide-map path.guide-onward').evaluate((p) => p.getTotalLength() > 100))
    await click('fit')
    assert.match(await el('turn').innerText(), /Riverside Market/)
    await page.evaluate(() => {
      window.minute = 12
      document.dispatchEvent(new Event('visibilitychange'))
    })
    assert.match(await el('time').innerText(), /4 min left/)
    assert.match(await summary(), /00:16/)
    await page.evaluate(() => {
      window.minute = 22
      document.dispatchEvent(new Event('visibilitychange'))
    })
    assert.match(await summary(), /00:22.*2 min late/s)
    assert.match(await el('time').innerText(), /stay complete/i)
    await click('continue')
    await el('name').filter({ hasText: 'Riverside Market' }).waitFor()
    assert.equal(await page.evaluate(() => window.watches), 0)
    assert.equal(await el('part').inputValue(), '1')
    assert.equal(await page.locator('#guide-map path.guide-onward').count(), 0)
    assert.ok(await el('eta').isHidden())
    await click('start')
    await page.locator('#consent [value=no]').click()
    assert.equal(await page.evaluate(() => window.watches), 0)
    await start()
    await fix(-0.12)
    assert.match(await summary(), /00:22.*2 min late/s)
    await arrive(-0.11)
    assert.match(await el('distance').innerText(), /Stop 2 of 2/)
    await click('continue')
    await el('name').filter({ hasText: 'Central Station' }).waitFor()
    await start()
    await fix(-0.11)
    assert.match(await summary(), /00:17/)
    await arrive(-0.1)
    assert.ok(await el('continue').isHidden())
    assert.ok(await el('eta').isHidden())
    assert.match(await el('status').innerText(), /arrived/)
    await click('close')
    await page.waitForFunction(() => !document.querySelector('#guide-map').childElementCount)
    assert.equal(await el('timeline').textContent(), '')
    await page.evaluate(() => window.trip(60))
    await start()
    await fix(-0.13)
    assert.match(await summary(), /access/i)
    assert.doesNotMatch(await summary(), /early|late/)
    await arrive(-0.12)
    assert.match(await el('turn').innerText(), /60 metres/)
    assert.match(await el('continue').innerText(), /at the stop/i)
    assert.ok(await el('eta').isHidden())
    await click('continue')
    assert.match(await el('time').innerText(), /10 min left/)
    await click('prev')
    assert.ok(await el('eta').isHidden())
    assert.equal(await page.locator('#guide-map path.guide-onward').count(), 0)
    assert.match(await el('turn').textContent(), /Go east/)
    await click('close')
    await page.waitForFunction(() => !document.querySelector('#guide-map').childElementCount)
    assert.equal(await page.evaluate(() => window.watches), 0)
    assert.deepEqual(errors, [])
    assert.deepEqual(leaks, [])
    await page.context().close()
    console.log(width, 'arrival times, stays, gaps, handovers and location privacy passed')
  }
} finally {
  await browser?.close()
  await preview?.close()
}
