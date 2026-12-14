// Simulate a restored journey and fixes. Never send a route or search string.
import assert from 'node:assert/strict'
import { startPreview } from './preview.mjs'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const server = process.env.SITE_URL ? null : await startPreview()
const base = process.env.SITE_URL || server.site
const browser = await chromium.launch()
try {
  for (const [width, height] of [
    [390, 844],
    [320, 640],
    [740, 360],
    [1280, 850],
  ]) {
    const page = await browser.newPage({
      viewport: { width, height },
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    })
    const errors = [],
      contacts = []
    page.on('pageerror', (e) => {
      console.error(e.message)
      errors.push(e.message)
    })
    page.setDefaultTimeout(16000)
    page.setDefaultNavigationTimeout(60000)
    await page.context().route('**/*', (r) => {
      const url = r.request().url()
      if ((url.startsWith(base) && !url.includes('?') && !url.includes('/api/')) || url.startsWith('blob:'))
        return r.continue()
      contacts.push(url)
      return r.abort()
    })
    await page.addInitScript(() => {
      window.watches = 0
      Object.defineProperty(navigator, 'geolocation', {
        value: {
          watchPosition(cb) {
            window.fix = (longitude, accuracy, age = 0) =>
              cb({ coords: { latitude: 51.513, longitude, accuracy }, timestamp: Date.now() - age })
            window.watches++
            return 8
          },
          clearWatch() {
            window.watches--
          },
        },
      })
    })
    const el = (id) => page.locator('#' + id),
      click = (id) => el(id).click()
    const shot = async (name) => {
      if (process.env.CAPTURE)
        await page.screenshot({ path: process.env.CAPTURE + '/' + name + width + '.png' })
    }
    await page.goto(base + '#planner')
    await page.locator('#planner:not([inert])').waitFor()
    await page.evaluate(async () => {
      const { openJourney } = await import('./journey.js')
      const { packJourney, unpackJourney } = await import('./route-map.js')
      const journey = {
        version: 1,
        mode: 'drive',
        name: 'Market Square',
        path: [
          [51.513, -0.13],
          [51.513, -0.126],
          [51.5133, -0.1257],
          [51.5135, -0.1258],
          [51.5137, -0.126],
          [51.514, -0.126],
          [51.517, -0.126],
        ],
        laneGuidance: [
          {
            index: 1,
            lanes: [
              { directions: ['left'], active: false },
              { directions: ['straight', 'right'], active: true, selected: 'straight' },
              { directions: ['straight'], active: false, selected: 'straight' },
            ],
          },
          {
            index: 2,
            lanes: [
              { directions: ['left'], active: false },
              { directions: ['slight right'], active: true, selected: 'slight right' },
            ],
          },
          {
            index: 5,
            lanes: Array.from({ length: 12 }, (_, i) =>
              i === 0
                ? { directions: ['left'], active: true, selected: 'left' }
                : { directions: ['straight'], active: false },
            ),
          },
        ],
        steps: [
          { index: 0, type: 1, text: 'Head east on Market Road.', minutes: 1 },
          {
            index: 1,
            type: 26,
            roundaboutExit: 3,
            text: 'At the roundabout take the third exit.',
            minutes: 0.2,
          },
          {
            index: 4,
            type: 27,
            sign: { exitNumbers: ['6A'], branches: ['A40'], towards: ['Central Station', 'Café Square'] },
            text: 'Leave the roundabout onto the A40.',
            minutes: 1,
          },
          { index: 5, type: 15, text: 'Turn left onto Church Road.', minutes: 1 },
        ],
      }
      for (let n = 1; n <= 24; n++) {
        journey.steps.push({ index: n + 5, type: 8, text: 'Continue along road ' + n + '.', minutes: 13.9 })
        journey.path.push([51.517 + n / 6, -0.126])
      }
      journey.steps.push({
        index: journey.path.length - 1,
        type: 4,
        text: 'Arrive at Market Square.',
        minutes: 0,
      })
      const saved = await unpackJourney(packJourney(journey))
      openJourney(saved.journey)
    })
    await el('guide-steps').waitFor()
    assert.equal(await el('guide-time').textContent(), 'About 5 h 37 min')
    await shot('duration')
    assert.ok(
      await el('guide-time').evaluate((time) => {
        const line = time.closest('.guide-line')
        const button = document.querySelector('#guide-atlas').getBoundingClientRect()
        return (
          line.scrollWidth <= line.clientWidth + 1 &&
          time.getBoundingClientRect().right <= button.left &&
          time.offsetHeight <= parseFloat(getComputedStyle(time).fontSize) * 1.6
        )
      }),
      'The long duration stays together beside both map controls at ' + width,
    )
    await page.context().setOffline(true)
    await click('guide-steps')
    const rows = page.locator('.turn-item')
    assert.equal(await rows.count(), 20)
    assert.match(await rows.nth(14).locator('.turn-meta').textContent(), /2 h 22 min/)
    assert.match(await el('turns-count').innerText(), /1–20 of 29/)
    await shot('list')
    assert.ok(
      await el('turns-list').evaluate(
        (d) => d.scrollWidth <= d.clientWidth + 1 && d.scrollHeight <= d.clientHeight + 1,
      ),
    )
    await click('turns-more')
    assert.equal(await rows.count(), 9)
    await click('turns-prev')
    const strip = el('guide-lanes')
    assert.ok(await el('turns-lanes').isVisible())
    await click('turns-lanes')
    assert.equal(await rows.count(), 3)
    assert.match(await rows.first().innerText(), /Diagram 1/)
    assert.equal(await rows.first().locator('.lane-preferred').count(), 1)
    assert.equal(await rows.first().locator('.lane-valid').count(), 1)
    await shot('lanes')
    await el('turns-query').fill('church')
    assert.equal(await rows.count(), 1)
    await rows.first().click()
    assert.equal(await strip.locator('svg').count(), 12)
    assert.ok(await strip.evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
    assert.ok(
      await el('guide').evaluate((e) => e.scrollWidth <= e.clientWidth + 1),
      'whole dialog at ' + width,
    )
    await shot('many')
    await click('guide-steps')
    await click('turns-lanes')
    await rows.nth(1).click()
    assert.match(await el('guide-distance').innerText(), /Diagram 2 of 3/)
    assert.ok(await el('guide-detail').isVisible())
    assert.equal(await strip.locator('svg').count(), 2)
    assert.match(await strip.locator('[role=img]').getAttribute('aria-label'), /slight right/)
    await shot('between')
    await click('guide-next')
    assert.match(await el('guide-turn').innerText(), /Leave the roundabout/)
    assert.ok(await strip.isHidden())
    await click('guide-steps')
    await click('turns-junctions')
    assert.equal(await rows.count(), 2)
    await el('turns-query').fill('nonexistent road')
    assert.equal(await rows.count(), 0)
    await el('turns-query').fill('6a cafe')
    assert.equal(await rows.count(), 1)
    assert.match(await rows.first().innerText(), /Central Station/)
    await rows.first().click()
    await el('turns-list').waitFor({ state: 'hidden' })
    assert.match(await el('guide-turn').innerText(), /Leave the roundabout/)
    assert.match(await el('guide-signs').innerText(), /6A/)
    assert.equal(await el('guide-symbol').locator('svg').count(), 1)
    await shot('exit')
    assert.ok(
      await el('guide-banner').evaluate(
        (b) => b.scrollWidth <= b.clientWidth + 1 && b.scrollHeight <= b.clientHeight + 1,
      ),
      'banner at ' + width,
    )
    await click('guide-prev')
    assert.equal(await page.locator('#guide-symbol .turn-count').innerText(), '3')
    assert.equal(await el('guide-signs').innerText(), '')
    await shot('circle')
    assert.equal(await strip.locator('svg').count(), 3)
    await click('guide-steps')
    assert.equal(await el('turns-query').inputValue(), '')
    assert.match(await page.locator('.turn-item[aria-current]').innerText(), /3rd exit/)
    await click('turns-close')
    assert.equal(await page.evaluate(() => window.watches), 0)
    await click('guide-start')
    await page.locator('#consent [value=yes]').click()
    await page.waitForFunction(() => window.watches === 1)
    assert.ok(await el('guide-steps').isHidden())
    assert.ok(await strip.isHidden())
    await page.evaluate(() => window.fix(-0.128, 6))
    assert.equal(await strip.locator('svg').count(), 3)
    assert.match(await strip.innerText(), /In 138 m/)
    assert.equal(await el('guide-time').innerText(), 'About 5 h 37 min')
    await shot('following')
    await page.evaluate(() => window.fix(-0.128, 6, 6000))
    assert.ok(await strip.isHidden(), 'stale location')
    await page.evaluate(() => window.fix(-0.128, 6, 4500))
    await strip.waitFor({ state: 'hidden', timeout: 2500 })
    await page.evaluate(() => window.fix(-0.128, 6))
    assert.ok(await strip.isVisible())
    assert.equal(await page.locator('#guide-symbol .turn-count').innerText(), '3')
    await page.evaluate(() => window.fix(-0.128, 120))
    assert.equal(await el('guide-symbol').innerHTML(), '')
    assert.ok(await strip.isHidden())
    await page.evaluate(() => window.fix(-0.128, 6))
    assert.equal(await page.locator('#guide-symbol .turn-count').innerText(), '3')
    await click('guide-stop')
    await click('guide-steps')
    await el('turns-query').fill('24')
    await rows.first().click()
    assert.match(await el('guide-turn').innerText(), /road 24/)
    await click('guide-close')
    await page.waitForFunction(() => !document.getElementById('guide-map').childElementCount)
    assert.equal(await el('turns-query').inputValue(), '')
    assert.equal(await rows.count(), 0)
    assert.equal(await strip.innerHTML(), '')
    assert.equal(await page.evaluate(() => window.watches), 0)
    assert.deepEqual(errors, [])
    assert.deepEqual(contacts, [])
    await page.context().close()
    console.log(
      width,
      'offline route list, search, signposts, turn preview, location states and cleanup passed',
    )
  }
} finally {
  await browser.close()
  await server?.close()
}
