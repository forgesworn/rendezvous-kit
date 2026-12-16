// Mocked gateway. A toll-free alternate takes longer and must be accepted explicitly.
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
    let blocked = false,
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
      return route.fulfill({ json: { ...plan('High Street', 600), alternates: [plan('Bridge Road', 900)] } })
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
      const fits = await el('drive-prefs').evaluate(
        (dialog) =>
          dialog.scrollWidth <= dialog.clientWidth + 1 && dialog.scrollHeight <= dialog.clientHeight + 1,
      )
      assert.ok(fits, name + ' layout at ' + width)
    }
    await pair(page)
    await page.goto(server.site + '#route')
    await set('from', '51.51882, -0.12624')
    await set('to', '51.50713, -0.09988')
    assert.ok(await el('drive-options').isHidden())
    await click('by-drive')
    await click('get-routes')
    await permit()
    await el('start-trip').waitFor()
    assert.equal(requests.length, 3)
    assert.ok(requests.every((r) => !r.avoid))
    const before = await el('solo-status').innerText()
    assert.match(before, /toll/)
    await click('drive-options')
    assert.ok(await el('drive-check').isDisabled())
    await click('avoid-tolls')
    await shot('options')
    await click('drive-check')
    assert.match(await el('disclosure').innerText(), /avoid tolls/)
    await permit(false)
    assert.equal(requests.length, 3)
    blocked = true
    const check = async () => {
      await click('drive-check')
      await permit()
    }
    await check()
    await el('drive-info')
      .filter({ hasText: /No matching/ })
      .waitFor()
    assert.ok(await el('drive-use').isHidden())
    assert.equal(await el('solo-status').innerText(), before)
    blocked = false
    await check()
    await el('drive-use').waitFor()
    assert.match(await el('drive-change').innerText(), /5 min longer/)
    assert.equal(await el('solo-status').innerText(), before)
    assert.deepEqual(requests.at(-1).avoid, ['tolls'])
    assert.equal(requests.length, 5)
    await shot('preview')
    await click('drive-back')
    await click('avoid-motorways')
    await click('avoid-ferries')
    await check()
    await click('drive-use')
    assert.equal(requests.length, 6)
    const all = ['tolls', 'motorways', 'ferries']
    assert.deepEqual(requests.at(-1).avoid, all)
    assert.match(await el('drive-label').innerText(), /tolls, motorways, ferries/)
    assert.doesNotMatch(await el('solo-status').innerText(), /toll/)
    assert.match(await el('by-drive').innerText(), /15 min/)
    assert.match(await el('by-walk').innerText(), /10 min/)
    await click('add-stop')
    await set('via-1', '51.514, -0.115')
    await click('get-routes')
    assert.match(await el('disclosure').innerText(), /avoid tolls, motorways, ferries/)
    await permit()
    await el('start-trip').waitFor()
    assert.equal(requests.length, 12)
    for (const request of requests.slice(-6))
      assert.deepEqual(request.avoid, request.costing === 'auto' ? all : undefined)
    await click('drive-options')
    await click('avoid-tolls')
    await check()
    await el('drive-use').waitFor()
    assert.equal(requests.length, 14)
    assert.match(await el('drive-new').innerText(), /20 min/)
    await click('drive-close')
    assert.match(await el('by-drive').innerText(), /30 min/)
    if (width === 390) {
      await click('find-stop')
      await el('along-hit-1').waitFor()
      await click('along-compare')
      assert.match(await el('disclosure').innerText(), /avoid tolls, motorways, ferries/)
      await permit()
      await el('along-hit-1').filter({ hasText: /min/ }).waitFor()
      assert.deepEqual(requests.at(-1).avoid, all)
      assert.equal(requests.at(-1).costing, 'auto')
      await click('along-hit-1')
      await click('along-route')
      await permit()
      await el('along-apply').waitFor()
      for (const request of requests.slice(-6))
        assert.deepEqual(request.avoid, request.costing === 'auto' ? all : undefined)
      assert.equal(requests.length, 21)
      await click('along-close')
    }
    await click('drive-options')
    await click('avoid-ferries')
    let release
    gate = new Promise((resolve) => (release = resolve))
    await check()
    await el('drive-info')
      .filter({ hasText: /Checking/ })
      .waitFor()
    await click('drive-close')
    release()
    gate = null
    assert.match(await el('drive-label').innerText(), /ferries/)
    await click('solo-clear')
    await click('by-drive')
    assert.equal(await el('drive-label').innerText(), 'Driving options')
    await click('drive-options')
    await click('avoid-tolls')
    const count = requests.length
    await click('drive-check')
    assert.equal(requests.length, count)
    assert.equal(await el('drive-label').innerText(), 'Avoid tolls')
    await set('from', '51.51882, -0.12624')
    await set('to', '51.50713, -0.09988')
    blocked = true
    await click('get-routes')
    await permit()
    await el('solo-status')
      .filter({ hasText: /No matching/ })
      .waitFor()
    assert.ok(await el('start-trip').isHidden())
    await click('drive-options')
    await click('avoid-tolls')
    await check()
    await el('drive-use').waitFor()
    assert.ok(await el('drive-old').isHidden())
    await click('drive-use')
    assert.equal(await el('drive-label').innerText(), 'Driving options')
    assert.match(await el('solo-status').innerText(), /toll/)
    assert.deepEqual(errors, [])
    await page.context().close()
    console.log(
      width,
      'consent, alternatives, filtering, drive preview, stops, cancellation and reset passed',
    )
  }
} finally {
  await browser.close()
  await server.close()
}
