// Synthetic Welsh route. No public requests.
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
    let stale = false,
      reads = 0,
      blocked = false,
      hold
    const report = {
      lat: 51.501,
      lon: -3.2,
      kind: 'works',
      title: 'M4 : Westbound : Lane closed : Nights only',
      times: '14/12/2026 20:00 – 15/12/2026 06:00',
    }
    page.on('pageerror', (err) => {
      errors.push(err.message)
      console.log(err.message)
    })
    await page.context().route('**/*', async (route) => {
      const req = route.request(),
        url = req.url()
      if ((url.startsWith(server.site) && !url.startsWith(server.site + 'rendezvous/')) && !url.includes('?')) return route.continue()
      if (req.headers().referer) errors.push('unexpected referrer')
      if (url === base.replace('api/', 'traffic/wales-v1.json')) {
        if (req.method() !== 'GET' || req.postData()) errors.push('unexpected traffic input')
        reads++
        if (hold) await hold
        return route.fulfill({
          json: {
            version: 1,
            asOf: Date.now() - (stale ? 21 : 2) * 60000,
            credit: 'Traffic Wales © Crown copyright 2026',
            reports: [
              report,
              { ...report, lat: 52 },
              { ...report, lat: 51.506, title: 'Northbound resurfacing' },
              { ...report, lat: 51.496, title: 'Southbound roadworks' },
            ],
          },
        })
      }
      if (url === base + 'sources_to_targets') {
        const body = req.postDataJSON()
        requests.push(body)
        return route.fulfill({
          json: {
            sources_to_targets: body.sources.map(() => body.targets.map(() => ({ time: 300, distance: 1 }))),
          },
        })
      }
      if (url !== base + 'route') {
        errors.push(url)
        return route.abort()
      }
      const body = req.postDataJSON()
      requests.push(body)
      const [a, b] = body.locations
      const plan = (name, time) => ({
        trip: {
          summary: {
            time,
            length: time === 600 ? 1.4 : 2.5,
            has_toll: time === 600 || blocked,
            has_ferry: false,
            has_highway: false,
          },
          legs: [
            {
              shape: encodeLine([
                a,
                {
                  lat:
                    (a.lat + b.lat) / 2 +
                    (time === 900 ? 0.003 : time === 1200 ? -0.003 : time === 1500 ? 0.007 : 0),
                  lon: (a.lon + b.lon) / 2,
                },
                b,
              ]),
              maneuvers: [
                {
                  instruction: 'Follow ' + name,
                  toll: time === 600 || blocked,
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
      const main = plan('High Street', 600),
        other = plan('Bridge Road', 900)
      return route.fulfill({
        json: Array.isArray(body.bypass)
          ? body.bypass.length === 3
            ? plan('Third Street', 1500)
            : { ...main, alternates: [plan('South Road', 1200)] }
          : body.bypass
            ? blocked
              ? main
              : other
            : { ...main, alternates: body.costing === 'auto' ? [other, plan('South Road', 1200)] : [other] },
      })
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
    const shot = async (name) => {
      if (process.env.CAPTURE)
        await page.screenshot({ path: process.env.CAPTURE + '/' + name + width + '.png' })
      const fits = await el('traffic').evaluate(
        (dialog) =>
          dialog.scrollWidth <= dialog.clientWidth + 1 && dialog.scrollHeight <= dialog.clientHeight + 1,
      )
      assert.ok(fits, name + ' layout at ' + width)
    }
    await pair(page)
    await page.goto(server.site + '#route')
    await set('from', '51.5, -3.21')
    await set('to', '51.5, -3.19')
    assert.ok(await el('road-alerts').isHidden())
    await click('by-drive')
    await click('get-routes')
    await permit()
    await el('start-trip').waitFor()
    assert.equal(requests.length, 3)
    assert.ok(requests.every((r) => !r.avoid))
    const before = await el('solo-status').innerText()
    await click('road-alerts')
    const options = page.locator('#traffic-choices button')
    const previewReports = el('traffic-proposal')
    assert.equal(await options.count(), 2)
    assert.match(await options.first().innerText(), /Via Bridge Road/)
    assert.match(await options.last().innerText(), /20 min/)
    assert.doesNotMatch(await options.first().innerText(), /report/)
    await options.last().click()
    assert.equal(await el('traffic-use').innerText(), 'Use route')
    assert.match(await el('traffic-change').innerText(), /10 min longer/)
    await click('traffic-use')
    assert.match(await el('by-drive').innerText(), /20 min/)
    assert.equal(await page.locator('#path-list button').count(), 3)
    await click('road-alerts')
    assert.equal(await page.locator('#traffic-map .avoided-area').count(), 0)
    await options.first().click()
    await click('traffic-use')
    assert.match(await el('by-drive').innerText(), /10 min/)
    await click('road-alerts')
    assert.equal(requests.length, 3)
    assert.equal(reads, 0)
    const inView = (id) =>
      el(id).evaluate((button) => {
        const box = button.getBoundingClientRect()
        return box.top >= 0 && box.height >= 44 && box.bottom <= innerHeight
      })
    assert.equal(await el('traffic-browse').count(), 1)
    assert.ok(await inView('traffic-browse'))
    await click('traffic-locate')
    assert.ok(await el('traffic-slider').evaluate((input) => document.activeElement === input))
    await click('traffic-browse')
    assert.match(await el('disclosure').innerText(), /whole of Wales/)
    await permit(false)
    assert.equal(reads, 0)
    stale = true
    await click('traffic-browse')
    await permit()
    await el('traffic-status')
      .filter({ hasText: /unavailable/i })
      .waitFor()
    assert.equal(await page.locator('#traffic-results button').count(), 0)
    stale = false
    await click('traffic-browse')
    await permit()
    const result = page.locator('#traffic-results button')
    await result.first().waitFor()
    assert.equal(await result.count(), 2)
    assert.match(await result.first().innerText(), /Nights only/)
    assert.match(await options.first().innerText(), /2 nearby reports/)
    assert.match(await options.first().innerText(), /1 new/)
    assert.match(await options.last().innerText(), /2 nearby reports/)
    await options.first().click()
    assert.match(await previewReports.innerText(), /Near both drives.*Nights only/s)
    assert.match(await previewReports.innerText(), /Proposed drive only.*Northbound resurfacing/s)
    assert.match(await previewReports.innerText(), /Current drive only.*Southbound roadworks/s)
    const pins = page.locator('#traffic-map .traffic-pin')
    assert.equal(await pins.count(), 3)
    assert.equal(await page.locator('#traffic-map .traffic-current-only').count(), 1)
    await shot('difference')
    const reportCards = previewReports.locator('button')
    assert.equal(await reportCards.count(), 3)
    await reportCards.last().click()
    const ring = page.locator('#traffic-map .traffic-focus')
    assert.equal(await ring.count(), 1)
    await shot('focus')
    await click('traffic-fit')
    assert.equal(await ring.count(), 0)
    await click('traffic-back')
    assert.ok(await options.first().evaluate((b) => document.activeElement === b))
    assert.equal(reads, 2)
    assert.match(await el('traffic-credit').innerText(), /Crown copyright/)
    await shot('alerts')
    await click('traffic-browse')
    assert.ok(await result.first().evaluate((button) => document.activeElement === button))
    assert.equal(reads, 2)
    await result.first().click()
    await click('traffic-clear')
    assert.ok(await el('traffic-check').isDisabled())
    await result.first().click()
    await click('traffic-local')
    assert.ok(await options.first().evaluate((b) => document.activeElement === b))
    await options.first().click()
    assert.equal(await el('traffic-use').innerText(), 'Use detour')
    assert.equal(requests.length, 3)
    await el('traffic-use').waitFor()
    assert.match(await el('traffic-change').innerText(), /5 min longer/)
    await click('traffic-use')
    await click('start-trip')
    assert.equal(await page.locator('#guide-map .avoided-area').count(), 1)
    await click('guide-save')
    assert.match(await el('disclosure').innerText(), /marked area/)
    await permit(false)
    await click('guide-close')
    await click('road-alerts')
    assert.equal(await options.count(), 1)
    await options.first().click()
    await click('traffic-use')
    assert.match(await el('by-drive').innerText(), /20 min/)
    await click('road-alerts')
    assert.equal(await page.locator('#traffic-map .avoided-area').count(), 1)
    await click('traffic-undo')
    assert.match(await el('by-drive').innerText(), /10 min/)
    assert.equal(requests.length, 3)
    await click('road-alerts')
    await click('traffic-browse')
    await permit()
    await result.first().click()
    assert.equal(reads, 3)
    await click('traffic-check')
    assert.match(await el('disclosure').innerText(), /point to avoid/)
    await permit(false)
    assert.equal(requests.length, 3)
    blocked = true
    await click('traffic-check')
    await permit()
    await el('traffic-info')
      .filter({ hasText: /No detour/ })
      .waitFor()
    assert.ok(await el('traffic-use').isHidden())
    assert.deepEqual(Object.keys(requests.at(-1).bypass).sort(), ['lat', 'lon'])
    assert.ok(Math.abs(requests.at(-1).bypass.lat - 51.5) < 0.00001)
    assert.ok(Math.abs(requests.at(-1).bypass.lon + 3.2) < 0.00001)
    blocked = false
    await click('traffic-check')
    await permit()
    await el('traffic-use').waitFor()
    assert.equal(await el('solo-status').innerText(), before)
    assert.match(await el('traffic-change').innerText(), /5 min longer/)
    assert.match(await previewReports.innerText(), /2 nearby reports/)
    assert.match(await previewReports.innerText(), /Nights only/)
    await shot('detour')
    await reportCards.first().click()
    await page.evaluate(() => {
      const now = Date.now
      Date.now = () => now() + 21 * 60000
      document.dispatchEvent(new Event('visibilitychange'))
      Date.now = now
    })
    assert.equal(await result.count(), 0)
    assert.equal(await ring.count(), 0)
    assert.equal(await pins.count(), 0)
    assert.doesNotMatch(await el('traffic-choices').textContent(), /report/)
    assert.doesNotMatch(await el('traffic-detail').textContent(), /report/)
    assert.doesNotMatch(await previewReports.innerText(), /Nights only/)
    assert.match(await previewReports.innerText(), /expired/)

    await click('traffic-use')
    assert.match(await el('by-drive').innerText(), /15 min/)
    assert.match(await el('by-walk').innerText(), /10 min/)
    await click('road-alerts')
    assert.equal(await result.count(), 0)
    await click('traffic-undo')
    assert.match(await el('by-drive').innerText(), /10 min/)
    assert.equal(requests.length, 5)
    const addArea = async (n) => {
      await click('road-alerts')
      assert.equal(await page.locator('#traffic-map .avoided-area').count(), n - 1)
      await el('traffic-slider').evaluate((slider) => {
        slider.value = 500
        slider.dispatchEvent(new Event('input'))
      })
      await click('traffic-check')
      if (n > 1) assert.match(await el('disclosure').innerText(), /previously marked/)
      await permit()
      await el('traffic-use').waitFor()
      if (n > 1) assert.equal(requests.at(-1).bypass.length, n)
      await click('traffic-use')
    }
    await addArea(1)
    await addArea(2)
    assert.match(await el('by-drive').innerText(), /20 min/)
    await addArea(3)
    await click('road-alerts')
    assert.equal(await page.locator('#traffic-map .avoided-area').count(), 3)
    assert.ok(await el('traffic-slider').isDisabled())
    await shot('avoided')
    await click('traffic-undo')
    assert.match(await el('by-drive').innerText(), /20 min/)
    await click('road-alerts')
    assert.equal(await page.locator('#traffic-map .avoided-area').count(), 2)
    await el('traffic-slider').evaluate((slider) => {
      slider.value = 500
      slider.dispatchEvent(new Event('input'))
    })
    assert.ok(await el('traffic-check').isEnabled())
    await page.locator('#traffic-areas button').first().click()
    assert.ok(
      await el('traffic-check').isDisabled(),
      'Inspecting an existing area must clear a provisional pin',
    )
    await click('traffic-remove-1')
    assert.match(await el('by-drive').innerText(), /20 min/)
    await click('road-alerts')
    assert.equal(await page.locator('#traffic-map .avoided-area').count(), 1)
    await click('traffic-close')
    if (width === 390) {
      await click('find-stop')
      await el('along-hit-0').waitFor()
      const preserved = requests.at(-1).bypass[1]
      await click('along-compare')
      assert.match(await el('disclosure').innerText(), /ignore marked areas/)
      await permit()
      await el('along-hit-0').filter({ hasText: /min/ }).waitFor()
      assert.ok(requests.at(-1).sources)
      assert.equal(requests.at(-1).bypass, undefined)
      await click('along-route')
      assert.match(await el('disclosure').innerText(), /marked areas/)
      const beforeCheck = requests.length
      await permit()
      await el('along-info')
        .filter({ hasText: /Green shows|could not/i })
        .waitFor()
      const checked = requests.slice(beforeCheck)
      assert.ok(checked.length >= 5)
      for (const request of checked)
        assert.deepEqual(request.bypass, request.costing === 'auto' ? preserved : undefined)
      await click('along-close')
    }
    await click('add-stop')
    await set('via-1', '51.5, -3.2')
    await click('get-routes')
    await permit()
    await el('start-trip').waitFor()
    await click('road-alerts')
    await click('traffic-browse')
    await permit()
    await result.first().waitFor()
    const legNames = await page.locator('#traffic-leg option').allTextContents()
    assert.equal(legNames.length, 2)
    assert.ok(legNames.every((name) => /2 reports/.test(name)))
    await click('traffic-next-leg')
    assert.equal(await el('traffic-leg').inputValue(), '1')
    assert.equal(reads, 4)
    await shot('legs')
    await el('traffic-slider').focus()
    await page.keyboard.press('ArrowRight')
    await click('traffic-check')
    await permit()
    await el('traffic-use').waitFor()
    assert.equal(requests.at(-1).locations[0].lon, -3.2)
    await click('traffic-use')
    assert.match(await el('by-drive').innerText(), /25 min/)
    await click('drive-options')
    await click('avoid-motorways')
    await click('drive-check')
    assert.match(await el('disclosure').innerText(), /marked area/)
    await permit()
    await el('drive-use').waitFor()
    assert.equal(requests.at(-2).bypass, undefined)
    assert.deepEqual(requests.at(-1).bypass, requests.at(-3).bypass)
    await click('drive-use')
    await click('part-open-2')
    assert.equal(await page.locator('#guide-map .avoided-area').count(), 1)
    await click('guide-close')
    assert.equal(reads, 4)
    await click('road-alerts')
    await el('traffic-slider').focus()
    await page.keyboard.press('Home')
    assert.ok(await el('traffic-check').isDisabled())
    await click('traffic-close')
    await el('traffic').waitFor({ state: 'hidden' })
    await click('road-alerts')
    await click('traffic-map')
    assert.ok(await el('traffic-check').isEnabled())
    let release
    hold = new Promise((resolve) => {
      release = resolve
    })
    await click('traffic-refresh')
    const waiting = page.waitForRequest((req) => req.url().endsWith('/traffic/wales-v1.json'))
    await permit()
    await waiting
    const disabled = await el('traffic-check').isDisabled()
    await click('traffic-close')
    release()
    assert.ok(disabled, 'Do not race an alert download with detour preview')
    assert.equal(await el('traffic-choices').textContent(), '')
    assert.equal(await el('traffic-proposal').textContent(), '')
    await click('road-alerts')
    assert.equal(await result.count(), 0)
    await click('traffic-close')
    assert.deepEqual(errors, [])
    await page.context().close()
    console.log(width, 'traffic consent, local and remote detours, undo, stops and cleanup passed')
  }
} finally {
  await browser.close()
  await server.close()
}
