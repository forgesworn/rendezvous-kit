// The planner and its service, against a loopback mock that enforces a fixture key. No live service is contacted.
// Set CAPTURE to a folder to also save screenshots of each state, in both colour schemes and two sizes.
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { INFO, KEY, pair, startPreview } from './preview.mjs'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const WRONG = 'wrongkey_'.repeat(4) + 'abcdefg'
assert.equal(WRONG.length, 43)
const postal = gzipSync(JSON.stringify([['SW1A 0AA', 'London', 51.501, -0.141]]))
const browser = await chromium.launch()
const sizes = [
  ['desktop', 1280, 840],
  ['phone', 390, 844],
]
try {
  for (const [name, width, height] of sizes) {
    for (const scheme of ['light', 'dark']) {
      const tag = name + '-' + scheme
      const shot = async (page, label) => {
        if (process.env.CAPTURE) await page.screenshot({ path: `${process.env.CAPTURE}/${tag}-${label}.png` })
      }
      const open = async (server, key) => {
        const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, reducedMotion: 'reduce' })
        const page = await context.newPage()
        page.setDefaultTimeout(10000)
        const outside = [],
          withKey = [],
          errors = []
        page.on('pageerror', (e) => errors.push(e.message))
        page.on('request', (r) => {
          const url = r.url()
          if (!/^https?:/.test(url)) return
          if (!url.startsWith(server.site)) outside.push(url)
          if (url.includes(KEY) || url.includes(WRONG)) errors.push('a key was put in an address: ' + url.replace(KEY, '<key>'))
        })
        await page.route(server.site + 'rendezvous/postal/*', (r) => {
          withKey.push({ url: r.request().url(), auth: r.request().headers().authorization })
          return r.fulfill({ status: 200, body: postal, headers: { 'content-type': 'application/octet-stream' } })
        })
        if (key) await pair(context, key)
        await page.goto(server.site + '#planner')
        await page.locator('#planner:not([inert])').waitFor()
        return { context, page, outside, withKey, errors }
      }
      const lookup = async (page) => {
        await page.locator('#start').click()
        await page.locator('#where').fill('SW1A 0AA')
        await page.locator('#online').click()
      }

      // 1. The published copy names no service and sends nothing, anywhere.
      {
        const server = await startPreview(0, { published: true })
        const { context, page, outside, errors } = await open(server)
        await page.locator('#service-footer').click()
        assert.ok(await page.locator('#service-published').isVisible())
        assert.ok(await page.locator('#service-connect').isHidden())
        assert.match(await page.locator('#service-published').innerText(), /published software[\s\S]*contacts no service[\s\S]*your own/)
        assert.ok((await page.locator('#service-guide').getAttribute('href')).endsWith('/navigation/docs/own-service.md'))
        await shot(page, 'published')
        await page.keyboard.press('Escape')
        await lookup(page)
        assert.ok(await page.locator('#service').evaluate((d) => d.open), 'the explanation opens instead of a consent')
        assert.ok(!(await page.locator('#consent').evaluate((d) => d.open)), 'no consent for a service that is not there')
        assert.equal(server.log.length, 0, 'the published copy called a service')
        assert.deepEqual(outside, [])
        assert.deepEqual(errors, [])
        await context.close()
        await server.close()
      }

      // 2. Served by a service, not connected: it explains, and nothing is sent to the service.
      {
        const server = await startPreview()
        const { context, page, outside, errors } = await open(server)
        assert.match(await page.locator('#service-line').innerText(), /No service is connected, so nothing is sent/)
        assert.equal(await page.locator('#valhalla').inputValue(), '', 'no service address is filled in')
        await lookup(page)
        assert.ok(await page.locator('#service').evaluate((d) => d.open))
        assert.ok(await page.locator('#service-connect').isVisible())
        assert.ok(!(await page.locator('#consent').evaluate((d) => d.open)))
        await page.locator('#service-typed summary').click()
        await shot(page, 'not-connected')
        assert.equal(server.log.length, 0, 'a request left before there was a service')
        assert.deepEqual(outside, [])
        assert.deepEqual(errors, [])

        // A link for another host is refused: the planner runs on the service that served it. Nothing is sent.
        await page.locator('#service-key').fill('https://other.example.org/#pair=' + KEY + '&service=%2Frendezvous%2F')
        await page.locator('#service-go').click()
        await page.locator('#service-status').filter({ hasText: /runs on one service/ }).waitFor()
        assert.ok(!(await page.locator('#consent').evaluate((d) => d.open)))
        await page.locator('#service-key').fill('too short')
        await page.locator('#service-go').click()
        await page.locator('#service-status').filter({ hasText: /key is not complete/ }).waitFor()
        assert.equal(server.log.length, 0)

        // 3. Connect asks first, then sends exactly one info.json request with the key.
        await page.locator('#service-address').fill(server.site + 'rendezvous/')
        await page.locator('#service-key').fill(KEY)
        await page.locator('#service-go').click()
        await page.locator('#consent').waitFor({ state: 'visible' })
        assert.match(await page.locator('#action').innerText(), /^Connect to 127\.0\.0\.1:\d+\?/)
        const text = await page.locator('#disclosure').innerText()
        assert.match(text, /Sent to: 127\.0\.0\.1/)
        assert.match(text, /Whoever runs this service sees/)
        assert.ok(!text.includes(KEY))
        await shot(page, 'connect-consent')
        assert.equal(server.log.length, 0, 'asked before sending')
        await page.locator('#consent [value=yes]').click()
        await page.locator('#service-ready').waitFor({ state: 'visible' })
        assert.equal(server.log.length, 1)
        assert.deepEqual([server.log[0].method, server.log[0].path, server.log[0].auth], ['GET', '/rendezvous/info.json', 'Bearer ' + KEY])
        assert.equal(server.log[0].referer, undefined)
        assert.equal(server.log[0].cookie, undefined)
        const dialog = await page.locator('#service').innerText()
        assert.ok(dialog.includes('Ending ' + KEY.slice(-4)) && !dialog.includes(KEY), 'the key is shown only by its last four')
        assert.match(dialog, /Postcodes[\s\S]*GeoNames/)
        assert.match(dialog, /the company hosting it/)
        assert.ok(!(await page.evaluate(() => document.body.innerHTML)).includes(KEY))
        assert.equal(await page.locator('#valhalla').inputValue(), server.site + 'rendezvous/api')
        await shot(page, 'connected')
        await page.keyboard.press('Escape')

        // Refusing sends nothing.
        // 4. Data requests carry the key, in a header only.
        await page.locator('#clear').click().catch(() => {})
        await lookup(page)
        await page.locator('#consent').waitFor({ state: 'visible' })
        assert.match(await page.locator('#disclosure').innerText(), /127\.0\.0\.1:\d+ \(your service\) receives only the postcode area SW/)
        await page.locator('#consent [value=yes]').click()
        await page.locator('#matches button').filter({ hasText: /SW1A 0AA/ }).first().waitFor()
        assert.equal(page.url().includes(KEY), false)
        const seen = (await page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name))).filter((u) => u.includes('/rendezvous/'))
        assert.ok(seen.some((u) => u.endsWith('/rendezvous/postal/SW.json.gz')))
        assert.deepEqual(errors, [])
        await context.close()
        await server.close()
      }
    }

    // Data requests carry the key: seen at the route, on a context paired before load.
    {
      const server = await startPreview()
      const { context, page, withKey, errors } = await open0(server)
      await page.locator('#start').click()
      await page.locator('#where').fill('SW1A 0AA')
      await page.locator('#online').click()
      await page.locator('#consent [value=yes]').click()
      await page.locator('#matches button').filter({ hasText: /SW1A 0AA/ }).first().waitFor()
      assert.deepEqual(withKey.map((r) => r.auth), ['Bearer ' + KEY])
      assert.equal(withKey[0].url, server.site + 'rendezvous/postal/SW.json.gz')
      assert.deepEqual(errors, [])
      await context.close()
      await server.close()
    }

    // 5. A wrong key shows the refused message and stores nothing.
    for (const scheme of ['light', 'dark']) {
      const server = await startPreview()
      const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, reducedMotion: 'reduce' })
      const page = await context.newPage()
      page.setDefaultTimeout(10000)
      await page.goto(server.site + '#planner')
      await page.locator('#planner:not([inert])').waitFor()
      await page.locator('#service-footer').click()
      await page.locator('#service-typed summary').click()
      await page.locator('#service-key').fill(WRONG)
      await page.locator('#service-go').click()
      await page.locator('#consent [value=yes]').click()
      await page.locator('#service-status').filter({ hasText: /did not accept this key/ }).waitFor()
      assert.equal(server.log.length, 1)
      assert.equal(server.log[0].auth, 'Bearer ' + WRONG)
      assert.equal(await page.evaluate(() => localStorage.getItem('rendezvous-service-v1')), null)
      assert.ok(await page.locator('#service-connect').isVisible(), 'still not connected')
      if (process.env.CAPTURE) await page.screenshot({ path: `${process.env.CAPTURE}/${name}-${scheme}-refused.png` })
      await context.close()
      await server.close()
    }

    // A pairing link opened in the page: the key leaves the address bar at once, and Connect still asks first.
    {
      const server = await startPreview()
      const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' })
      const page = await context.newPage()
      page.setDefaultTimeout(10000)
      await page.goto(server.site + '#pair=' + KEY + '&service=%2Frendezvous%2F')
      await page.locator('#consent').waitFor({ state: 'visible' })
      assert.ok(!page.url().includes(KEY) && !page.url().includes('#pair'), 'the key was left in the address')
      assert.match(await page.locator('#action').innerText(), /^Connect to 127\.0\.0\.1:\d+\?/)
      assert.equal(server.log.length, 0, 'asked before sending')
      await page.locator('#consent [value=yes]').click()
      await page.locator('#service-ready').waitFor({ state: 'visible' })
      assert.deepEqual(server.log.map((r) => [r.path, r.auth]), [['/rendezvous/info.json', 'Bearer ' + KEY]])
      assert.equal(page.url(), server.site)
      await context.close()
      await server.close()
    }

    // A key refused later, on a data request, is said so and offers to connect again.
    {
      const server = await startPreview()
      const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' })
      await pair(context, WRONG)
      const page = await context.newPage()
      page.setDefaultTimeout(10000)
      await page.goto(server.site + '#planner')
      await page.locator('#planner:not([inert])').waitFor()
      await page.locator('#start').click()
      await page.locator('#where').fill('SW1A 0AA')
      await page.locator('#online').click()
      await page.locator('#consent [value=yes]').click()
      await page.locator('#service-line').filter({ hasText: /did not accept this device/ }).waitFor()
      assert.equal(server.log.at(-1).auth, 'Bearer ' + WRONG)
      await context.close()
      await server.close()
    }
  }
  console.log('Published copy, no service, connect consent, keyed requests and a refused key passed')
} finally {
  await browser.close()
}

async function open0(server) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 840 }, reducedMotion: 'reduce' })
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  const withKey = [],
    errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route(server.site + 'rendezvous/postal/*', (r) => {
    withKey.push({ url: r.request().url(), auth: r.request().headers().authorization })
    return r.fulfill({ status: 200, body: postal, headers: { 'content-type': 'application/octet-stream' } })
  })
  await pair(context)
  await page.goto(server.site + '#planner')
  await page.locator('#planner:not([inert])').waitFor()
  return { context, page, withKey, errors }
}
