// Exercise the same local search for solo and group journeys.
// Intercept the fixed datasets with synthetic addresses.
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { buildStreets } from './build-streets.mjs'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const { streets, numbers } = await buildStreets([
  'Harbour Square\t\t5166400\t-14000',
  'Harbour Street\t\t5151400\t-14000',
  'Harbour Street\t\t5396000\t-108000',
  'Harbour Street\t42B\t5151405\t-14004',
  'Harbour Street\t42B\t5396005\t-108004',
  'Harbour Street\t43\t5151401\t-14001',
  'Quayside\t\t5151400\t-14000',
  'Stone Road\t\t5151400\t-14500',
])
const site = 'http://127.0.0.1:48193/'
const pack = 'https://dl.forgesworn.dev/rendezvous/search/20261212/numbers.bin.gz'
const server = spawn(process.execPath, ['scripts/preview.mjs'], {
  env: { ...process.env, PREVIEW_PORT: '48193' },
})
let browser
try {
  await once(server.stdout, 'data')
  browser = await chromium.launch()
  for (const width of [1280, 390, 320]) {
    const page = await browser.newPage({
      viewport: { width, height: width === 320 ? 650 : 840 },
      reducedMotion: 'reduce',
      hasTouch: width < 500,
    })
    page.setDefaultTimeout(13000)
    const issues = [],
      files = []
    let release,
      held,
      fail = false
    page.on('pageerror', (e) => issues.push(e.message))
    await page.route('**/*', async (r) => {
      const url = r.request().url()
      if (url.startsWith('blob:' + site)) return r.continue()
      if (
        (!url.startsWith(site) && url !== pack) ||
        url.includes('?') ||
        /Harbour|42B|\/api\/|\/postal\/|\/tiles\//i.test(url) ||
        r.request().method() !== 'GET'
      ) {
        issues.push(url)
        return r.abort()
      }
      if (url === site + 'map/landmarks.json.gz') return r.fulfill({ json: [] })
      if (url === site + 'map/centres.bin.gz') return r.fulfill({ status: 503 })
      if (url === site + 'map/venues.json.gz')
        return r.fulfill({
          json: [
            ['Harbour Street Cafe', 'cafe', 5151401, -14000],
            ['Quayside Market', 'shop', 5151400, -14000],
            ['Harbour Square', 'square', 5151400, -14000],
          ],
        })
      for (const [key, data] of Object.entries({ streets, numbers })) {
        if (url !== (key === 'numbers' ? pack : site + 'map/streets.bin.gz')) continue
        files.push(key)
        if (key === 'numbers' && fail) return r.fulfill({ status: 503 })
        if (key === 'numbers' && held) await held
        return r.fulfill({ body: gzipSync(data) })
      }
      return r.continue()
    })
    const el = (id) => page.locator('#' + id)
    const click = (id) => el(id).click()
    const consent = (yes) => page.locator('#consent [value=' + (yes ? 'yes' : 'no') + ']').click()
    if (width === 320) {
      await page.addInitScript(() => Object.defineProperty(window, 'caches', { value: undefined }))
    }
    await page.goto(site + '#route')
    await el('from').fill('Unknownthing')
    await el('solo-status')
      .filter({ hasText: /No local match/i })
      .waitFor()
    assert.deepEqual(files, [], 'An unfinished name should not fetch the street pack')
    await el('from').fill('The Quayside, London')
    await el('from-list')
      .filter({ hasText: /Quayside/ })
      .waitFor()
    assert.equal(await page.locator('#from-list button').first().getAttribute('data-kind'), 'street')
    await el('from').fill('Harbour Square, London')
    await el('from-list')
      .filter({ hasText: /Harbour Square/ })
      .waitFor()
    assert.match(await page.locator('#from-list button').first().innerText(), /square · near/)
    await el('from').fill('Harbour Street, London')
    const street = page.locator('#from-list [data-kind=street]')
    await el('from-list')
      .filter({ hasText: /Harbour Street/ })
      .waitFor()
    assert.equal(await street.count(), 1, 'A street should appear separately from its café')
    assert.match(await page.locator('#from-list button').first().innerText(), /Harbour Street.*London/)
    assert.equal(await page.locator('#from-list button').filter({ hasText: 'Cafe' }).count(), 1)
    await el('from').fill('42b Harbour St, London')
    const lookup = page.locator('#from-list [data-kind=lookup]')
    await lookup.click()
    assert.doesNotMatch(await el('disclosure').innerText(), /Harbour|42B|London/i)
    await consent(false)
    assert.deepEqual(files, ['streets'])
    assert.equal(await el('from').inputValue(), '42b Harbour St, London')
    if (width === 1280) {
      fail = true
      await lookup.click()
      await consent(true)
      await el('solo-status')
        .filter({ hasText: /unavailable/i })
        .waitFor()
      fail = false
      const response = page.waitForRequest(pack)
      held = new Promise((done) => (release = done))
      await lookup.click()
      await consent(true)
      await response
      await el('from').fill('Stone Rd London')
      release()
      await street.filter({ hasText: 'Stone Road' }).waitFor()
      assert.equal(await page.locator('#from-list [data-kind=number]').count(), 0)
      await el('from').fill('42b Harbour St, London')
    } else {
      await lookup.click()
      await consent(true)
    }
    const number = page.locator('#from-list [data-kind=number]')
    await number.waitFor()
    const swap = await el('reverse').boundingBox()
    assert.ok(swap.y + swap.height <= (await number.boundingBox()).y + 1, 'Swap must clear the first match')
    assert.match(await number.innerText(), /42B Harbour Street.*London/)
    await el('from').focus()
    await el('from').press('ArrowDown')
    await el('from').press('Enter')
    assert.match(await el('from').inputValue(), /42B Harbour Street/)
    await el('to').fill('42 Harbour Street, York')
    await el('solo-status')
      .filter({ hasText: /No mapped number/i })
      .waitFor()
    assert.equal(await page.locator('#to-list [data-kind=number]').count(), 0)
    assert.match(await page.locator('#to-list [data-kind=street]').innerText(), /street only/i)
    await el('to').fill('42B Harbour Street York')
    await page.locator('#to-list [data-kind=number]').click()
    assert.match(await el('to').inputValue(), /York/)
    assert.doesNotMatch(page.url(), /42B|Harbour/)
    await click('custom')
    assert.equal(await page.locator('.traveller').count(), 0)
    await el('where').fill('42B Harbour Street, London')
    await page.locator('#matches [data-kind=number]').click()
    assert.equal(await page.locator('.traveller').count(), 1)
    await el('where').fill('Harbour St, York')
    await page.locator('#matches [data-kind=street]').click()
    assert.equal(await page.locator('.traveller').count(), 2)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    assert.deepEqual(files, width === 1280 ? ['streets', 'numbers', 'numbers'] : ['streets', 'numbers'])
    if (width === 1280) {
      // Check browser storage separately. Some private sessions evict all entries on reload.
      await page.evaluate(async () => {
        const cache = await caches.open('persistence-check')
        await cache.put('/probe', new Response('probe'))
      })
    }
    if (width === 390)
      await page.evaluate(async () => {
        for (const key of await caches.keys())
          if (key.startsWith('rendezvous-numbers:')) await caches.delete(key)
      })
    await page.goto(site + '#route')
    await page.reload()
    await el('from').fill('42b Harbour St, London')
    if (width === 1280) {
      const retained = await page.evaluate(
        async () => !!(await (await caches.open('persistence-check')).match('/probe')),
      )
      if (retained) {
        await number.waitFor()
        await click('settings')
        await click('forget-numbers')
        await el('stored')
          .filter({ hasText: /Deleted the house number file/ })
          .waitFor()
        await page.keyboard.press('Escape')
        await el('from').fill('43 Harbour Street, London')
        console.log('Reused the saved number file and deleted it')
      } else console.log('Browser evicted both files. Checking consent on reload.')
      await lookup.waitFor()
    }
    if (width !== 1280) await lookup.waitFor()
    assert.equal(files.filter((f) => f === 'numbers').length, width === 1280 ? 2 : 1)
    assert.deepEqual(issues, [])
    console.log(
      width,
      'private street and exact number lookup, consent, fallback, keyboard and group search passed',
    )
    await page.close()
  }
} finally {
  await browser?.close()
  server.kill()
}
