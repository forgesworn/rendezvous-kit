// Synthetic Welsh route. No public requests.
import assert from 'node:assert/strict'
import { startPreview } from './preview.mjs'
import { encodeLine } from './route-fixture.mjs'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const server = await startPreview()
const base = 'https://dl.forgesworn.dev/rendezvous/api/'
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
      if (url.startsWith(server.site) && !url.includes('?')) return route.continue()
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
            reports: [report, { ...report, lat: 52 }],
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
                { lat: (a.lat + b.lat) / 2 + (time === 900 ? 0.003 : 0), lon: (a.lon + b.lon) / 2 },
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
        json: body.bypass ? (blocked ? main : other) : { ...main, alternates: [other] },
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
    assert.equal(reads, 0)
    await click('traffic-refresh')
    assert.match(await el('disclosure').innerText(), /whole of Wales/)
    await permit(false)
    assert.equal(reads, 0)
    stale = true
    await click('traffic-refresh')
    await permit()
    await el('traffic-status')
      .filter({ hasText: /unavailable/i })
      .waitFor()
    assert.equal(await page.locator('#traffic-results button').count(), 0)
    stale = false
    await click('traffic-refresh')
    await permit()
    const result = page.locator('#traffic-results button')
    await result.first().waitFor()
    assert.equal(await result.count(), 1)
    assert.match(await result.innerText(), /Nights only/)
    assert.match(await el('traffic-credit').innerText(), /Crown copyright/)
    await shot('alerts')
    await result.click()
    await click('traffic-local')
    assert.equal(requests.length, 3)
    await el('traffic-use').waitFor()
    assert.match(await el('traffic-change').innerText(), /5 min longer/)
    await click('traffic-back')
    assert.equal(reads, 2)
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
    const previewReports = el('traffic-proposal')
    assert.match(await previewReports.innerText(), /1 nearby report\b/)
    assert.match(await previewReports.innerText(), /Nights only/)
    await shot('detour')
    await page.evaluate(() => {
      const now = Date.now
      Date.now = () => now() + 21 * 60000
      document.dispatchEvent(new Event('visibilitychange'))
      Date.now = now
    })
    assert.equal(await result.count(), 0)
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
    await click('add-stop')
    await set('via-1', '51.5, -3.2')
    await click('get-routes')
    await permit()
    await el('start-trip').waitFor()
    await click('road-alerts')
    await el('traffic-leg').selectOption('1')
    await el('traffic-slider').focus()
    await page.keyboard.press('ArrowRight')
    await click('traffic-check')
    await permit()
    await el('traffic-use').waitFor()
    assert.equal(requests.at(-1).locations[0].lon, -3.2)
    await click('traffic-use')
    assert.match(await el('by-drive').innerText(), /25 min/)
    assert.equal(reads, 2)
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
