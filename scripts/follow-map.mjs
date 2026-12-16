import assert from 'node:assert/strict'
import { encodeLine } from './route-fixture.mjs'
import { tilePlan } from '../docs/route-map.js'

// Exercise the real location and reroute controls. The only approved tiles
// are those of the fixed route, even if the device moves during consent.
import { pair } from './preview.mjs'
export async function checkFollowing(browser, site, street, viewport) {
  const page = await browser.newPage({ viewport, reducedMotion: 'reduce' })
  const calls = [],
    errors = [],
    routes = []
  let block,
    fail = false
  const path = [
    [51.51, -0.2],
    [51.51, -0.15],
    [51.51, -0.08],
  ]
  const steps = ['Start', 'Right', 'Arrive'].map((text, index) => ({ text, index, minutes: 1 }))
  const journey = { version: 1, mode: 'drive', name: 'Park', path, steps }
  const home = site + 'rendezvous/'
  const prefix = home + 'tiles/islands/'
  const keys = (p) => tilePlan({ path: p, steps }).keys.map((k) => prefix + k + '.mvt')
  const planned = keys(path)
  const fix = (lat, lon) => page.evaluate((p) => window.fix(...p), [lat, lon])
  const el = (id) => page.locator('#' + id)
  const click = (id) => el(id).click()
  const consent = async (allow = true) => {
    await page.locator('#consent [value=' + (allow ? 'yes' : 'no') + ']').click()
    await el('consent').waitFor({ state: 'hidden' })
  }
  const active = el('guide-streets')
  const start = async () => {
    await click('guide-start')
    await consent()
    await page.waitForFunction(() => !!window.fix)
    await fix(...path[0])
  }
  const reroute = async (lat) => {
    await fix(lat, -0.2)
    await click('guide-reroute')
    await consent()
    await el('guide-status')
      .filter({ hasText: /New route/ })
      .waitFor()
  }
  page.setDefaultTimeout(12000)
  page.on('pageerror', (e) => errors.push(e.message))
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'geolocation', {
      value: {
        watchPosition(fn) {
          window.fix = (latitude, longitude) =>
            fn({ coords: { latitude, longitude, accuracy: 6 }, timestamp: Date.now() })
          return 7
        },
        clearWatch() {
          window.fix = undefined
        },
      },
    })
  })
  await page.route('**/*', async (r) => {
    const req = r.request(),
      url = req.url()
    if ((url.startsWith(site) && !url.startsWith(site + 'rendezvous/')) || url.startsWith('blob:' + site)) return r.continue()
    if (req.headers().referer || req.headers().cookie) errors.push('Unexpected headers')
    if (url === home + 'api/route') {
      const [a, b] = req.postDataJSON().locations
      const pts = [a, { lat: a.lat, lon: b.lon }, b]
      routes.push(pts.map(({ lat, lon }) => [lat, lon]))
      return r.fulfill({
        json: {
          trip: {
            summary: { time: 120, length: 7 },
            legs: [
              {
                shape: encodeLine(pts),
                maneuvers: steps.map(({ text, index }) => ({
                  instruction: text,
                  begin_shape_index: index,
                  time: index === 2 ? 0 : 60,
                })),
              },
            ],
          },
        },
      })
    }
    if (!url.startsWith(prefix) || req.method() !== 'GET' || req.postData()) {
      errors.push(url)
      return r.abort()
    }
    calls.push(url)
    if (block) await block
    await r
      .fulfill({ status: fail ? 503 : 200, body: street, contentType: 'application/x-protobuf' })
      .catch(() => {})
  })
  try {
    await pair(page)
    await page.goto(site + '#route')
    await page.evaluate(async (plan) => (await import('./journey.js')).openJourney(plan), journey)
    await start()
    assert.ok(await active.isVisible(), 'Street map is available during guidance')
    const fits = await page.evaluate(() => {
      const left = document.getElementById('guide-left').getBoundingClientRect()
      const time = document.getElementById('guide-time').getBoundingClientRect()
      const button = document.getElementById('guide-streets').getBoundingClientRect()
      return (
        Math.max(left.right, time.right) <= button.left &&
        button.right <= window.innerWidth &&
        (time.top >= left.bottom - 1 || time.left >= left.right + 3)
      )
    })
    assert.ok(fits, 'Leave space between the remaining distance, time and route map')
    if (process.env.CAPTURE)
      await page.screenshot({ path: process.env.CAPTURE + '/offer' + viewport.width + '.png' })
    await active.click()
    await consent(false)
    assert.deepEqual(calls, [])
    if (viewport.width === 390) {
      let unblock
      block = new Promise((resolve) => {
        unblock = resolve
      })
      await active.click()
      const sending = page.waitForRequest((r) => r.url().startsWith(prefix))
      await consent()
      await sending
      assert.match(await el('guide-label').innerText(), /Your service/i)
      await reroute(51.56)
      unblock()
      block = null
      await active.filter({ hasText: 'New route map' }).waitFor()
      await click('guide-stop')
      assert.ok(await el('guide-atlas').isVisible(), 'A cancelled map cannot become the original map')
      await start()
      calls.length = 0
      routes.length = 0
    }
    await active.click()
    await fix(51.51, -0.145)
    await consent()
    await active.waitFor({ state: 'hidden' })
    assert.match(await el('guide-label').innerText(), /on this device/i)
    assert.deepEqual(calls.slice().sort(), planned.slice().sort())
    const detailed = () =>
      page.waitForFunction(() => document.querySelector('#guide-overview').dataset.detail === '15')
    await detailed()
    await reroute(51.57)
    await active.waitFor()
    assert.equal(calls.length, planned.length)
    const next = keys(routes[0]).filter((key) => !planned.includes(key))
    assert.ok(next.length && next.length < keys(routes[0]).length)
    await active.click()
    assert.match(await el('disclosure').textContent(), /replacement route/)
    assert.match(await el('disclosure').textContent(), new RegExp(next.length + ' map tiles'))
    await consent(false)
    assert.equal(calls.length, planned.length)
    if (viewport.width === 390) {
      fail = true
      await active.click()
      await consent()
      await active.filter({ hasText: /Retry/ }).waitFor()
      fail = false
      assert.ok(await el('guide-stop').isVisible())
      let release
      block = new Promise((resolve) => {
        release = resolve
      })
      await active.click()
      const loading = page.waitForRequest((r) => r.url().startsWith(prefix))
      await consent()
      await loading
      await active.filter({ hasText: /Cancel/ }).click()
      release()
      block = null
      await fix(51.57, -0.19)
      assert.match(await el('guide-status').innerText(), /New route/)
    }
    await active.click()
    const before = calls.length
    await consent()
    await active.waitFor({ state: 'hidden' })
    await detailed()
    assert.deepEqual(calls.slice(before).sort(), next.slice().sort())
    if (process.env.CAPTURE)
      await page.screenshot({ path: process.env.CAPTURE + '/replacement' + viewport.width + '.png' })
    await click('guide-fit')
    await click('guide-centre')
    await fix(51.57, -0.135)
    await detailed()
    assert.equal(calls.length, before + next.length)
    await click('guide-stop')
    assert.ok(await active.isHidden())
    assert.ok(await el('guide-atlas').isHidden(), 'The original map is still loaded')
    await start()
    assert.ok(await active.isHidden())
    await reroute(51.59)
    await active.click()
    const count = calls.length
    await page.evaluate(() => document.querySelector('#guide-stop').click())
    await el('consent').waitFor({ state: 'hidden' })
    assert.equal(calls.length, count)
    await start()
    await reroute(51.62)
    await active.click()
    let unblock
    block = new Promise((resolve) => {
      unblock = resolve
    })
    const sending = page.waitForRequest((r) => r.url().startsWith(prefix))
    await consent()
    await sending
    await click('guide-stop')
    unblock()
    block = null
    await start()
    assert.ok(await active.isHidden())
    await detailed()
    assert.ok(await el('guide-stop').isVisible())
    await click('guide-close')
    if (viewport.width === 320) {
      await page.waitForFunction(() => !document.getElementById('guide-map').childElementCount)
      await page.evaluate(async (plan) => {
        document.getElementById('streets').value = 'https://example.invalid/map.json'
        ;(await import('./journey.js')).openJourney(plan)
      }, journey)
      await start()
      assert.ok(await active.isHidden(), 'Custom map services must not cause automatic fallback')
      await reroute(51.57)
      assert.ok(await active.isHidden())
      await click('guide-close')
    }
    assert.deepEqual(errors, [])
    console.log(
      viewport.width,
      'fixed detail while following, consent, reuse and temporary reroute maps passed',
    )
  } finally {
    await page.context().close()
  }
}
