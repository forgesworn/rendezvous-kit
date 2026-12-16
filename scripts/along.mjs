// Local geometry, fixed venue directory, mock timed routes. Exercise the actual worker.
import assert from 'node:assert/strict'
import { pair, startPreview } from './preview.mjs'
import { encodeLine } from './route-fixture.mjs'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const server = await startPreview()
const base = server.site + 'rendezvous/api/'
const browser = await chromium.launch()
try {
  for (const [width, height] of [
    [390, 844],
    [320, 640],
    [740, 360],
    [1280, 840],
  ]) {
    const page = await browser.newPage({
      viewport: { width, height },
      timezoneId: 'Europe/London',
      reducedMotion: 'reduce',
    })
    page.setDefaultTimeout(17000)
    const errors = [],
      requests = []
    let offline = false,
      gate
    page.on('pageerror', (err) => {
      errors.push(err.message)
      console.log(err.message)
    })
    await page.context().route('**/*', async (route) => {
      const req = route.request(),
        url = req.url()
      if ((url.startsWith(server.site) && !url.startsWith(server.site + 'rendezvous/')) && !url.includes('?')) return route.continue()
      if (![base + 'sources_to_targets', base + 'route'].includes(url)) {
        errors.push(url)
        return route.abort()
      }
      const body = req.postDataJSON()
      requests.push(body)
      if (req.headers().referer) errors.push('unexpected referrer')
      for (const p of body.locations ?? [...body.sources, ...body.targets])
        if (Object.keys(p).sort().join(',') !== 'lat,lon') errors.push('unexpected point fields')
      if (offline) return route.abort()
      if (gate) await gate
      if (body.sources) {
        const n = body.sources.length
        return route.fulfill({
          json: {
            sources_to_targets: body.sources.map((_, i) =>
              body.targets.map((_, j) => ({
                time:
                  i === 0 && j === n - 1 ? 600 : i === 1 && j === n - 1 ? null : i === 0 ? 240 + j * 60 : 420,
                distance: 1,
              })),
            ),
          },
        })
      }
      const [a, b] = body.locations
      const plan = (name, time) => ({
        trip: {
          summary: { time, length: 1.4 },
          legs: [
            {
              shape: encodeLine([
                a,
                { lat: (a.lat + b.lat) / 2 + (time === 480 ? 0.0003 : 0), lon: (a.lon + b.lon) / 2 },
                b,
              ]),
              maneuvers: [
                {
                  instruction: 'Follow ' + name,
                  street_names: [name],
                  begin_shape_index: 0,
                  time,
                  length: 1.4,
                },
                { instruction: 'Arrive', time: 0, begin_shape_index: 2 },
              ],
            },
          ],
        },
      })
      return route.fulfill({ json: { ...plan('High Street', 600), alternates: [plan('Bridge Road', 480)] } })
    })
    const el = (id) => page.locator('#' + id),
      click = (id) => el(id).click()
    const permit = (yes = true) => page.locator('#consent [value=' + (yes ? 'yes' : 'no') + ']').click()
    const set = async (id, text) => {
      await el(id).fill(text)
      await page
        .locator('#' + id + '-list button')
        .first()
        .click()
    }
    const shots = async (name) => {
      if (process.env.CAPTURE)
        await page.screenshot({ path: process.env.CAPTURE + '/' + name + width + '.png' })
      const fits = await page.evaluate(() => {
        const dialog = document.getElementById('along')
        const buttons = dialog.querySelectorAll('footer button:not([hidden])')
        return (
          dialog.scrollWidth <= dialog.clientWidth + 1 &&
          dialog.scrollHeight <= dialog.clientHeight + 1 &&
          document.querySelector('#along-map').clientHeight >= 120 &&
          [...buttons].every(
            (b) =>
              b.getBoundingClientRect().bottom <= innerHeight + 1 &&
              b.getBoundingClientRect().right <= innerWidth + 1,
          )
        )
      })
      assert.ok(fits, name + ' layout at ' + width)
    }
    await pair(page)
    await page.goto(server.site + '#route')
    await set('from', '51.51882, -0.12624')
    await set('to', '51.50713, -0.09988')
    assert.equal(await el('find-stop').count(), 1)
    assert.ok(await el('find-stop').isHidden())
    await el('solo-time').fill('2026-12-16T17:00')
    await el('solo-time').dispatchEvent('change')
    await click('get-routes')
    await permit()
    await click('find-stop')
    await el('along-hit-3').waitFor()
    assert.equal(requests.length, 3)
    assert.equal(await page.locator('#along-map .along-dot').count(), 4)
    await shots('list')
    const first = await el('along-hit-0').innerText()
    if (width === 390) await page.context().setOffline(true)
    await click('along-next')
    assert.notEqual(await el('along-hit-0').innerText(), first)
    await click('along-prev')
    await el('along-query').fill('no-such-coffee-xzq')
    await el('along-info')
      .filter({ hasText: /No places/ })
      .waitFor()
    assert.ok(await el('along-route').isDisabled())
    await el('along-query').fill('')
    await el('along-hit-3').waitFor()
    await el('along-section').selectOption('2')
    await el('along-hit-3').waitFor()
    if (width === 390) await page.context().setOffline(false)
    await click('along-compare')
    await permit(false)
    assert.equal(requests.length, 3)
    await click('along-compare')
    await permit()
    await el('along-hit-1')
      .filter({ hasText: /\+2 min/ })
      .waitFor()
    assert.match(await el('along-hit-0').innerText(), /Unknown/)
    assert.equal(requests[3].sources.length, 5)
    assert.equal(requests[3].targets.length, 5)
    assert.equal(requests[3].costing, 'pedestrian')
    await click('along-next')
    await click('along-prev')
    assert.match(await el('along-hit-1').innerText(), /\+2 min/, 'Keep checked times for this page')
    assert.equal(requests.length, 4)
    const line = await page.locator('#along-map path[stroke="#137356"]').first().elementHandle()
    await click('along-hit-1')
    assert.ok(await line.evaluate((e) => e.isConnected), 'Keep the selected polyline when zooming')
    const name = await el('along-hit-1').locator('strong').innerText()
    await shots('costs')
    await click('along-route')
    await permit(false)
    assert.equal(requests.length, 4)
    if (width === 390) {
      let release
      gate = new Promise((r) => {
        release = r
      })
      await click('along-route')
      await permit()
      await el('along-cancel').waitFor()
      await click('along-cancel')
      release()
      gate = undefined
      assert.match(await el('along-info').innerText(), /cancelled/)
      assert.ok(await el('along-apply').isHidden())
      offline = true
      await click('along-route')
      await permit()
      await el('along-info')
        .filter({ hasText: /Could not/ })
        .waitFor()
      assert.ok(await el('along-apply').isHidden())
      offline = false
    }
    const before = requests.length
    await click('along-route')
    await permit()
    await el('along-apply').waitFor()
    assert.equal(requests.length, before + 6)
    await el('along-stay').selectOption('15')
    assert.match(await el('along-review').innerText(), /25 min/)
    assert.match(await el('along-review').innerText(), /16:35.*16:50/s)
    assert.match(await el('along-detail').innerText(), /16:25/)
    await shots('preview')
    await click('along-back')
    assert.ok(await el('along-hit-1').isVisible())
    await click('along-route')
    await el('along-apply').waitFor()
    assert.equal(requests.length, before + 6, 'reuse the preview')
    await el('along-stay').selectOption('15')
    await click('along-apply')
    await el('along').waitFor({ state: 'hidden' })
    assert.equal(await el('via-1').inputValue(), name)
    assert.equal(await el('stay-1').inputValue(), '15')
    assert.match(await el('by-walk').textContent(), /35 min/)
    assert.equal(await page.locator('#road-legs li').count(), 2)
    await click('by-cycle')
    await el('part-route-1').selectOption('1')
    assert.match(await el('by-cycle').textContent(), /33 min/)
    await click('find-stop')
    await el('along-leg').selectOption('1')
    await el('along-hit-0').waitFor()
    await click('along-route')
    await permit()
    await click('along-apply')
    await el('along').waitFor({ state: 'hidden' })
    assert.equal(await el('via-1').inputValue(), name)
    assert.equal(await el('part-route-1').inputValue(), '1')
    assert.equal(await el('stay-1').inputValue(), '15')
    assert.match(await el('by-cycle').textContent(), /43 min/)
    await click('start-trip')
    assert.equal(await page.locator('#guide-part option').count(), 3)
    await click('guide-close')
    await click('find-stop')
    await el('along-hit-0').waitFor()
    await click('along-close')
    await el('along').waitFor({ state: 'hidden' })
    await page.waitForFunction(() => !document.getElementById('along-map').childElementCount)
    assert.equal(await el('via-1').inputValue(), name)
    assert.deepEqual(errors, [])
    await page.context().close()
    console.log(
      width,
      'local route search, privacy, detours, preview, stays, route choices and insertion passed',
    )
  }
} finally {
  await browser.close()
  await server.close()
}
