// Pass the optional Playwright module path or use a locally installed copy.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const server = process.env.SITE_URL ? null : spawn(process.execPath, ['scripts/preview.mjs'])
let browser
try {
  if (server)
    await Promise.race([
      once(server.stdout, 'data'),
      once(server, 'exit').then(() => {
        throw Error('Preview stopped')
      }),
    ])
  browser = await chromium.launch()
  for (const width of [1366, 393]) {
    const page = await browser.newPage({
      viewport: { width, height: 840 },
      reducedMotion: 'reduce',
      permissions: ['clipboard-read', 'clipboard-write'],
    })
    page.setDefaultTimeout(60000)
    const errors = []
    const offsite = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.route('https://tile.openstreetmap.org/**', (route) => {
      offsite.push(route.request().url())
      return route.fulfill({ status: 204 })
    })
    await page.goto(process.env.SITE_URL || 'http://127.0.0.1:48162/')
    const el = (s) => page.locator(s)
    const slider = async (id, value) =>
      el('#' + id).evaluate((e, v) => {
        e.value = v
        e.dispatchEvent(new Event('input'))
      }, value)
    await el('#planner:not([inert])').waitFor()
    assert.equal(await el('.example').count(), 12)
    await el('#show').click()
    for (const id of await el('#scenario option').evaluateAll((els) => els.map((el) => el.value))) {
      await el('#scenario').selectOption(id)
      assert.ok((await el('#status').textContent()).includes('places within'))
      if (id === 'taveuni') assert.ok(await page.evaluate(() => window._map.getZoom() > 9))
    }
    await el('#scenario').selectOption('east-midlands')
    assert.match(await el('#status').textContent(), /Carol \+6 min unlocks Kegworth/)
    await el('#status button').first().click()
    assert.equal(await el('.result').count(), 1)
    assert.match(await el('#budget-value').textContent(), /66/)
    await slider('budget', 76)
    assert.equal(await el('.result').count(), 4)
    await el('#scenario').selectOption('london')
    await el('#comparison button').nth(1).click()
    assert.equal(await el('#fairness').inputValue(), 'min_total')
    assert.match(await el('#map-title').textContent(), /Flat Iron/)
    await el('#play').click()
    await page.waitForFunction(() => Number(document.getElementById('progress').value) > 0)
    await slider('progress', 800)
    assert.ok((await el('#clock').textContent()) !== '0 min')
    await el('#votes select').first().selectOption('0')
    assert.match(await el('#vote-total').textContent(), /Flat Iron/)
    await el('#make-local').click()
    await el('.result').first().waitFor()
    assert.equal(await el('#tiles').getAttribute('aria-pressed'), 'false')
    await el('.weight').first().selectOption('2')
    await el('#people select').first().selectOption('cycle')
    await el('#precision summary').click()
    await el('#cautious').check()
    await el('#personal summary').click()
    await el('#personal-point').fill('51.513198, -0.143076')
    await el('#estimate').click()
    await page.waitForFunction(() => document.getElementById('personal-result').textContent.includes('min'))
    assert.equal(await el('#personal-point').inputValue(), '')
    await el('#share-plan').click()
    await page.waitForFunction(() =>
      document.getElementById('share-message').textContent.includes('Area link ready'),
    )
    const link = await page.evaluate(() => navigator.clipboard.readText())
    assert.ok(!link.includes('Alice') && !link.includes('51.4613') && !link.includes('51.513198'))
    await el('#transfer summary').click()
    const png = await el('#transfer img').evaluate(async (img) => {
      await img.decode()
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 420
      const ctx = canvas.getContext('2d')
      ctx.drawImage(img, 0, 0, 420, 420)
      const rgba = ctx.getImageData(0, 0, 420, 420).data
      return Array.from({ length: 420 * 420 }, (_, i) => rgba[4 * i])
    })
    const { decode } = await import('@forgesworn/qr')
    assert.equal(
      decode({ data: Uint8ClampedArray.from(png.flatMap((c) => [c, c, c, 255])), width: 420, height: 420 })
        ?.text,
      link,
    )
    const group = JSON.parse(new URLSearchParams(new URL(link).hash.slice(1)).get('group'))
    assert.ok(group.every(([hash]) => hash.length <= 6))
    offsite.length = 0
    await page.goto(link)
    await page.reload()
    await el('#planner:not([inert])').waitFor()
    assert.equal(await el('#tiles').getAttribute('aria-pressed'), 'false')
    assert.equal(await el('.weight').first().inputValue(), '2')
    assert.equal(await el('#people select').first().inputValue(), 'cycle')
    assert.equal(await el('#cautious').isChecked(), true)
    assert.equal(offsite.length, 0)
    await el('#show').click()
    await el('#scenario').selectOption('taveuni')
    await el('.result').first().waitFor()
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    assert.deepEqual(errors, [])
    console.log(width, 'browser checks passed')
    if (process.env.CAPTURE)
      await page.screenshot({ path: process.env.CAPTURE + '/rv-' + width + '.png', fullPage: true })
    await page.close()
  }
} finally {
  await browser?.close()
  server?.kill()
}
