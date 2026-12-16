// Validate actual fixed downloads and keyboard behaviour before loading larger files.
import { strict as assert } from 'node:assert'
import { pair, startPreview } from './preview.mjs'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const server = await startPreview()
const site = server.site
let browser
try {
  browser = await chromium.launch()
  for (const width of [1280, 390, 320]) {
    const page = await browser.newPage({
      viewport: { width, height: width === 320 ? 640 : 844 },
      reducedMotion: 'reduce',
      hasTouch: width < 500,
    })
    page.setDefaultTimeout(30000)
    const traffic = [],
      errors = []
    let fail = false
    page.on('pageerror', (e) => errors.push(e.message))
    await page.route('**/*', (r) => {
      const request = r.request(),
        url = request.url()
      if (url.startsWith('blob:')) return r.continue()
      if (
        !(url.startsWith(site) && !url.startsWith(site + 'rendezvous/')) ||
        request.method() !== 'GET' ||
        url.includes('?') ||
        /museum|oxford|221b|baker|\/tiles\/|\/postal\/|\/api\//i.test(url)
      ) {
        errors.push(url)
        return r.abort()
      }
      const file = url.slice(site.length)
      if (/(centres|streets|landmarks|venues)\./.test(file) && file.endsWith('.gz')) {
        traffic.push(file)
        if (fail && file.includes('streets.bin')) return r.fulfill({ status: 503 })
      }
      return r.continue()
    })
    await pair(page)
    await page.goto(site + '#route')
    const el = (id) => page.locator('#' + id)
    const from = el('from'),
      first = page.locator('#from-list button').first()
    const more = page.locator('#from-list [data-kind=more]')
    await from.fill('221B Baker Street, London')
    await first.waitFor()
    assert.equal(await first.getAttribute('data-kind'), 'lookup')
    assert.deepEqual(traffic, [], 'A house number request must not wait for a street or venue download')
    await first.click()
    await page.locator('#consent [value=no]').click()
    await more.waitFor()
    assert.deepEqual(traffic, [])
    // Replacing a query during a pending download must cancel its expensive follow-up.
    if (width === 1280) {
      let release
      const wait = new Promise((resolve) => {
        release = resolve
      })
      await page.route(
        '**/landmarks.json.gz',
        async (r) => {
          await wait
          await r.fallback()
        },
        { times: 1 },
      )
      const started = page.waitForRequest('**/landmarks.json.gz')
      await from.fill('Unfinished name')
      await started
      await from.fill('51.5, -0.13')
      await first.filter({ hasText: '51.5, -0.13' }).waitFor()
      release()
    }
    if (width === 390) {
      await from.fill('')
      await from.pressSequentially('British Museum, London', { delay: 125 })
    } else await from.fill('British Museum, London')
    await first.filter({ hasText: 'British Museum' }).waitFor()
    assert.deepEqual(traffic, ['map/landmarks.json.gz'])
    await from.press('ArrowDown')
    await from.press('Enter')
    assert.equal(await from.inputValue(), 'British Museum')
    assert.ok(await el('from-access').isVisible())
    await from.fill('Tate Modern')
    await first.filter({ hasText: /^Tate Moderngallery/ }).waitFor()
    await from.fill('Borough Market, London')
    await first.filter({ hasText: /^Borough Marketmarketplace/ }).waitFor()
    await from.press('ArrowDown')
    await from.press('Enter')
    assert.equal(await from.inputValue(), 'Borough Market')
    assert.match(await el('from-access').locator('option:checked').innerText(), /Main entrance/)
    assert.deepEqual(traffic, ['map/landmarks.json.gz'])
    await from.fill('Brighton Palace Pier, Brighton')
    await first.filter({ hasText: /^Brighton PierBrighton Palace Pier/ }).waitFor()
    await from.press('ArrowDown')
    await from.press('Enter')
    assert.equal(await from.inputValue(), 'Brighton Pier')
    await from.fill('Angel of the North, Gateshead')
    await first.filter({ hasText: /^Angel of the Northstatue/ }).waitFor()
    assert.deepEqual(traffic, ['map/landmarks.json.gz'])
    await from.fill('Leeds Station, Leeds')
    await first.filter({ hasText: /^Leedsstation ·/ }).waitFor()
    assert.deepEqual(traffic, ['map/landmarks.json.gz'])
    await from.press('ArrowDown')
    await from.press('Enter')
    assert.equal(await from.inputValue(), 'Leeds')
    // An attraction may also be tagged on the street itself. Show both once.
    async function streetAndAttraction() {
      await from.fill('The Shambles, York')
      await first.filter({ hasText: /^Shambles, YorkStreet pin/ }).waitFor()
      const attraction = page.locator('#from-list button').filter({ hasText: /^Shamblesattraction/ })
      assert.equal(await attraction.count(), 1)
    }
    await streetAndAttraction()
    await from.fill('Oxford Street, London')
    await first.filter({ hasText: 'Oxford Street, London' }).waitFor()
    assert.equal(await first.getAttribute('data-kind'), 'street')
    assert.deepEqual(traffic, ['map/landmarks.json.gz', 'map/centres.bin.gz'])
    await more.waitFor()
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    if (width === 1280) {
      fail = true
      await more.click()
      await el('solo-status')
        .filter({ hasText: /unavailable/i })
        .waitFor()
      assert.equal(await first.getAttribute('data-kind'), 'street')
      assert.equal(await from.inputValue(), 'Oxford Street, London')
      fail = false
    }
    if (width === 390) {
      await from.press('ArrowUp')
      await from.press('Enter')
    } else await more.click()
    await page
      .locator('#from-list button')
      .filter({ hasText: /Oxford Street Kitchen/i })
      .first()
      .waitFor()
    assert.equal(await first.getAttribute('data-kind'), 'street')
    assert.equal(await more.count(), 0)
    assert.ok(traffic.includes('map/streets.bin.gz') && traffic.includes('map/venues.json.gz'))
    await streetAndAttraction()
    await from.fill('British Museum, London')
    await first.filter({ hasText: 'British Museum' }).waitFor()
    assert.equal(await more.count(), 0)
    if (width === 320) {
      await page.reload()
      await el('solo').waitFor()
      traffic.length = 0
      await from.fill('Portobello Road, London')
      await first.filter({ hasText: 'Portobello Road' }).waitFor()
      assert.ok(traffic.includes('map/centres.bin.gz') && traffic.includes('map/streets.bin.gz'))
      assert.ok(
        !traffic.includes('map/venues.json.gz'),
        'An exact outlying road should not wait for every venue',
      )
      await more.click()
      await more.waitFor({ state: 'detached' })
      assert.ok(traffic.includes('map/venues.json.gz'))
      assert.equal(await first.getAttribute('data-kind'), 'street')
    }
    if (width === 390) {
      await from.fill('221B Baker Street, London')
      await more.click()
      await page
        .locator('#from-list [data-kind=street]')
        .filter({ hasText: 'Baker Street' })
        .first()
        .waitFor()
      assert.match(await el('from-list').innerText(), /Street only/)
    }
    await page.close()
    assert.deepEqual(errors, [])
    console.log(width, 'first results, address prompt, keyboard and complete results passed')
  }
} finally {
  await browser?.close()
  await server.close()
}
