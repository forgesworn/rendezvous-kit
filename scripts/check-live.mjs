// Manual smoke against the planner served by your own service, with public landmarks only. Never run this against
// personal data in CI. Set SITE_URL (the planner, such as https://nav.example.org/planner/) and SERVICE_KEY.
import assert from 'node:assert/strict'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const site = process.env.SITE_URL
const serviceKey = process.env.SERVICE_KEY
if (!/^https:\/\/[^/?#]+\/([^?#]*\/)?$/.test(site ?? '') || !serviceKey) throw Error('Set SITE_URL (ending in a slash) and SERVICE_KEY for your own service.')
let browser
try {
  browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] })
  const page = await browser.newPage({ viewport: { width: 1300, height: 900 }, reducedMotion: 'reduce' })
  page.setDefaultTimeout(90000)
  const errors = []
  page.on('pageerror', (e) => {
    errors.push(e.message)
    console.log(e.message)
  })
  const seen = new Set()
  const postcodeRequests = []
  let requestCount = 0
  page.on('request', (r) => {
    if (!/^https?:/.test(r.url())) return
    requestCount++
    const url = new URL(r.url())
    seen.add(url.origin)
    if (url.pathname.includes('/postal/')) postcodeRequests.push(url.href)
    if (/SW1A\s*0AA/i.test(decodeURIComponent(url.href) + (r.postData() || '')))
      errors.push('Full postcode left the device')
  })
  page.on('requestfailed', (r) => {
    if (r.failure()?.errorText !== 'net::ERR_ABORTED')
      console.log('failed', new URL(r.url()).host, r.failure()?.errorText)
  })
  const reroutes = []
  const turns = [],
    matrices = []
  page.on('response', (r) => {
    if (r.url().endsWith('/api/sources_to_targets') && r.request().method() === 'POST')
      matrices.push(r.request().postDataJSON())
    if (r.url().endsWith('/api/route') && r.request().method() === 'POST') {
      if (turns.length >= 2) reroutes.push(r.request().postDataJSON())
      turns.push(r.json())
    }
    if (!r.ok() || r.url().includes('/api/'))
      console.log(r.status(), new URL(r.url()).host, new URL(r.url()).pathname.slice(0, 40))
  })
  page.on('console', (m) => {
    if (m.type() === 'error') console.log(m.text().slice(0, 250))
  })
  await page.addInitScript((key) => localStorage.setItem('rendezvous-service-v1', JSON.stringify({ key })), serviceKey)
  await page.goto(site)
  const el = (id) => page.locator('#' + id)
  const click = (id) => el(id).click()
  const allow = async (id) => {
    await click(id)
    await page.locator('#consent [value=yes]').click()
  }
  await click('start')
  await el('where').fill('SW1A 0AA')
  await allow('online')
  await page
    .locator('#matches button')
    .filter({ hasText: /SW1A 0AA/ })
    .first()
    .click()
  assert.deepEqual(postcodeRequests, [new URL('../rendezvous/postal/SW.json.gz', site).href])
  await click('clear')
  for (const name of ['Soho, UK', 'Bloomsbury, UK']) {
    await el('where').fill(name)
    await page
      .locator('#matches button')
      .filter({ hasText: name.split(',')[0] })
      .first()
      .click()
  }
  await page.locator('.result').first().waitFor()
  await el('radius').selectOption('0')
  await allow('find')
  // Consent dialogs resolve asynchronously. Wait for the new result, since
  // the previous message can still be visible after the click returns.
  await el('lookup')
    .filter({ hasText: /places found · map data/ })
    .waitFor()
  console.log('Venues', await page.locator('.result-name b').allTextContents())
  await click('roads')
  assert.match(await el('disclosure').textContent(), /up to 25 destination/)
  await page.locator('#consent [value=yes]').click()
  await el('lookup').filter({ hasText: 'Road reach · Valhalla' }).waitFor()
  const roadStatus = await el('status').textContent()
  console.log(roadStatus, (await el('results').textContent()).slice(0, 140))
  assert.equal(await page.locator('path.road-reach').count(), 2)
  await page.locator('#steps details').nth(1).waitFor({ state: 'attached' })
  const trips = await Promise.all(turns)
  assert.equal(trips.length, 2)
  for (const { trip } of trips) {
    const manoeuvres = trip.legs[0].maneuvers
    assert.ok(
      manoeuvres.length && manoeuvres.every((m) => m.instruction?.trim()),
      'Valhalla must supply written directions',
    )
  }
  const instructions = await page
    .locator('#steps li button')
    .evaluateAll((els) => els.map((el) => el.firstChild?.textContent))
  assert.ok(
    instructions.length >= 2 && instructions.every((t) => /[a-z]{3,}/i.test(t)),
    'Expected written turn instructions',
  )
  console.log(instructions.length, 'mapped turns with written instructions')
  await page.locator('#steps li button').first().click()
  assert.equal(await el('turn-text').textContent(), instructions[0])
  assert.equal(await page.locator('.turn-arrow').count(), 1)
  await click('next-turn')
  assert.equal(await el('turn-text').textContent(), instructions[1])
  await click('previous-turn')
  assert.equal(await el('turn-text').textContent(), instructions[0])
  await click('close-turn')
  assert.ok(await el('turn-card').isHidden())
  assert.equal(turns.length, 2)
  console.log('Turn preview and return to the group passed')
  await allow('tiles')
  await page.waitForFunction(() => document.getElementById('basemap').dataset.ready)
  await el('desk').evaluate((e) => e.scrollIntoView({ block: 'center' }))
  if (process.env.CAPTURE) await page.screenshot({ path: process.env.CAPTURE + '/live.png' })
  console.log('Map', await el('map-note').textContent())
  assert.ok((await page.locator('.result').count()) >= 1)
  assert.equal(await page.locator('path.road-route').count(), 2)
  assert.ok([...seen].every((o) => o === new URL(site).origin))
  console.log('Only contacted', ...seen)
  assert.match(roadStatus, /Live travel times · [1-9]\d* of 25/)
  assert.deepEqual(
    matrices.map((m) => [m.sources.length, m.targets.length]),
    [[2, 25]],
  )
  assert.equal(await page.locator('#steps details').count(), 2)
  // Even with live street tiles behind the dialog, device movement must
  // stay on the independent journey map.
  await page.context().grantPermissions(['geolocation'])
  // Concurrent route responses can arrive in either order.
  const first = trips.find(({ trip }) => trip.legs[0].maneuvers[0].instruction === instructions[0])
  assert.ok(first, 'No matching journey for the first traveller')
  const start = first.trip.locations[0]
  await page.context().setGeolocation({ latitude: start.lat, longitude: start.lon, accuracy: 6 })
  await page.locator('#steps .follow-route').first().click()
  await el('guide').waitFor()
  assert.equal(await el('guide-turn').innerText(), instructions[0])
  await click('guide-next')
  assert.equal(await el('guide-turn').innerText(), instructions[1])
  const before = requestCount
  const groupCentre = await page.evaluate(() => window._map.getCenter())
  await allow('guide-start')
  await page.locator('.my-position').waitFor({ state: 'attached' })
  await el('guide-status').filter({ hasText: 'Following' }).waitFor()
  await page.context().setGeolocation({ latitude: start.lat + 0.005, longitude: start.lon, accuracy: 5 })
  await el('guide-status').filter({ hasText: 'Off route' }).waitFor()
  assert.deepEqual(await page.evaluate(() => window._map.getCenter()), groupCentre)
  assert.equal(requestCount, before)
  console.log('Isolated journey preview and simulated location sent no requests')
  await click('guide-stop')
  // Playwright's geolocation override emits an error between samples. Use a
  // separate simulated watch for a continuous pair of fixes at Oxford Circus.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'geolocation', {
      value: {
        watchPosition(report) {
          window.crossing = (longitude) =>
            report({
              coords: { latitude: 51.5154, longitude, accuracy: 5 },
              timestamp: Date.now(),
            })
          return 42
        },
        clearWatch() {
          delete window.crossing
        },
      },
    })
  })
  await allow('guide-start')
  await page.waitForFunction(() => !!window.crossing)
  await allow('guide-auto')
  await page.locator('#guide-auto[aria-pressed=true]').waitFor()
  await page.evaluate(() => window.crossing(-0.1414))
  await el('guide-status').filter({ hasText: 'Off route' }).waitFor()
  await page.waitForTimeout(4300)
  assert.equal(requestCount, before)
  await page.evaluate(() => window.crossing(-0.14142))
  await el('guide-status')
    .filter({ hasText: /^New route · Accuracy/ })
    .waitFor({ timeout: 25000 })
  assert.equal(requestCount, before + 1)
  assert.equal(reroutes.length, 1)
  assert.equal(reroutes[0].costing, 'pedestrian')
  assert.deepEqual(reroutes[0].locations[0], { lat: 51.5154, lon: -0.14142 })
  const changed = await turns[2]
  assert.equal(await el('guide-turn').innerText(), changed.trip.legs[0].maneuvers[0].instruction)
  assert.deepEqual(await page.evaluate(() => window._map.getCenter()), groupCentre)
  if (process.env.CAPTURE) await page.screenshot({ path: process.env.CAPTURE + '/detour.png' })
  await click('guide-stop')
  assert.equal(await el('guide-turn').innerText(), instructions[0])
  assert.equal(await el('guide-auto').getAttribute('aria-pressed'), 'false')
  await click('guide-close')
  await page.waitForFunction(() => !document.querySelector('#guide-map').childElementCount)
  console.log('Opt-in recovery sent one road request and preserved the group and original journey')
  await el('fairness').selectOption('min_total')
  await el('lookup').filter({ hasText: 'Reusing checked times' }).waitFor()
  assert.match(await el('status').textContent(), /of 25/)
  assert.equal(matrices.length, 1)
  assert.equal(turns.length, 3)
  assert.deepEqual(errors, [])
  console.log('Soho and Bloomsbury routes passed')
} finally {
  await browser?.close()
}
