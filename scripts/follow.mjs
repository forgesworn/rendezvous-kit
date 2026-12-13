// Simulate a walk on a deterministic route. Nothing in this test needs a live service.
import { strict as assert } from 'node:assert'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const base = 'http://127.0.0.1:48176/'
const server = spawn(process.execPath, ['scripts/preview.mjs'], {
  env: { ...process.env, PREVIEW_PORT: '48176' },
})
let browser
try {
  await once(server.stdout, 'data')
  browser = await chromium.launch()
  for (const width of [1280, 320, 393]) {
    const context = await browser.newContext({
      viewport: { width, height: 825 },
      hasTouch: width < 500,
      reducedMotion: 'reduce',
    })
    const page = await context.newPage()
    page.setDefaultTimeout(30000)
    page.setDefaultNavigationTimeout(60000)
    const errors = [],
      contacts = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('request', (r) => {
      if (/^https?:/.test(r.url())) contacts.push(r.url())
    })
    await page.addInitScript(() => {
      window.calls = 0
      window.utterances = []
      Object.defineProperty(window, 'speechSynthesis', {
        value: {
          getVoices: () => [{ lang: 'en-GB', localService: true }],
          speak: (s) => window.utterances.push(s.text),
          cancel() {},
        },
      })
      Object.defineProperty(window, 'SpeechSynthesisUtterance', {
        value: class {
          constructor(text) {
            this.text = text
          }
        },
      })
      window.activeWatches = new Set()
      Object.defineProperty(navigator, 'geolocation', {
        configurable: true,
        value: {
          watchPosition(fix, error) {
            window.sendFix = (lat, lon, accuracy = 5) =>
              fix({ coords: { latitude: lat, longitude: lon, accuracy }, timestamp: Date.now() })
            window.failFix = () => error({ code: 1 })
            window.activeWatches.add(++window.calls)
            return window.calls
          },
          clearWatch(id) {
            window.activeWatches.delete(id)
          },
        },
      })
    })
    const el = (id) => page.locator('#' + id),
      click = (id) => el(id).click()
    const watches = () => page.evaluate(() => window.activeWatches.size)
    const fix = (...data) => page.evaluate((d) => window.sendFix(...d), data)
    const shot = async (name) => {
      if (process.env.CAPTURE)
        await page.screenshot({ path: process.env.CAPTURE + '/' + name + width + '.png' })
    }
    await page.goto(base + '#planner')
    await page.locator('#planner:not([inert])').waitFor()
    await page.evaluate(
      async (gap) => {
        const { openJourney } = await import('./journey.js')
        openJourney({
          version: 1,
          mode: 'walk',
          name: 'Market Square',
          endGap: gap,
          path: [
            [51.513, -0.13],
            [51.513, -0.128],
            [51.513, -0.126],
            [51.515, -0.126],
          ],
          steps: [
            { index: 0, street: 'High Street', text: 'Walk east on High Street.', minutes: 4 },
            { index: 2, street: 'Market Street', text: 'Turn left onto Market Street.', minutes: 3 },
            { index: 3, text: 'You have arrived.', minutes: 0 },
          ],
        })
      },
      width === 393 ? 200 : undefined,
    )
    assert.equal(await watches(), 0)
    await click('guide-next')
    assert.match(await el('guide-turn').innerText(), /Turn left/)
    await click('guide-prev')
    await shot('preview')
    assert.ok(await page.evaluate(() => document.querySelector('#guide').scrollWidth <= innerWidth))
    await click('guide-start')
    await page.locator('#consent [value=no]').click()
    assert.equal(await watches(), 0)
    await click('guide-start')
    await page.locator('#consent [value=yes]').click()
    await page.waitForFunction(() => window.activeWatches.size === 1)
    const initial = contacts.length
    const origin = await page.evaluate(() => window._map.getCenter())
    await fix(51.513, -0.128)
    assert.match(await el('guide-turn').innerText(), /Turn left/)
    assert.match(await el('guide-distance').innerText(), /1[23]\d m/)
    assert.ok(await page.locator('.guide-arrow').isVisible())
    assert.ok((await page.locator('.guide-street').count()) > 0)
    assert.ok(
      await page.evaluate(() => {
        const a = document.querySelector('.guide-arrow').getBoundingClientRect()
        return [...document.querySelectorAll('.guide-street')].every((label) => {
          const b = label.getBoundingClientRect()
          return a.bottom <= b.top || a.top >= b.bottom || a.left >= b.right || a.right <= b.left
        })
      }),
    )
    await shot('follow')
    await fix(51.515, -0.126, 120)
    assert.match(await el('guide-status').innerText(), /accuracy/i)
    await fix(51.516, -0.13)
    assert.match(await el('guide-status').innerText(), /off route/i)
    await fix(51.514, -0.126)
    assert.match(await el('guide-turn').innerText(), width === 393 ? /route ends/i : /arriv/i)
    assert.deepEqual(await page.evaluate(() => window._map.getCenter()), origin)
    assert.equal(contacts.length, initial)
    await click('guide-stop')
    assert.equal(await watches(), 0)
    await click('guide-start')
    await page.locator('#consent [value=yes]').click()
    await page.waitForFunction(() => window.activeWatches.size === 1)
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true })
      document.dispatchEvent(new Event('visibilitychange'))
      delete document.hidden
    })
    assert.equal(await watches(), 0)
    await fix(51.511, -0.122)
    assert.equal(await page.locator('.my-position').count(), 0)
    await click('guide-start')
    await page.locator('#consent [value=yes]').click()
    await page.waitForFunction(() => window.activeWatches.size === 1)
    await page.evaluate(() => window.failFix())
    assert.equal(await watches(), 0)
    assert.match(await el('guide-status').innerText(), /denied/i)
    if (width === 393) {
      await click('guide-save')
      await page.locator('#consent [value=yes]').click()
      await el('guide-status').filter({ hasText: 'Saved' }).waitFor({ timeout: 60000 })
      await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated')
      // Simulate a real outage even on engines that skip workers in offline emulation.
      const exit = once(server, 'exit')
      server.kill()
      await exit
      if (browser.browserType().name() !== 'webkit') await context.setOffline(true)
      await page.reload()
      await click('settings')
      await click('open-journey')
      await el('guide').waitFor()
      assert.equal(await el('guide-name').innerText(), 'Market Square')
      await click('guide-voice')
      assert.equal(await watches(), 0)
    }
    await click('guide-start')
    await page.locator('#consent [value=yes]').click()
    await page.waitForFunction(() => window.activeWatches.size === 1)
    await fix(51.515, -0.126)
    await fix(51.515, -0.126)
    if (width === 393) {
      assert.match(await el('guide-status').innerText(), /route ended/i)
      const spoken = await page.evaluate(() => window.utterances.at(-1))
      assert.match(spoken, /200 metres/)
      assert.doesNotMatch(spoken, /arrived/i)
      assert.match(await el('guide-turn').innerText(), /200 metres/)
      assert.doesNotMatch(await el('guide-turn').innerText(), /arriv/i)
    } else assert.match(await el('guide-status').innerText(), /arrived/i)
    assert.equal(await watches(), 0)
    await click('guide-close')
    await page.waitForFunction(() => document.querySelector('#guide-map').childElementCount === 0)
    if (width === 393) {
      await click('settings')
      // Journey storage is independent of optional map file access.
      await page.evaluate(async () => {
        const key = (await caches.keys()).find((k) => k.startsWith('rendezvous-journey:'))
        window.restoreFixture = async () => (await caches.open(key)).put('./saved-journey', Response.json({}))
      })
      await click('forget-journey')
      await el('journey-message').filter({ hasText: 'Deleted' }).waitFor()
      const keys = await page.evaluate(() => caches.keys())
      assert.ok(!keys.some((k) => k.startsWith('rendezvous-journey:')))
      assert.ok(keys.some((k) => k.startsWith('rendezvous-shell:')))
      await page.evaluate(async () => {
        await window.restoreFixture()
        Object.defineProperty(navigator.storage, 'getDirectory', {
          value: async () => {
            throw new Error('No file access')
          },
        })
      })
      await click('forget')
      await el('stored').filter({ hasText: 'Deleted offline planner and saved journey' }).waitFor()
      assert.match(await el('stored').innerText(), /could not verify map deletion/i)
      assert.deepEqual(
        await page.evaluate(async () => (await caches.keys()).filter((k) => k.startsWith('rendezvous-'))),
        [],
      )
    }
    assert.deepEqual(errors, [])
    assert.ok(contacts.every((url) => url.startsWith(base)))
    console.log(width, 'local guidance, consent, movement, errors, arrival and teardown passed')
    await context.close()
  }
} finally {
  await browser?.close()
  server.kill()
}
