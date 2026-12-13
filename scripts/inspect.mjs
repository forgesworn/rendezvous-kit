import { spawn } from 'node:child_process'
import { once } from 'node:events'
import assert from 'node:assert/strict'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const site = process.env.SITE_URL || 'http://127.0.0.1:48164/'
const server = process.env.SITE_URL
  ? null
  : spawn(process.execPath, ['scripts/preview.mjs'], { env: { ...process.env, PREVIEW_PORT: '48164' } })
let browser
try {
  if (server) await once(server.stdout, 'data')
  browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] })
  const context = await browser.newContext({
    viewport: { width: 1320, height: 910 },
    reducedMotion: 'reduce',
    permissions: ['clipboard-read', 'clipboard-write'],
  })
  const p = await context.newPage()
  const errors = [],
    contacts = []
  context.on('request', (r) => {
    if (/^http/.test(r.url()) && !r.url().startsWith(site)) contacts.push(r.url())
  })
  p.on('pageerror', (e) => {
    console.log(e)
    errors.push(e.message)
  })
  p.on('console', (m) => {
    if (['error', 'warning'].includes(m.type())) console.log(m.text().slice(0, 150))
  })
  p.setDefaultTimeout(90000)
  const el = (id) => p.locator('#' + id)
  const click = (id) => el(id).click()
  const shot = async (name) => {
    if (process.env.CAPTURE) await p.screenshot({ path: process.env.CAPTURE + '/' + name + '.png' })
  }
  await p.goto(site)
  await click('start')
  await el('planner').evaluate((e) => e.scrollIntoView())
  await shot('empty')
  await click('settings')
  await click('town')
  await p.waitForFunction(() => document.getElementById('stored').textContent !== 'Working…')
  console.log('Archive', await el('stored').textContent())
  await p.waitForFunction(() => document.getElementById('basemap').dataset.ready)
  await click('manual')
  for (const point of ['53.991,-1.54', '53.996,-1.532']) {
    await el('coords').fill(point)
    await click('add')
  }
  await p.locator('.result').first().waitFor()
  assert.equal(await el('radius').inputValue(), '0')
  await click('find')
  await p.waitForFunction(() => document.querySelector('#lookup').textContent.includes('places found'))
  assert.match(await el('lookup').textContent(), /saved map/)
  console.log(await el('lookup').textContent(), (await el('results').textContent()).slice(0, 110))
  await el('desk').evaluate((e) => e.scrollIntoView({ block: 'center' }))
  await shot('harrogate')
  await click('expand')
  await p.setViewportSize({ width: 390, height: 850 })
  await shot('phone')
  await click('handle')
  await shot('map-phone')
  await click('expand')
  await p.setViewportSize({ width: 1320, height: 910 })
  await click('settings')
  await click('save')
  await p.waitForFunction(
    () => document.getElementById('stored').textContent !== 'Working…',
    {},
    { timeout: 80000 },
  )
  console.log(await el('stored').textContent())
  assert.match(await el('stored').textContent(), /Saved the planner/)
  await context.setOffline(true)
  await p.reload()
  await click('settings')
  await click('load')
  await p.waitForFunction(() => document.getElementById('basemap').dataset.ready)
  await click('settings')
  await click('night')
  await p.waitForFunction(
    () => document.querySelector('#desk.night.has-vector #basemap[data-ready]') !== null,
  )
  await p.locator('.close').click()
  await el('desk').evaluate((e) => e.scrollIntoView())
  await shot('night')
  await click('manual')
  for (const point of ['53.991,-1.54', '53.996,-1.532']) {
    await el('coords').fill(point)
    await click('add')
  }
  await p.locator('.result').first().waitFor()
  await el('radius').selectOption('10000')
  await click('find')
  await el('lookup').filter({ hasText: 'places found · 10 km on device' }).waitFor()
  await click('direct')
  await el('from').fill('Oxford Street, London')
  await p.locator('#from-list [data-kind=street]').first().click()
  assert.equal(await el('from').inputValue(), 'Oxford Street, London')
  await el('from').fill('British Museum London')
  await p.locator('#from-list button').first().click()
  assert.equal(await el('from').inputValue(), 'British Museum')
  await click('custom')
  console.log('Offline search after reload', await el('lookup').textContent())
  await click('settings')
  await click('forget')
  await p.waitForFunction(() => document.getElementById('stored').textContent.includes('Deleted'))
  assert.equal(
    await p.evaluate(
      async () => (await caches.keys()).filter((k) => k.startsWith('rendezvous-shell:')).length,
    ),
    0,
  )
  assert.deepEqual(contacts, [])
  assert.deepEqual(errors, [])
  console.log('Local vector search, full screen, offline reload, theme, deletion passed')
} finally {
  await browser?.close()
  server?.kill()
}
