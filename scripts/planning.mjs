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
    const packs = []
    const errors = [],
      contacts = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('request', (r) => {
      if (r.url().includes('venues.json.gz')) packs.push([r.url(), r.method(), r.postData()])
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
    assert.equal(await el('radius').inputValue(), '2000')
    await click('find')
    await el('lookup')
      .filter({ hasText: /places found · 2 km on device/ })
      .waitFor()
    assert.equal(await page.locator('.result').count(), 5)
    const first = await el('picked').textContent()
    await click('more-places')
    assert.match(await el('place-count').textContent(), /6–10 of/)
    assert.notEqual(await el('picked').textContent(), first)
    await click('back-places')
    assert.equal(await el('picked').textContent(), first)
    await el('radius').selectOption('25000')
    await click('find')
    await el('lookup')
      .filter({ hasText: /places found · 25 km on device/ })
      .waitFor()
    await el('filter').fill('zzzzzzzzzzz')
    await el('status').filter({ hasText: 'No matching places' }).waitFor()
    assert.ok(await el('roads').isDisabled())
    await el('filter').fill('BAGEL')
    await el('picked').filter({ hasText: /bagel/i }).waitFor()
    assert.deepEqual(packs, [[base + 'map/venues.json.gz', 'GET', null]])
    assert.ok(await el('consent').isHidden())
    await el('filter').fill('')
    await page.locator('.result').first().waitFor()
    if (width === 1366) {
      for (const id of ['min_total', 'min_variance', 'min_max']) {
        const next = ['min_max', 'min_total', 'min_variance'].indexOf(id)
        const preview = await page.locator('#comparison strong').nth(next).textContent()
        await el('fairness').selectOption(id)
        await page.locator('.result').first().waitFor()
        assert.equal(await el('picked').textContent(), preview, 'Priority preview should match the winner')
      }
    }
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
    assert.deepEqual(contacts, [])
    if (width === 1366 && server) await roadChoices(page, el, click)
    await click('jump-starts')
    await click('clear')
    assert.equal(await el('arrive-by').inputValue(), '')
    assert.equal(await page.locator('#departures time').count(), 0)
    assert.deepEqual(errors, [])
    console.log(width, 'local map, keyboard search, planner navigation, midnight departures and reset passed')
    await page.close()
  }
} finally {
  await browser?.close()
  server?.kill()
}

// Route fixtures never reach a network. The min-max winner and the minimum
// total winner both come from outside the five visible estimates.
async function roadChoices(page, el, click) {
  const sent = []
  let failure = 0
  await page.route('https://dl.forgesworn.dev/rendezvous/api/**', (route) => {
    const req = route.request()
    if (!req.url().endsWith('sources_to_targets')) return route.fulfill({ status: 422 })
    const { targets, sources } = req.postDataJSON()
    sent.push(targets.length)
    if (failure && targets.length > 5) return route.fulfill({ status: failure })
    const times = sources.map((_, i) =>
      targets.map((_, j) => ({
        time: 60 * (j === 23 ? 2 : j === 24 ? [0.5, 3][i] : 10 + j / 10),
        distance: 1,
      })),
    )
    return route.fulfill({ json: { sources_to_targets: times } })
  })
  const compare = async () => {
    await click('roads')
    await page.locator('#consent [value=yes]').click()
  }
  await click('roads')
  await page.locator('#consent [value=no]').click()
  assert.deepEqual(sent, [])
  await compare()
  await el('status').filter({ hasText: '25 of 25' }).waitFor()
  assert.match(await el('reason').textContent(), /longest at 2 min/)
  await click('more-places')
  await el('fairness').selectOption('min_total')
  await el('lookup').filter({ hasText: 'Reusing checked times' }).waitFor()
  assert.match(await el('reason').textContent(), /3.5 min in total/)
  assert.deepEqual(sent, [25])
  failure = 422
  await compare()
  await el('status').filter({ hasText: '5 of 5' }).waitFor()
  assert.deepEqual(sent, [25, 25, 5])
  failure = 429
  await compare()
  await el('status').filter({ hasText: 'Straight-line estimates' }).waitFor()
  assert.deepEqual(sent, [25, 25, 5, 25])
  console.log('Wider road comparison, local rescoring and limited fallback passed')
}
