// Synthetic venue and route replies stay inside this browser.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { encodeLine } from './route-fixture.mjs'

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const site = 'http://127.0.0.1:48191/'
const endpoint = 'https://dl.forgesworn.dev/rendezvous/api/route'
const server = spawn(process.execPath, ['scripts/preview.mjs'], {
  env: { ...process.env, PREVIEW_PORT: '48191' },
})
let browser
try {
  await once(server.stdout, 'data')
  browser = await chromium.launch()
  for (const width of [1280, 390, 320]) {
    const page = await browser.newPage({
      viewport: { width, height: width === 320 ? 650 : 840 },
      hasTouch: width < 500,
      reducedMotion: 'reduce',
    })
    page.setDefaultTimeout(12000)
    const contacts = [],
      errors = [],
      locations = []
    let loads = 0
    page.on('pageerror', (e) => errors.push(e.message))
    await page.route('**/*', async (r) => {
      const url = r.request().url()
      if (url === site + 'map/venues.json.gz') {
        loads++
        return r.fulfill({
          json: [
            [
              'River Glass Hall',
              'theatre',
              5151010,
              -11240,
              [
                [5151040, -11240, 'main'],
                [5150980, -11140, 'entrance'],
                [5151041, -11241, 'entrance'],
              ],
            ],
            [
              'Beacon Grove',
              'park',
              5151942,
              -12750,
              [
                [5151942, -12910, 'gate'],
                [5151942, -12570, 'gate'],
              ],
              '|R?BpA{_@JwHiA?SFsD~YIfNdD?V',
            ],
          ],
        })
      }
      if (url.startsWith(site) || url.startsWith('blob:' + site)) return r.continue()
      contacts.push(url)
      if (url !== endpoint) return r.abort()
      const body = r.request().postDataJSON()
      if (!body?.locations) return r.abort()
      const [a, b] = body.locations
      locations.push(body.locations)
      return r.fulfill({
        json: {
          trip: {
            summary: { length: 1.4, time: 700 },
            legs: [
              {
                shape: encodeLine([a, b]),
                maneuvers: [
                  { instruction: 'Head north.', time: 700, begin_shape_index: 0 },
                  { instruction: 'Finish.', time: 0, begin_shape_index: 1 },
                ],
              },
            ],
          },
        },
      })
    })
    const el = (id) => page.locator('#' + id)
    const click = (id) => el(id).click()
    const shot = async (name) => {
      if (process.env.CAPTURE)
        await page.screenshot({ path: process.env.CAPTURE + '/' + name + width + '.png' })
    }
    async function find(id, name) {
      await el(id).fill(name)
      await page
        .locator('#' + id + '-list button')
        .filter({ hasText: name })
        .first()
        .click()
    }
    await page.goto(site + '#route')
    await el('solo').waitFor()
    await find('from', 'River Glass Hall')
    await find('to', 'Beacon Grove')
    assert.equal(await el('from-access').inputValue(), '1')
    assert.equal(await el('to-access').inputValue(), '0')
    await click('reverse')
    assert.equal(await el('to-access').inputValue(), '1')
    await click('reverse')
    await el('to-access').selectOption('1')
    await click('to-view')
    await el('access-done').waitFor()
    assert.equal(await page.locator('.venue-outline').count(), 1)
    await shot('inspect')
    const gate = page.locator('.door-pin[aria-label*="Gate 2"]')
    if (width < 500) await gate.tap()
    else await gate.press('Enter')
    assert.equal(await el('to-access').inputValue(), '2')
    assert.equal(await el('to').inputValue(), 'Beacon Grove')
    await click('access-done')
    assert.equal(await page.locator('.venue-outline').count(), 0)
    await shot('chosen')
    assert.ok(
      await page.evaluate(
        () =>
          document.querySelector('#sheet').scrollWidth <= document.querySelector('#sheet').clientWidth + 1,
      ),
    )
    assert.equal(contacts.length, 0)
    await click('get-routes')
    await page.locator('#consent [value=yes]').click()
    await el('start-trip').waitFor()
    assert.deepEqual(contacts, [endpoint, endpoint, endpoint])
    assert.deepEqual(errors, [])
    for (const points of locations)
      assert.deepEqual(points, [
        { lat: 51.5104, lon: -0.1124 },
        { lat: 51.51942, lon: -0.1257 },
      ])
    await click('start-trip')
    await el('guide').waitFor()
    assert.match(await el('guide-name').innerText(), /Beacon Grove · Gate · 125 m E of pin/)
    await click('guide-close')
    await el('guide').waitFor({ state: 'hidden' })
    await click('from-view')
    await shot('nearby')
    const buttons = await page.locator('.door-pin').evaluateAll((pins) =>
      pins.map((pin) => {
        const { x, y, width, height } = pin.getBoundingClientRect()
        return [x + width / 2, y + height / 2]
      }),
    )
    assert.equal(buttons.length, 4)
    for (const [i, [x, y]] of buttons.entries()) {
      for (const [u, v] of buttons.slice(i + 1))
        assert.ok(Math.hypot(x - u, y - v) >= 37, 'Overlapping doors')
    }
    await click('access-done')
    assert.ok(await el('start-trip').isVisible())
    await el('from-access').selectOption('0')
    assert.ok(await el('start-trip').isHidden())
    assert.equal(await page.locator('path.solo-road').count(), 0)
    await el('from').fill('51.5101,-0.1124')
    assert.ok(await el('from-access').isHidden())
    await click('to-view')
    await click('solo-clear')
    assert.equal(await page.locator('.door-pin').count(), 0)
    assert.equal(await el('to-access').locator('option').count(), 0)
    {
      await click('custom')
      await findStart('Soho, UK')
      await findStart('Bloomsbury, UK')
      await el('kind').selectOption('park,garden,playground')
      await click('find')
      await el('picked').filter({ hasText: 'Beacon Grove' }).waitFor()
      await click('review-entrances')
      assert.equal(await el('to-access').inputValue(), '0')
      await el('to-access').selectOption('2')
      assert.equal(await page.locator('.venue-outline').count(), 1)
      const times = await page.locator('#door-times li').allTextContents()
      assert.equal(times.length, 2)
      assert.ok(times.every((t) => /^[AB] .*min/.test(t)))
      await shot('meeting')
      await click('access-done')
      assert.equal(await el('picked').innerText(), 'Beacon Grove')
      assert.equal(await el('door-times').textContent(), '')
      await click('review-entrances')
      assert.equal(await el('to-access').inputValue(), '0')
      await el('to-access').selectOption('2')
      await click('use-place')
      await el('picked').filter({ hasText: 'Beacon Grove · Gate · 125 m E of pin' }).waitFor()
      const chosenTimes = await page.locator('.result[aria-pressed=true] .time').allTextContents()
      assert.deepEqual(
        times.map((t) => t.replaceAll(' ', '')),
        chosenTimes.map((t) => t.replaceAll(' ', '')),
      )
      assert.match(await el('code').textContent(), /-0\.1257/)
      assert.doesNotMatch(await el('code').textContent(), /access|-0\.1291/)
      // Read the invitation back from a test clipboard that never leaves this page.
      await page.evaluate(() => {
        Object.defineProperty(navigator, 'clipboard', {
          value: {
            writeText: async (text) => {
              window.invitation = text
            },
          },
        })
      })
      await click('invite')
      await page.waitForFunction(() => window.invitation?.includes('#invite='))
      const shared = await page.evaluate(async () => {
        const [key, data] = window.invitation.split('#invite=')[1].split('.')
        const { open } = await import('./session.js')
        return (await open(data, key, 'invite')).places
      })
      assert.deepEqual(shared, [['Beacon Grove · Gate · 125 m E of pin', 51.51942, -0.1257, 'park']])
      await click('review-entrances')
      assert.equal(await el('to-access').inputValue(), '2')
      await el('to-access').selectOption('0')
      await click('use-place')
      await el('picked')
        .filter({ hasText: /^Beacon Grove$/ })
        .waitFor()
      await click('direct')
      await find('to', 'Beacon Grove')
      await el('to-access').selectOption('1')
      await click('use-place')
      await el('picked').filter({ hasText: 'Beacon Grove · Gate · 111 m W of pin' }).waitFor()
      assert.equal(await page.locator('.traveller').count(), 2)
      assert.equal(await el('to').inputValue(), '')
      assert.doesNotMatch(await el('people').innerText(), /Beacon|River/)
    }
    async function findStart(name) {
      await el('where').fill(name)
      await page.locator('#matches button').first().click()
    }
    assert.equal(contacts.length, 3)
    assert.equal(loads, 1)
    assert.deepEqual(errors, [])
    await page.close()
    console.log(width, 'entrance selection, privacy, journey, group times, invitation and reset passed')
  }
} finally {
  await browser?.close()
  server.kill()
}
