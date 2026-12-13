// An independent loopback relay. Neither the browser fixture nor the relay
// contacts any third-party server.
import { strict as assert } from 'node:assert'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const origin = 'http://127.0.0.1:48166'
const server = spawn(process.execPath, ['scripts/preview.mjs'], {
  env: { ...process.env, PREVIEW_PORT: '48166' },
})
const relay = spawn(process.execPath, ['examples/room.mjs'], {
  env: { ...process.env, ORIGIN: origin, PORT: '0' },
})
let browser
try {
  const [, [data]] = await Promise.all([once(server.stdout, 'data'), once(relay.stdout, 'data')])
  const url = 'http://127.0.0.1:' + data.toString().trim().split(' ').at(-1)
  browser = await chromium.launch()
  const pages = [],
    packets = [],
    errors = []
  async function visit(link) {
    const page = await browser.newPage({
      reducedMotion: 'reduce',
      permissions: ['clipboard-read', 'clipboard-write'],
    })
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('request', (req) => {
      if (req.url().startsWith(url)) packets.push([req.url(), req.postData()])
    })
    page.setDefaultTimeout(60000)
    await page.goto(link)
    await page.locator('#planner:not([inert])').waitFor()
    pages.push(page)
    return page
  }
  async function add(page, point) {
    await page.locator('#manual').click()
    await page.locator('#coords').fill(point)
    await page.locator('#add').click()
  }
  async function connect(page) {
    await page.locator('#sync summary').click()
    await page.locator('#relay').fill(url)
    await page.locator('#connect').click()
  }
  const host = await visit(origin)
  await add(host, '53.98765, -1.54')
  await host.locator('#invite').click()
  await host.waitForFunction(() => document.getElementById('invited').textContent.includes('Copied'))
  const invitation = await host.evaluate(() => navigator.clipboard.readText())
  const guest = await visit(invitation)
  assert.deepEqual(packets, [])
  await connect(host)
  await connect(guest)
  await add(guest, '53.990123, -1.536')
  await guest.locator('#reply').click()
  await guest.waitForFunction(() => document.getElementById('replied').textContent.includes('Sent to'))
  await host.waitForFunction(() => document.querySelectorAll('.traveller').length === 2)
  await host.bringToFront()
  await host.locator('#when').fill('2034-01-02T09:00')
  await host.locator('#finalise').click()
  await guest.waitForFunction(() => document.getElementById('meeting').textContent.includes('2034'))
  assert.equal(packets.filter(([, body]) => body).length, 2)
  const payload = JSON.stringify(packets)
  for (const part of ['53.98765', '53.990123', '2034', invitation.split('#invite=')[1].split('.')[0]])
    assert.ok(!payload.includes(part))
  assert.equal((await fetch(packets[0][0], { headers: { origin: 'https://example.org' } })).status, 403)
  for (const p of pages) await p.locator('#connect').click()
  assert.deepEqual(errors, [])
  console.log('Two independent browsers synced an encrypted reply and meeting through a temporary relay')
} finally {
  await browser?.close()
  server.kill()
  relay.kill()
}
