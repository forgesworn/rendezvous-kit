// Manual smoke with public landmarks only. Never run this against personal data in CI.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const site = process.env.SITE_URL || 'http://127.0.0.1:48165/'
const server = process.env.SITE_URL
  ? null
  : spawn(process.execPath, ['scripts/preview.mjs'], { env: { ...process.env, PREVIEW_PORT: '48165' } })
let browser
try {
  if (server) await once(server.stdout, 'data')
  browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] })
  const page = await browser.newPage({ viewport: { width: 1300, height: 900 }, reducedMotion: 'reduce' })
  page.setDefaultTimeout(90000)
  const errors = []
  page.on('pageerror', (e) => {
    errors.push(e.message)
    console.log(e.message)
  })
  page.on('requestfailed', (r) => {
    if (r.failure()?.errorText !== 'net::ERR_ABORTED')
      console.log('failed', new URL(r.url()).host, r.failure()?.errorText)
  })
  page.on('response', (r) => {
    if (!r.ok() || r.url().includes('valhalla') || r.url().includes('photon'))
      console.log(r.status(), new URL(r.url()).host, new URL(r.url()).pathname.slice(0, 40))
  })
  page.on('console', (m) => {
    if (m.type() === 'error') console.log(m.text().slice(0, 250))
  })
  await page.goto(site)
  const el = (id) => page.locator('#' + id)
  const click = (id) => el(id).click()
  const allow = async (id) => {
    await click(id)
    await page.locator('#consent [value=yes]').click()
  }
  const wait = async (id, busy) => {
    await page.waitForFunction(
      ([id, busy]) => {
        const text = document.getElementById(id).textContent
        return !!text && !text.includes(busy)
      },
      [id, busy],
    )
    console.log(id, (await el(id).textContent()).slice(0, 130))
  }
  await click('start')
  await el('where').fill('Harrogate')
  await allow('online')
  await wait('guidance', 'Searching')
  await page
    .locator('#matches button')
    .filter({ hasText: /Harrogate/ })
    .first()
    .click()
  await click('manual')
  if (!(await page.locator('.traveller').count())) {
    await el('coords').fill('53.992, -1.537')
    await click('add')
  }
  await el('coords').fill('53.9951, -1.5465')
  await click('add')
  await page.locator('.result').first().waitFor()
  await allow('find')
  await wait('lookup', 'Looking')
  console.log('Venues', await page.locator('.result-name b').allTextContents())
  await allow('roads')
  await wait('lookup', 'Checking')
  const roadStatus = await el('status').textContent()
  console.log(roadStatus, (await el('results').textContent()).slice(0, 140))
  if (roadStatus.includes('Live')) {
    await allow('directions')
    await wait('steps', 'Getting')
    await page.waitForFunction(
      () =>
        document.querySelectorAll('#steps details').length === 2 ||
        document.getElementById('steps').textContent.includes('unavailable'),
    )
  }
  await allow('tiles')
  await page.waitForFunction(() => document.getElementById('basemap').dataset.ready)
  await el('desk').evaluate((e) => e.scrollIntoView({ block: 'center' }))
  if (process.env.CAPTURE) await page.screenshot({ path: process.env.CAPTURE + '/live.png' })
  console.log('Map', await el('map-note').textContent())
  assert.equal(await page.locator('.result').count(), 5)
  assert.match(roadStatus, /Live travel times · [1-5]/)
  assert.equal(await page.locator('#steps details').count(), 2)
  assert.deepEqual(errors, [])
  console.log('Live landmarks passed')
} finally {
  await browser?.close()
  server?.kill()
}
