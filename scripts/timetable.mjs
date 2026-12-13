// Two invented services. No timetable, mapping or location service is contacted.
import assert from 'node:assert/strict'
import { startPreview } from './preview.mjs'
import { encodeLine } from './route-fixture.mjs'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const server = process.env.SITE_URL ? null : await startPreview()
const base = process.env.SITE_URL || server.site
const endpoint = 'https://timetable.invalid/otp/gtfs/v1'
const at = (time) => Date.parse('2030-05-05T' + time + ':00Z')
const leg = (mode, service, from, to, start, end, a, b) => ({
  mode,
  route: service ? { shortName: service } : null,
  from: { name: from },
  to: { name: to },
  startTime: at(start),
  endTime: at(end),
  legGeometry: { points: encodeLine([a, b].map((lon) => ({ lat: 0.0201, lon: lon / 10 }))) },
})
const node = {
  startTime: at('09:05'),
  endTime: at('09:45'),
  duration: 2400,
  legs: [
    leg('WALK', '', 'Origin', 'Gallery', '09:05', '09:10', 0.209, 0.21),
    leg('BUS', '42', 'Gallery', 'Market', '09:10', '09:20', 0.21, 0.25),
    leg('RAIL', '57', 'Market', 'Park', '09:25', '09:45', 0.25, 0.29),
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
      contacts = [],
      queries = []
    let unavailable = false
    page.setDefaultTimeout(14000)
    page.on('pageerror', (e) => errors.push(String(e)))
    await page.route('**/*', (route) => {
      const request = route.request()
      if (request.url().startsWith(base)) return route.continue()
      if (request.url() !== endpoint) {
        contacts.push(request.url())
        return route.abort()
      }
      const body = request.postDataJSON()
      queries.push(body)
      return route.fulfill({ json: { data: { planConnection: { edges: unavailable ? [] : [{ node }] } } } })
    })
    const el = (id) => page.locator('#' + id)
    const confirm = async (id, yes = true) => {
      await el(id).click()
      assert.match(await el('disclosure').textContent(), /timetable.invalid/)
      await page.locator('#consent button[value=' + (yes ? 'yes' : 'no') + ']').click()
    }
    await page.goto(base)
    await page.locator('#planner:not([inert])').waitFor()
    await el('start').click()
    await el('settings').click()
    await page.locator('#providers summary').click()
    await el('transit').fill(endpoint)
    await page.locator('.close').click()
    await el('manual').click()
    for (const lon of [0.209, 0.371]) {
      await el('coords').fill('0.201, ' + lon)
      await el('add').click()
    }
    for (const select of await page.locator('#people select[aria-label$="transport"]').all())
      await select.selectOption('public_transit')
    const meeting = async (time) => {
      await el('arrive-by').fill('2030-05-05T' + time)
      await el('arrive-by').dispatchEvent('change')
      await page.locator('.result').first().waitFor()
    }
    await meeting('10:00')
    assert.equal(await page.locator('#departures time').count(), 0)
    await confirm('roads', false)
    assert.equal(queries.length, 0)
    await confirm('roads')
    await page.waitForFunction(() => document.querySelectorAll('#steps details').length === 2)
    assert.equal(queries.length, 4)
    assert.equal(queries.filter((q) => q.query.includes('legGeometry')).length, 2)
    for (const q of queries)
      assert.equal(q.variables.dateTime.latestArrival, new Date(at('10:00')).toISOString())
    assert.equal(
      await page.locator('#departures time').first().getAttribute('datetime'),
      new Date(at('09:05')).toISOString(),
    )
    assert.match(await el('departures').textContent(), /09:45.*15 min early/)
    assert.match(await el('steps').textContent(), /Bus 42.*09:10.*09:20.*Rail 57.*09:25.*09:45.*5 min wait/)
    assert.match(await el('results').textContent(), /55 min/)
    assert.equal(await page.locator('#steps .follow-route').count(), 0)
    assert.equal(await page.locator('path.transit-route').count(), 6)
    await page.locator('#steps li button').nth(1).click()
    assert.match(await el('turn-text').textContent(), /Bus 42/)
    await el('close-turn').click()
    const seek = async (value) => {
      await el('progress').evaluate((e, v) => {
        e.value = v
        e.dispatchEvent(new Event('input'))
      }, value)
      return page.locator('.leaflet-tooltip-pane path').first().getAttribute('d')
    }
    const waiting = await seek(300)
    assert.equal(await el('clock').textContent(), '09:21')
    assert.equal(await seek(350), waiting)
    assert.notEqual(await seek(600), waiting)
    assert.equal(await seek(800), await seek(1000))
    await seek(0)
    assert.ok(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth + 1 &&
          document.getElementById('sheet').scrollWidth <= document.getElementById('sheet').clientWidth + 1,
      ),
    )
    if (process.env.CAPTURE) {
      await el('departures').evaluate((e) => e.scrollIntoView({ block: 'center' }))
      await page.screenshot({ path: process.env.CAPTURE + '/services-' + width + '.png' })
    }
    await meeting('10:30')
    assert.equal(await page.locator('#departures time, #steps details, path.transit-route').count(), 0)
    assert.equal(queries.length, 4)
    unavailable = true
    await confirm('directions')
    await el('steps').filter({ hasText: 'unavailable' }).waitFor()
    assert.equal(await page.locator('#departures time').count(), 0)
    assert.equal(queries.length, 6)
    assert.deepEqual(contacts, [])
    assert.deepEqual(errors, [])
    await page.close()
    console.log(width, 'timetable consent, waits, stage map and changed deadline passed')
  }
} finally {
  await browser?.close()
  await server?.close()
}
