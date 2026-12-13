// Regression checks for the complete planner surface, using local fixtures.
import { strict as assert } from 'node:assert'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const base = process.env.SITE_URL || 'http://127.0.0.1:48169/'
const server = process.env.SITE_URL
  ? null
  : spawn(process.execPath, ['scripts/preview.mjs'], { env: { ...process.env, PREVIEW_PORT: '48169' } })
let browser
try {
  if (server) await once(server.stdout, 'data')
  browser = await chromium.launch()
  for (const width of [1366, 393, 320]) {
    const page = await browser.newPage({
      viewport: { width, height: 830 },
      reducedMotion: 'reduce',
      timezoneId: 'Europe/London',
      hasTouch: width < 500,
      isMobile: width < 500,
    })
    const errors = [],
      contacts = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('request', (r) => {
      if (/^https?:/.test(r.url()) && (!r.url().startsWith(base) || /\/(tiles|api|postal)\//.test(r.url())))
        contacts.push(r.url())
    })
    page.setDefaultTimeout(12000)
    const el = (id) => page.locator('#' + id)
    const click = (id) => el(id).click()
    await page.goto(base + '#planner')
    await page.locator('#planner:not([inert])').waitFor()
    await el('where').fill('London')
    await page.locator('#matches button').first().waitFor()
    await el('where').press('ArrowDown')
    await el('where').press('ArrowDown')
    assert.equal(await page.locator('#matches [aria-selected=true]').textContent(), 'London, CA')
    await el('where').press('Escape')
    assert.equal(await page.locator('#matches button').count(), 0)
    await el('where').fill('Soho, UK')
    await page.locator('#matches button').first().click()
    await el('where').fill('Bloomsbury, UK')
    await page.locator('#matches button').first().click()
    await page.waitForSelector('#overview[data-detail="12"]')
    await el('jump-places').waitFor()
    await click('jump-places')
    assert.ok(await el('find').evaluate((e) => e.getBoundingClientRect().bottom <= innerHeight))
    await click('jump-trips')
    await el('arrive-by').fill('2035-06-21T00:01')
    await el('arrive-by').press('Tab')
    assert.equal(await el('when').inputValue(), '2035-06-21T00:01')
    assert.equal(await page.locator('#departures time').count(), 2)
    assert.match(await el('departures').textContent(), /20 Jun/)
    assert.ok(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth + 1 &&
          document.querySelector('#sheet').scrollWidth <= document.querySelector('#sheet').clientWidth + 1,
      ),
    )
    await el('progress').evaluate((e) => {
      e.value = 1000
      e.dispatchEvent(new Event('input'))
    })
    assert.match(await el('clock').textContent(), /00:01/)
    await click('jump-starts')
    await click('clear')
    assert.equal(await el('arrive-by').inputValue(), '')
    assert.equal(await page.locator('#departures time').count(), 0)
    assert.deepEqual(contacts, [])
    assert.deepEqual(errors, [])
    console.log(width, 'local map, keyboard search, planner navigation, midnight departures and reset passed')
    await page.close()
  }
} finally {
  await browser?.close()
  server?.kill()
}
