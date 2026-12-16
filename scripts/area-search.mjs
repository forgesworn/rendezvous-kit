// Test the actual consent, downloaded bytes, cold reload and removal. All
// directory requests are intercepted. The narrow viewport simulates no storage.
import assert from 'node:assert/strict'
import { pair, startPreview } from './preview.mjs'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { buildStreets } from './build-streets.mjs'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const server = await startPreview()
const site = server.site
const { streets, numbers } = await buildStreets([
  'Example Street\t\t5151200\t-12600',
  'Example Street\t24A\t5151234\t-12612',
])
function pack(id, name = 'Harbour Hall') {
  const header = Buffer.alloc(16)
  header.write('RVA1')
  header.writeUInt32LE(+id, 4)
  header.writeUInt32LE(streets.length, 8)
  header.writeUInt32LE(numbers.length, 12)
  const bytes = gzipSync(
    Buffer.concat([
      header,
      streets,
      numbers,
      Buffer.from(JSON.stringify([[name, 'museum', 5151240, -12600, null, null, ['Maritime Gallery']]])),
    ]),
  )
  return { bytes, meta: { size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') } }
}
const london = pack('29'),
  other = pack('42')
const previous = pack('29', 'Old Gallery')
const last = pack('29', 'Earlier Hall')
let browser
try {
  browser = await chromium.launch()
  for (const width of [1280, 390, 375, 320]) {
    const page = await browser.newPage({
      viewport: { width, height: width === 320 ? 650 : 850 },
      hasTouch: width < 500,
      reducedMotion: 'reduce',
    })
    page.setDefaultTimeout(30000)
    await page.addInitScript(() => {
      window.searchWorkers = 0
      window.Worker = class extends Worker {
        constructor(url, options) {
          super(url, options)
          if (String(url).endsWith('/directory-worker.js')) window.searchWorkers++
        }
      }
    })
    const files = [],
      issues = []
    let fail = false
    page.on('pageerror', (e) => issues.push(e.message))
    if (width === 320)
      await page.addInitScript(() => Object.defineProperty(window, 'caches', { value: undefined }))
    await page.route('**/*', async (r) => {
      const req = r.request(),
        url = req.url()
      if (url.startsWith('blob:')) return r.continue()
      if (url === site + 'scenarios/london.json' && req.method() === 'GET') return r.continue()
      if (
        req.method() !== 'GET' ||
        req.postData() ||
        url.includes('?') ||
        /london|harbour|24a|example|\/postal\/|\/tiles\/|\/api\//i.test(url)
      ) {
        issues.push(url)
        return r.abort()
      }
      if (url === site + 'map/areas-20261212.js')
        return r.fulfill({
          contentType: 'text/javascript',
          body: 'export const areas=' + JSON.stringify({ 29: previous.meta }),
        })
      if (url === site + 'map/areas-20261213.js')
        return r.fulfill({
          contentType: 'text/javascript',
          body: 'export const areas=' + JSON.stringify({ 29: last.meta }),
        })
      if (url === site + 'map/areas.js')
        return r.fulfill({
          contentType: 'text/javascript',
          body: 'export const areas=' + JSON.stringify({ 29: london.meta, 42: other.meta }),
        })
      if (url.startsWith(server.site + 'rendezvous/search/20261214/areas/')) {
        files.push(url.split('/').pop())
        if (req.headers().referer) issues.push('area referrer')
        return r.fulfill({
          headers: { 'Access-Control-Allow-Origin': '*' },
          body: fail ? Buffer.from('truncated') : london.bytes,
        })
      }
      if (!(url.startsWith(site) && !url.startsWith(site + 'rendezvous/')) || /(centres|streets|venues|landmarks)\..*\.gz$/.test(url)) {
        issues.push(url)
        return r.abort()
      }
      return r.continue()
    })
    const el = (id) => page.locator('#' + id),
      click = (id) => el(id).click()
    const confirm = (ok) => page.locator('#consent [value=' + (ok ? 'yes' : 'no') + ']').click()
    const option = page.locator('#from-list [data-kind=region]')
    const number = page.locator('#from-list [data-kind=number]').first()
    const search = '24A Example Street, London'
    await pair(page)
    await page.goto(site + '#route')
    await el('from').fill(search)
    await option.waitFor()
    await option.click()
    assert.match(await el('disclosure').innerText(), /your service/)
    assert.doesNotMatch(await el('disclosure').innerText(), /24A|Example Street/)
    await confirm(false)
    assert.deepEqual(files, [])
    if (width === 1280) {
      await click('settings')
      if (!(await el('search-settings').evaluate((e) => e.open))) await click('search-summary')
      await el('area-query').fill('London, UK')
      await page.locator('#area-choices button').first().click()
      await confirm(true)
      await el('area-status').filter({ hasText: /Saved/ }).waitFor()
      assert.ok(
        await page.evaluate(
          () =>
            document.querySelector('#options').scrollWidth <=
            document.querySelector('#options').clientWidth + 1,
        ),
      )
      await page.keyboard.press('Escape')
      await el('from').fill('24A Example Street London')
    } else {
      await option.click()
      await confirm(true)
    }
    await number.waitFor()
    assert.match(await number.innerText(), /24A Example Street/)
    assert.deepEqual(files, ['29.bin.gz'])
    assert.deepEqual(
      await page.evaluate(async () => {
        const { localVenues } = await import('./maps.js')
        const list = await localVenues(
          { lat: 51.51, lon: -0.12 },
          ['museum'],
          25000,
          new AbortController().signal,
        )
        return list.map((p) => p.name)
      }),
      ['Harbour Hall'],
    )
    await number.click()
    await el('to').fill('Maritime Gallery, London')
    await page
      .locator('#to-list button')
      .filter({ hasText: /Harbour HallMaritime Gallery/ })
      .first()
      .click()
    await click('custom')
    await el('where').fill('Exam')
    await page.locator('#matches [data-kind=street]').first().waitFor()
    assert.equal(await page.locator('#matches button').first().getAttribute('data-kind'), 'street')
    await el('where').fill('Example Stre')
    await page.locator('#matches [data-kind=street]').first().click()
    assert.equal(await page.locator('.traveller').count(), 1)
    await click('direct')
    await el('from').fill('24B Example Street, London')
    await page
      .locator('#from-list [data-kind=street]')
      .filter({ hasText: /Street only/ })
      .first()
      .waitFor()
    await el('from').fill('24A Example Street, York')
    await page.locator('#from-list [data-kind=lookup]').waitFor()
    assert.equal(await number.count(), 0)
    if (width === 1280) {
      fail = true
      await option.click()
      await confirm(true)
      await el('solo-status')
        .filter({ hasText: /unavailable/i })
        .waitFor()
      assert.deepEqual(files, ['29.bin.gz', '42.bin.gz'])
    }
    // Keep an independent storage probe. Some private sessions evict every
    // response on reload, even when the cache names survive.
    let evicted = false
    if (width !== 320) {
      await el('from').fill(search)
      await number.waitFor()
      await page.evaluate(async () => {
        const probe = await caches.open('persistence-test')
        await probe.put('/probe', new Response('retained'))
      })
      if (width === 390 || width === 375) {
        // Restore both earlier editions, including the one without a header.
        await page.evaluate(
          async ({ bytes, headers }) => {
            const scope = new URL('./', location.href)
            const cache = await caches.open('rendezvous-region:' + scope.href)
            await cache.put(
              new URL('saved-search-area', scope),
              new Response(new Uint8Array(bytes), { headers }),
            )
          },
          {
            bytes: Array.from(width === 390 ? previous.bytes : last.bytes),
            headers:
              width === 390 ? { 'X-Region': '29' } : { 'X-Region': '29', 'X-Area-Version': '20261213' },
          },
        )
      }
      await pair(page)
      await page.goto(site + '#route')
      await page.reload()
      await el('solo').waitFor()
      await el('from').fill(search)
      evicted = await page.evaluate(
        async () => !(await (await caches.open('persistence-test')).match('/probe')),
      )
      if (evicted) {
        await option.waitFor()
        assert.equal(files.length, width === 1280 ? 2 : 1)
        assert.equal(await number.count(), 0)
        fail = false
        await option.click()
        await confirm(true)
      }
      await number.waitFor()
      if (width < 400 && !evicted) assert.match(await el('area-status').textContent(), /Earlier edition/)
      console.log(
        width,
        evicted ? 'Renewed consent after browser eviction' : 'Reopened verified area without downloading',
      )
      assert.equal(
        await page.evaluate(() => window.searchWorkers),
        1,
        'Use one worker for the three local indexes',
      )
    }
    await click('settings')
    await click('search-summary')
    await click('clear-area')
    await el('area-status')
      .filter({ hasText: /Deleted/i })
      .waitFor()
    await page.keyboard.press('Escape')
    await el('from').fill('24A Example St, London')
    await option.waitFor()
    assert.equal(await number.count(), 0)
    assert.deepEqual(issues, [])
    assert.equal(files.length, (width === 1280 ? 2 : 1) + Number(evicted))
    console.log(width, 'saved area consent, lookup, group, coverage and deletion passed')
    await page.close()
  }
} finally {
  await browser?.close()
  await server.close()
}
