// A synthetic timetable served in memory. Any other remote request fails this check.
import assert from 'node:assert/strict'
import { footpathFixture } from './footpath-fixture.mjs'
import { gzipSync } from 'node:zlib'
import { startPreview } from './preview.mjs'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const server = process.env.SITE_URL ? null : await startPreview()
const site = process.env.SITE_URL || server.site
const pack = 'https://dl.forgesworn.dev/rendezvous/timetable/greater-manchester-v1.json.gz'
const walkMap = 'https://dl.forgesworn.dev/rendezvous/timetable/greater-manchester-walks-v1.bin.gz'
const now = Math.floor(Date.now() / 1000)
const day = Math.floor(now / 86400) * 86400 + 86400
const when = new Date((day + 36000) * 1000).toISOString().slice(0, 16)
const data = {
  version: 1,
  built: now,
  published: now,
  days: [day],
  stops: [
    [5347700, -223000, 'East'],
    [5347700, -226000, 'Hall'],
    [5347700, -229000, 'West'],
  ],
  paths: [
    [
      [5347700, -223000, 200, -1500, -200, -1500, 0, -3000],
      [0, 1, 0, 1, 3, 2, 2, 2, 3],
    ],
    [
      [5347700, -229000, 0, 3000, 0, 3000],
      [2, 1, 0, 1, 3, 1, 0, 2, 2],
    ],
  ],
  runs: [
    [0, 'TRAM', 'Green', 'West', [0, 0, 600, 600, 1200, 1200], [33630, 1]],
    [0, 'BUS', '44', 'West', [0, 0, 600, 600, 1200, 1200], [33300, 1]],
    [1, 'BUS', '45', 'East', [0, 0, 600, 600, 1200, 1200], [33300, 1]],
  ],
}
let browser
try {
  browser = await chromium.launch()
  for (const [width, height] of [
    [1280, 840],
    [390, 820],
    [320, 640],
    [740, 360],
  ]) {
    const page = await browser.newPage({
      viewport: { width, height },
      timezoneId: 'UTC',
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    })
    const errors = [],
      requests = [],
      maps = [],
      contacts = []
    page.on('pageerror', (e) => {
      console.error(e)
      errors.push(e.message)
    })
    page.setDefaultTimeout(12000)
    let stale = width === 320,
      broken = width === 390
    await page.context().route('**/*', (route) => {
      const r = route.request()
      if (r.url() === walkMap) {
        maps.push([r.method(), r.postData(), r.headers().referer])
        return route.fulfill({
          headers: { 'Access-Control-Allow-Origin': '*' },
          contentType: 'application/gzip',
          body: broken ? gzipSync('bad graph') : footpathFixture,
        })
      }
      if (r.url() === pack) {
        requests.push([r.method(), r.postData(), r.headers().referer])
        return route.fulfill({
          headers: { 'Access-Control-Allow-Origin': '*' },
          contentType: 'application/gzip',
          body: gzipSync(JSON.stringify(stale ? { ...data, published: now - 4 * 86400 } : data)),
        })
      }
      if (r.url().startsWith(site) && !r.url().includes('/api/')) return route.continue()
      contacts.push(r.url())
      return route.abort()
    })
    const el = (id) => page.locator('#' + id)
    const approve = async (id, allow = true, mapped = true) => {
      await el(id).click()
      assert.match(await el('disclosure').textContent(), /dl.forgesworn.dev.*Greater Manchester/)
      assert.ok(await el('walk-map').isChecked())
      if (!mapped) await el('walk-map').uncheck()
      await page.locator('#consent button[value=' + (allow ? 'yes' : 'no') + ']').click()
    }
    await page.goto(site + '#route')
    await el('solo').waitFor()
    const first = '53.477, -2.23',
      second = '53.477, -2.29'
    for (const [id, coords] of [
      ['from', '53.477, -2.229'],
      ['to', second],
    ]) {
      await el(id).fill(coords)
      await page
        .locator('#' + id + '-list button')
        .first()
        .click()
    }
    await el('solo-time').fill(when)
    await el('solo-time').dispatchEvent('change')
    await approve('by-transit', false)
    assert.equal(requests.length, 0)
    assert.equal(maps.length, 0)
    if (width === 1280) {
      await approve('by-transit', true, false)
      await page.locator('#regional-trip li').first().waitFor()
      assert.match(await el('regional-trip').textContent(), /Estimated walk/)
      assert.equal(maps.length, 0)
      await el('by-walk').click()
    }
    await approve('by-transit')
    if (stale || broken) {
      await el('solo-status')
        .filter({ hasText: /unavailable/ })
        .waitFor()
      stale = broken = false
      await approve('by-transit')
    }
    await page.locator('#regional-trip li').first().waitFor()
    assert.match(await el('regional-trip').textContent(), /09:20:30.*Green.*East.*West/)
    assert.match(await el('regional-trip').textContent(), /734 m.*Bridge.*steps/)
    assert.match(await el('leave-time').textContent(), /09:04/)
    assert.equal(await page.locator('path.transit-walk').count(), 1)
    await page.locator('#regional-trip li button').first().click()
    assert.equal(await page.locator('path.transit-route').count(), 2)
    if (width === 1280) {
      await page.waitForFunction(() => Number(document.getElementById('overview').dataset.footpaths) > 0)
    }
    await page.locator('#regional-trip button').filter({ hasText: '44' }).click()
    assert.match(await el('leave-time').textContent(), /08:59/)
    assert.ok(await el('start-trip').isHidden())
    assert.ok(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth + 1 &&
          document.querySelector('#sheet').scrollWidth <= document.querySelector('#sheet').clientWidth + 1,
      ),
    )
    if (process.env.CAPTURE) await page.screenshot({ path: process.env.CAPTURE + '/metro' + width + '.png' })
    await el('by-walk').click()
    assert.ok(await el('regional-trip').isHidden())
    await page.waitForFunction(() => !Number(document.getElementById('overview').dataset.footpaths))
    if (width === 1280) {
      await el('from').fill('53.472, -2.23')
      await page.locator('#from-list button').first().click()
      await approve('by-transit')
      await el('solo-status')
        .filter({ hasText: /entrance/ })
        .waitFor()
      await el('from').fill('53.477, -2.229')
      await page.locator('#from-list button').first().click()
    }
    await approve('by-transit')
    await page.locator('#regional-trip li').first().waitFor()
    await el('solo-time').fill('')
    await el('solo-time').dispatchEvent('change')
    assert.equal(await page.locator('path.transit-route').count(), 0)
    await el('custom').click()
    await el('manual').click()
    for (const coords of [first, second]) {
      await el('coords').fill(coords)
      await el('add').click()
    }
    for (const select of await page.locator('#people select[aria-label$="transport"]').all())
      await select.selectOption('public_transit')
    await el('arrive-by').fill(when)
    await el('arrive-by').dispatchEvent('change')
    await page.locator('.result').first().waitFor()
    await approve('roads')
    await page.waitForFunction(() => document.querySelectorAll('#steps details').length === 2)
    assert.match(await el('steps').textContent(), /Green.*45/s)
    assert.match(await el('timing-note').textContent(), /TfGM/)
    assert.equal(await page.locator('#departures time').count(), 2)
    assert.deepEqual(maps, Array(width === 390 ? 2 : 1).fill(['GET', null, undefined]))
    assert.deepEqual(requests, Array(width === 320 || width === 390 ? 2 : 1).fill(['GET', null, undefined]))
    assert.deepEqual(contacts, [])
    assert.deepEqual(errors, [])
    await page.close()
    console.log('Regional transit consent, directions, group and map passed at ' + width)
  }
} finally {
  await browser?.close()
  await server?.close()
}
