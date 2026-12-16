import { gunzipSync } from 'node:zlib'
import { streetBatch } from '../server/tiles.mjs'
import { checkFollowing } from './follow-map.mjs'
import assert from 'node:assert/strict'
import { pair, startPreview } from './preview.mjs'
import { PbfWriter } from 'pbf'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const server = await startPreview()
const site = server.site
const home = server.site + 'rendezvous/'
// A vector tile with one line in the roads layer.
const tile = new PbfWriter()
tile.writeMessage(3, (_, layer) => {
  layer.writeVarintField(15, 2)
  layer.writeStringField(1, 'roads')
  layer.writeStringField(3, 'kind')
  layer.writeMessage(4, (_, value) => value.writeStringField(1, 'minor_road'))
  layer.writeMessage(2, (_, feature) => {
    feature.writePackedVarint(2, [0, 0])
    feature.writeVarintField(3, 2)
    feature.writePackedVarint(4, [9, 0, 4096, 10, 8192, 0])
  })
})
const street = Buffer.from(tile.finish())
let browser
try {
  browser = await chromium.launch()
  for (const [width, height] of [
    [1280, 840],
    [320, 640],
    [740, 360],
    [390, 820],
  ]) {
    await checkFollowing(browser, site, street, { width, height })
    const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' })
    const page = await context.newPage()
    page.setDefaultTimeout(10000)
    const errors = [],
      requests = []
    const batch = []
    let block,
      fail = false
    page.on('pageerror', (e) => errors.push(e.message))
    await page.route('**/*', async (r) => {
      const req = r.request(),
        url = req.url()
      if ((url.startsWith(site) && !url.startsWith(site + 'rendezvous/')) || url.startsWith('blob:' + site)) return r.continue()
      if (url === home + 'api/tiles') {
        const { tiles } = req.postDataJSON()
        assert.equal(req.method(), 'POST')
        assert.ok(!req.headers().referer && !req.headers().cookie)
        batch.push(...tiles.map((pair) => '15/' + pair.join('/')))
        if (fail) return r.fulfill({ status: 503 })
        const data = await streetBatch(
          { tiles },
          new AbortController().signal,
          async () => new Response(street),
        )
        return r.fulfill({ contentType: 'application/octet-stream', body: gunzipSync(data) })
      }
      requests.push(url)
      if (!url.startsWith(home + 'tiles/islands/') || req.headers().referer || req.headers().cookie) {
        errors.push('Unexpected request ' + url)
        return r.abort()
      }
      if (block) await block
      return r
        .fulfill({ status: fail ? 503 : 200, body: street, contentType: 'application/x-protobuf' })
        .catch(() => {})
    })
    await pair(page)
    await page.goto(site + '#route')
    const click = (id) => page.locator('#' + id).click()
    const consent = (yes = true) => page.locator('#consent [value=' + (yes ? 'yes' : 'no') + ']').click()
    const status = (text) =>
      page.locator('#guide-status').filter({ hasText: text }).waitFor({ timeout: 65000 })
    const open = async (long = false) =>
      page.evaluate(async (long) => {
        const { openJourney } = await import('./journey.js')
        const journey = {
          version: 1,
          name: 'Gallery',
          mode: 'cycle',
          path: [
            [51.51, -0.2],
            [51.51, -0.14],
            [51.51, -0.139],
            [51.51, -0.08],
            long ? [52.4, -1.9] : [51.51, -0.079],
          ],
          steps: ['Set off', 'Turn right', 'Go straight', 'Turn left', 'Arrive'].map((text, index) => ({
            text,
            index,
            minutes: 1,
          })),
        }
        openJourney(journey)
        const maps = await import('./route-map.js')
        return { ...maps.tilePlan(journey), full: maps.fullMap(journey).keys }
      }, long)
    const close = async () => {
      await click('guide-close')
      await page.waitForFunction(() => !document.querySelector('#guide-map').childElementCount)
    }
    const plan = await open()
    assert.equal(plan.zoom, 15)
    assert.ok(await page.locator('#guide-atlas').isVisible())
    const layout = await page.evaluate(() =>
      ['guide-left', 'guide-atlas', 'guide-save'].map((id) => {
        const { left, right } = document.getElementById(id).getBoundingClientRect()
        return [left, right]
      }),
    )
    assert.ok(
      layout[0][1] <= layout[1][0] && layout[1][1] <= layout[2][0] && layout[2][1] <= width,
      JSON.stringify(layout),
    )
    if (process.env.CAPTURE) await page.screenshot({ path: process.env.CAPTURE + '/before' + width + '.png' })
    await click('guide-atlas')
    assert.match(await page.locator('#disclosure').innerText(), new RegExp(plan.keys.length + ' .*tiles'))
    await consent(false)
    assert.deepEqual(requests, [])
    if (width === 1280) {
      fail = true
      await click('guide-atlas')
      await consent()
      await status('Route map unavailable')
      fail = false
      let release
      block = new Promise((resolve) => {
        release = resolve
      })
      await click('guide-atlas')
      const waiting = page.waitForRequest((req) => req.url().startsWith(home + 'tiles/'))
      await consent()
      await waiting
      await click('guide-cancel')
      await status('cancelled')
      release()
      block = null
      await page.unrouteAll({ behavior: 'wait' })
      await close()
      assert.ok(requests.length <= 6)
      assert.deepEqual(errors, [])
      await context.close()
      continue
    }
    await click('guide-atlas')
    await consent()
    await status('Route map ready')
    assert.deepEqual(
      requests.slice().sort(),
      plan.keys.map((key) => home + 'tiles/islands/' + key + '.mvt').sort(),
    )
    const detail = async (zoom) =>
      page.waitForFunction(
        (z) => document.getElementById('guide-overview').dataset.detail === String(z),
        zoom,
      )
    await click('guide-next')
    await detail(15)
    await click('guide-fit')
    await click('guide-next')
    await click('guide-next')
    await detail(15)
    assert.equal(requests.length, plan.keys.length)
    if (width <= 740) {
      await close()
      const long = await open(true)
      await click('guide-atlas')
      const whole = page.locator('#map-full')
      assert.ok(await whole.isVisible(), 'Offer full streets on a long drive')
      assert.ok(await page.locator('#map-compact').isChecked())
      assert.match(await page.locator('#consent').innerText(), /less detail/)
      await whole.check()
      assert.ok(
        await page
          .locator('#consent')
          .evaluate((d) => d.scrollWidth <= d.clientWidth && d.scrollHeight <= d.clientHeight),
        'Options fit without scrolling',
      )
      assert.match(await page.locator('#consent').innerText(), new RegExp(long.full.length + ' map tiles'))
      if (process.env.CAPTURE) await page.screenshot({ path: process.env.CAPTURE + '/full' + width + '.png' })
      await consent(false)
      assert.deepEqual(batch, [])
      await click('guide-atlas')
      assert.ok(await page.locator('#map-compact').isChecked())
      await consent()
      await status('Route map ready')
      await click('guide-next')
      assert.ok(long.zoom < 15)
      await detail(15)
      assert.equal(requests.length, plan.keys.length + long.keys.length)
      const missing = long.full.filter((k) => !long.keys.includes(k))
      await click('guide-atlas')
      assert.match(await page.locator('#disclosure').innerText(), new RegExp(missing.length + ' map tiles'))
      fail = true
      await consent()
      await status('Route map unavailable')
      assert.ok(await page.locator('#guide-atlas').isVisible())
      await detail(15)
      fail = false
      batch.length = 0
      await click('guide-atlas')
      await consent()
      await status('Route map ready')
      assert.deepEqual(batch, missing)
      assert.equal(requests.length, plan.keys.length + long.keys.length)
      assert.ok(await page.locator('#guide-atlas').isHidden())
    }
    if (width === 390) {
      await click('guide-save')
      assert.match(await page.locator('#disclosure').innerText(), /route map/)
      await consent()
      await status('Saved.')
      await close()
      await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated')
      await page.unrouteAll()
      await server.close()
      await page.reload()
      await click('settings')
      await click('open-journey')
      await click('guide-next')
      await detail(15)
      assert.ok(await page.locator('#guide-atlas').isHidden())
      await close()
      await click('settings')
      await click('forget-journey')
      await page.locator('#journey-message').filter({ hasText: 'Deleted' }).waitFor()
      assert.equal(await page.evaluate(async () => Boolean(await caches.match('./saved-journey'))), false)
    }
    assert.deepEqual(errors, [])
    await context.close()
  }
  console.log('Fixed route maps, consent, cancellation, zoom, offline restore and deletion checked')
} finally {
  await browser?.close()
  await server.close()
}
