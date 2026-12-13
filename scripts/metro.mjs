// A synthetic timetable served in memory. Any other remote request fails this check.
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { startPreview } from './preview.mjs'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const server = process.env.SITE_URL ? null : await startPreview()
const site = process.env.SITE_URL || server.site
const pack = 'https://dl.forgesworn.dev/rendezvous/timetable/greater-manchester-v1.json.gz'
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
      contacts = []
    page.on('pageerror', (e) => {
      console.error(e)
      errors.push(e.message)
    })
    page.setDefaultTimeout(12000)
    let stale = width === 320
    await page.context().route('**/*', (route) => {
      const r = route.request()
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
    const approve = async (id, allow = true) => {
      await el(id).click()
      assert.match(await el('disclosure').textContent(), /dl.forgesworn.dev.*Greater Manchester/)
      await page.locator('#consent button[value=' + (allow ? 'yes' : 'no') + ']').click()
    }
    await page.goto(site + '#route')
    await el('solo').waitFor()
    const first = '53.477, -2.23',
      second = '53.477, -2.29'
    for (const [id, coords] of [
      ['from', first],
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
    await approve('by-transit')
    if (stale) {
      await el('solo-status')
        .filter({ hasText: /unavailable/ })
        .waitFor()
      stale = false
      await approve('by-transit')
    }
    await page.locator('#regional-trip li').first().waitFor()
    assert.match(await el('regional-trip').textContent(), /09:20:30.*Green.*East.*West/)
    assert.match(await el('leave-time').textContent(), /09:18/)
    assert.equal(await page.locator('path.transit-route').count(), 1)
    await page.locator('#regional-trip button').filter({ hasText: '44' }).click()
    assert.match(await el('leave-time').textContent(), /09:13/)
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
    assert.deepEqual(requests, Array(width === 320 ? 2 : 1).fill(['GET', null, undefined]))
    assert.deepEqual(contacts, [])
    assert.deepEqual(errors, [])
    await page.close()
    console.log('Regional transit consent, directions, group and map passed at ' + width)
  }
} finally {
  await browser?.close()
  await server?.close()
}
