// Observe text actually painted from the shared local overview and a local PMTiles file.
import assert from 'node:assert/strict'
import { pair, startPreview } from './preview.mjs'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const server = await startPreview()
const site = server.site
let browser
try {
  browser = await chromium.launch()
  for (const width of [1280, 390, 320]) {
    const page = await browser.newPage({
      viewport: { width, height: 800 },
      hasTouch: width < 500,
      reducedMotion: 'reduce',
    })
    const outside = [],
      errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('request', (r) => {
      if (r.url().startsWith('http') && (!(r.url().startsWith(site) && !r.url().startsWith(site + 'rendezvous/')) || /\/(api|tiles|postal)\//.test(r.url())))
        outside.push(r.url())
    })
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'geolocation', {
        value: {
          watchPosition(fn) {
            window.fix = () =>
              fn({ coords: { latitude: 53.9925, longitude: -1.54, accuracy: 5 }, timestamp: Date.now() })
            return 1
          },
          clearWatch() {
            window.fix = undefined
          },
        },
      })
      const paint = CanvasRenderingContext2D.prototype.fillText
      window.names = []
      CanvasRenderingContext2D.prototype.fillText = function (text, ...rest) {
        if (['overview', 'guide-overview'].includes(this.canvas.id)) {
          const { a, b } = this.getTransform()
          window.names.push({ id: this.canvas.id, text, angle: Math.atan2(b, a) })
        }
        return paint.call(this, text, ...rest)
      }
    })
    await pair(page)
    await page.goto(site + '#planner')
    await page.locator('#planner:not([inert])').waitFor()
    const shot = async (id) => {
      if (process.env.CAPTURE)
        await page.screenshot({ path: process.env.CAPTURE + '/' + id + width + '.png' })
    }
    await page.evaluate(async () => {
      const { region } = await import('./maps.js')
      await region
      await document.fonts.ready
      window._map.setView([51.51882, -0.12624], 15.5, { animate: false })
    })
    if (width === 320) {
      await page.evaluate(() => document.querySelector('#night').click())
      await page.locator('#night[aria-pressed=true]').waitFor({ state: 'attached' })
    }
    await page.locator('#map').scrollIntoViewIfNeeded()
    await page.waitForFunction(() => window.names.some((n) => n.id === 'overview'), null, { timeout: 4500 })
    await shot('city')
    const city = await page.evaluate(() => [...new Set(window.names.map((n) => n.text))])
    assert.ok(city.length > 1, city.join())
    await page.evaluate(async () => {
      const { openJourney } = await import('./journey.js')
      const { openArea } = await import('./map/archive.js')
      const vectors = await import('./map/vector.js')
      const area = await openArea(await (await fetch('./map/harrogate.pmtiles')).blob(), vectors)
      window.names = []
      openJourney(
        {
          name: 'Town centre',
          mode: 'walk',
          version: 1,
          path: [
            [53.992, -1.543],
            [53.9925, -1.54],
            [53.993, -1.537],
          ],
          steps: [
            { index: 0, street: 'Walking route', text: 'Walk east.', minutes: 6 },
            { index: 2, text: 'Finish.', minutes: 0 },
          ],
        },
        area,
      )
    })
    await page.locator('#guide-overview[data-detail="15"]').waitFor({ timeout: 12000 })
    await page.waitForFunction(
      () => window.names.some((n) => n.id === 'guide-overview' && Math.abs(n.angle) > 0.01),
      null,
      { timeout: 5000 },
    )
    await shot('guide')
    const streets = await page.evaluate(() => window.names.filter((n) => n.id === 'guide-overview'))
    assert.ok(streets.every((n) => Math.abs(n.angle) <= Math.PI / 2 + 1e-6))
    assert.ok(streets.some((n) => /Road|Street|Parade|Way|Place|Avenue|Square|Station|Terrace/.test(n.text)))
    await page.locator('#guide-start').click()
    await page.locator('#consent [value=yes]').click()
    await page.waitForFunction(() => window.fix !== undefined)
    await page.evaluate(() => {
      window.names = []
      window.fix()
    })
    await page.waitForFunction(() =>
      window.names.some((n) => n.id === 'guide-overview' && Math.abs(n.angle) > 0.01),
    )
    const turned = await page.evaluate(() => window.names.filter((n) => n.id === 'guide-overview'))
    assert.ok(turned.every((n) => Math.abs(n.angle) <= Math.PI / 2 + 1e-6))
    const north = await page
      .locator('#guide-compass svg')
      .evaluate((s) => new DOMMatrix(getComputedStyle(s).transform).b)
    assert.ok(north < -0.93 && north > -0.99, String(north))
    await shot('tilt')
    await page.locator('#guide-close').click()
    await page.locator('#guide').waitFor({ state: 'hidden' })
    await page.evaluate(() => {
      window.names = []
      window._map.setView([51.51882, -0.12624], 9, { animate: false })
    })
    await page.waitForFunction(() => window.names.some((n) => /^[MA][0-9]{1,4}$/.test(n.text)), null, {
      timeout: 4500,
    })
    await shot('roads')
    const centre = () =>
      page.evaluate(() => window._map.setView([51.51882, -0.12624], 15.5, { animate: false }).getZoom())
    const museum = page.getByRole('button', { name: 'Pin British Museum', exact: true })
    await centre()
    await museum.waitFor({ timeout: 3500 })
    if (width < 500) await museum.tap()
    else await museum.click()
    await page.locator('#people .traveller').waitFor()
    assert.match(await page.locator('#people').innerText(), /British Museum/)
    await page.locator('#direct').click()
    await centre()
    await museum.press('Enter')
    assert.equal(await page.locator('#from').inputValue(), 'British Museum')
    const marker = await page.evaluate(() => {
      let position
      window._map.eachLayer((l) => {
        if (l.getElement?.()?.classList.contains('solo-pin')) position = l.getLatLng()
      })
      return position
    })
    assert.ok(
      Math.abs(marker.lat - 51.51932) < 0.00002 && Math.abs(marker.lng + 0.12671) < 0.00002,
      'Use the landmark pin, not the text position',
    )
    await page.evaluate(() => window._map.setView([51.5, -0.13], 9, { animate: false }).getZoom())
    await museum.waitFor({ state: 'hidden' })
    assert.deepEqual(errors, [])
    assert.deepEqual(outside, [])
    console.log(
      width,
      'Local map, upright street labels, road numbers and no remote requests',
      city.length,
      'city names,',
      new Set(streets.map((n) => n.text)).size,
      'detail names',
    )
    await page.close()
  }
} finally {
  await browser?.close()
  await server?.close()
}
