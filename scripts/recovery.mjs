// Simulated fixes, local voices and a private router fixture. No real coordinates leave this browser.
import { strict as assert } from 'node:assert'
import { pair, startPreview } from './preview.mjs'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const server = await startPreview()
const base = server.site
let browser
try {
  browser = await chromium.launch()
  const page = await browser.newPage({
    viewport: { width: 320, height: 690 },
    hasTouch: true,
    reducedMotion: 'reduce',
  })
  const errors = [],
    leaked = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (r) => {
    if (r.request().url().startsWith(base)) return r.continue()
    leaked.push(r.request().url())
    return r.abort()
  })
  await page.addInitScript(() => {
    const local = { localService: true, lang: 'en-GB', name: 'Local' }
    const remote = { localService: false, lang: 'en-GB', name: 'Hosted' }
    window.voices = [remote]
    window.words = []
    window.cancelled = 0
    Object.defineProperty(window, 'speechSynthesis', {
      value: {
        getVoices: () => window.voices,
        speak: (s) => window.words.push([s.voice?.name, s.text]),
        cancel: () => window.cancelled++,
      },
    })
    window.enableLocal = () => window.voices.push(local)
    Object.defineProperty(window, 'SpeechSynthesisUtterance', {
      value: class {
        constructor(text) {
          this.text = text
        }
      },
    })
    Object.defineProperty(navigator, 'geolocation', {
      value: {
        watchPosition(fn) {
          window.fix = (latitude, longitude, accuracy = 6, age = 0) =>
            fn({ coords: { latitude, longitude, accuracy }, timestamp: Date.now() - age })
          return 42
        },
        clearWatch() {
          window.fix = null
        },
      },
    })
    window.sent = []
    const fetch = window.fetch
    window.fetch = (url, opts) => {
      if (!String(url).endsWith('/api/route')) return fetch(url, opts)
      window.sent.push({
        url,
        body: JSON.parse(opts.body),
        method: opts.method,
        redirect: opts.redirect,
        credentials: opts.credentials,
        cache: opts.cache,
        referrerPolicy: opts.referrerPolicy,
      })
      return new Promise((resolve) => {
        window.lastSignal = opts.signal
        window.answer = (bad = false, toll = false, alternate = false) => {
          const [from, to] = JSON.parse(opts.body).locations
          let lat = 0,
            lon = 0
          const encode = (n) => {
            n = n < 0 ? ~(n << 1) : n << 1
            let s = ''
            while (n >= 32) {
              s += String.fromCharCode((32 | (n & 31)) + 63)
              n >>= 5
            }
            return s + String.fromCharCode(n + 63)
          }
          const encodePath = (middle) => {
            lat = lon = 0
            return [from, middle, bad ? { lat: 0, lon: 0 } : to]
              .map((p) => {
                const x = Math.round(p.lat * 1e6),
                  y = Math.round(p.lon * 1e6)
                const v = encode(x - lat) + encode(y - lon)
                lat = x
                lon = y
                return v
              })
              .join('')
          }
          const shape = encodePath({ lat: from.lat, lon: to.lon })
          const maneuvers = ['Head east on New Street.', 'Turn right.', 'Arrive.'].map((instruction, i) => ({
            instruction,
            begin_shape_index: i,
            end_shape_index: Math.min(i + 1, 2),
            time: i === 2 ? 0 : 60,
          }))
          resolve(
            Response.json({
              trip: { summary: { time: 120, length: 1, has_toll: toll }, legs: [{ shape, maneuvers }] },
              ...(alternate
                ? {
                    alternates: [
                      {
                        trip: {
                          summary: { time: 120, length: 1, has_toll: false },
                          legs: [
                            {
                              shape: encodePath({ lat: to.lat, lon: from.lon }),
                              maneuvers: maneuvers.map((m, i) =>
                                i ? m : { ...m, instruction: 'Use South Street.' },
                              ),
                            },
                          ],
                        },
                      },
                    ],
                  }
                : {}),
            }),
          )
        }
      })
    }
  })
  const el = (id) => page.locator('#' + id)
  const click = (id) => el(id).click()
  const consent = async (id, yes = true) => {
    await click(id)
    assert.match(await el('disclosure').innerText(), /127\.0\.0\.1.*your service/)
    await page.locator('#consent [value=' + (yes ? 'yes' : 'no') + ']').click()
    await el('consent').waitFor({ state: 'hidden' })
  }
  const send = (...data) => page.evaluate((d) => window.fix(...d), data)
  const count = () => page.evaluate(() => window.sent.length)
  const shot = async (name) => {
    if (process.env.CAPTURE) await page.screenshot({ path: process.env.CAPTURE + '/' + name + '.png' })
  }
  const start = async () => {
    await click('guide-start')
    await page.locator('#consent [value=yes]').click()
    await page.waitForFunction(() => window.fix != null)
  }
  await pair(page)
  await page.goto(base + '#planner')
  await page.locator('#planner:not([inert])').waitFor()
  await page.evaluate(async () => {
    const { openJourney } = await import('./journey.js')
    openJourney({
      version: 1,
      mode: 'walk',
      name: 'Town Hall',
      path: [
        [51.51, -0.13],
        [51.51, -0.126],
        [51.515, -0.126],
      ],
      steps: [
        { index: 0, text: 'Head east.', minutes: 4 },
        { index: 1, text: 'Turn left onto Main Street.', minutes: 6 },
        { index: 2, text: 'Arrive.', minutes: 0 },
      ],
    })
  })
  await el('guide-voice').waitFor({ timeout: 4000 })
  await click('guide-voice')
  await el('guide-audio')
    .filter({ hasText: /local English voice/i })
    .waitFor()
  assert.deepEqual(await page.evaluate(() => window.words), [])
  await page.evaluate(() => window.enableLocal())
  await click('guide-voice')
  await click('guide-next')
  assert.deepEqual(await page.evaluate(() => window.words), [
    ['Local', 'Head east.'],
    ['Local', 'Turn left onto Main Street.'],
  ])
  await start()
  await send(51.51, -0.129)
  await send(51.51, -0.129)
  assert.equal(await page.evaluate(() => window.words.length), 3)
  assert.match(await page.evaluate(() => window.words.at(-1)[1]), /metres.*Turn left/)
  await send(51.51, -0.126)
  await send(51.51005, -0.126)
  const spoken = await page.evaluate(() => window.words.length)
  await send(51.51, -0.12602)
  await send(51.51004, -0.126)
  assert.equal(await page.evaluate(() => window.words.length), spoken)
  assert.match(await el('guide-turn').innerText(), /Arrive at Town Hall/)
  await send(51.516, -0.13)
  assert.equal(await count(), 0)
  assert.equal(await el('guide-auto').getAttribute('aria-pressed'), 'false')
  assert.match(await el('guide-turn').innerText(), /298 m east/)
  assert.ok(await page.locator('.guide-nearest').isVisible())
  await shot('away')
  await click('guide-fit')
  await click('guide-centre')
  await consent('guide-reroute', false)
  await consent('guide-auto', false)
  assert.equal(await count(), 0)
  await send(51.516, -0.13, 60)
  assert.equal(await el('guide-reroute').isVisible(), false)
  await consent('guide-auto')
  await page.locator('#guide-auto[aria-pressed=true]').waitFor({ timeout: 4000 })
  assert.match(await el('guide-label').innerText(), /Your service/i)
  await send(51.516, -0.13, 6, 5000)
  assert.equal(await count(), 0)
  await send(51.516, -0.13)
  await page.waitForFunction(() => window.sent.length === 1)
  const request = await page.evaluate(() => window.sent[0])
  assert.equal(request.url, server.site + 'rendezvous/api/route')
  assert.equal(request.credentials, 'omit')
  assert.equal(request.redirect, 'error')
  assert.equal(request.cache, 'no-store')
  assert.equal(request.referrerPolicy, 'no-referrer')
  assert.equal(request.method, 'POST')
  assert.equal(request.body.costing, 'pedestrian')
  assert.deepEqual(request.body.locations, [
    { lat: 51.516, lon: -0.13 },
    { lat: 51.515, lon: -0.126 },
  ])
  assert.ok(!JSON.stringify(request.body).includes('Town Hall'))
  await send(51.516, -0.13)
  assert.equal(await count(), 1)
  await send(51.51, -0.13)
  assert.equal(await page.evaluate(() => window.lastSignal.aborted), true)
  await page.evaluate(() => window.answer())
  assert.equal(await el('guide-turn').innerText(), 'Head east.')
  await click('guide-auto')
  await send(51.516, -0.13)
  await consent('guide-reroute')
  await page.waitForFunction(() => window.sent.length === 2)
  await page.evaluate(() => window.answer(true))
  await el('guide-status')
    .filter({ hasText: /could not/i })
    .waitFor()
  await consent('guide-reroute')
  await page.waitForFunction(() => window.sent.length === 3)
  await page.evaluate(() => window.answer())
  await el('guide-turn').filter({ hasText: 'Head east on New Street.' }).waitFor()
  assert.equal(await el('guide-reroute').isVisible(), false)
  await shot('recovered')
  await click('guide-stop')
  assert.match(await el('guide-label').innerText(), /on this device/i)
  assert.equal(await el('guide-turn').innerText(), 'Head east.')
  await start()
  await consent('guide-auto')
  await page.locator('#guide-auto[aria-pressed=true]').waitFor({ timeout: 4000 })
  await send(51.516, -0.13, 6, 5000)
  await send(51.516, -0.13)
  await page.waitForFunction(() => window.sent.length === 4)
  await page.evaluate(() => window.answer())
  await el('guide-turn').filter({ hasText: 'Head east on New Street.' }).waitFor()
  await send(51.511, -0.128, 6, 5000)
  await send(51.511, -0.128)
  assert.equal(await count(), 4)
  await consent('guide-reroute')
  await page.waitForFunction(() => window.sent.length === 5)
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    document.dispatchEvent(new Event('visibilitychange'))
    delete document.hidden
    window.answer()
  })
  assert.equal(await page.evaluate(() => window.lastSignal.aborted && !window.fix), true)
  assert.equal(await el('guide-auto').getAttribute('aria-pressed'), 'false')
  assert.equal(await el('guide-turn').innerText(), 'Head east.')
  assert.ok(
    await page.evaluate(() => window.cancelled > 0 && window.words.every(([name]) => name === 'Local')),
  )
  await page.evaluate(() => {
    document.querySelector('#valhalla').value = 'https://example.test/custom'
  })
  await start()
  await send(51.516, -0.13, 6, 5000)
  await send(51.516, -0.13)
  assert.equal(await count(), 5)
  assert.ok(await el('guide-auto').isHidden())
  assert.ok(await el('guide-reroute').isHidden())
  await click('guide-close')
  await page.waitForFunction(() => !document.querySelector('#guide-map').childElementCount)
  // A sparse update may jump across a short leg between two junctions.
  await page.evaluate(async () => {
    const { openJourney } = await import('./journey.js')
    openJourney({
      version: 1,
      name: 'Town Hall',
      mode: 'cycle',
      path: [
        [51.51, -0.13],
        [51.51, -0.126],
        [51.51006, -0.126],
        [51.51006, -0.12],
      ],
      steps: [
        { index: 0, text: 'Head east.', minutes: 1 },
        { index: 1, text: 'Turn left.', minutes: 0.02 },
        { index: 2, text: 'Turn right onto High Street.', minutes: 2 },
        { index: 3, text: 'Arrive.', minutes: 0 },
      ],
    })
  })
  await click('guide-voice')
  await start()
  await send(51.51, -0.1265)
  assert.match(await el('guide-turn').innerText(), /Turn left\..*Then.*7 m.*Turn right onto High Street\./s)
  assert.match(await page.evaluate(() => window.words.at(-1)[1]), /Turn left\. Then in 7 metres, Turn right/)
  await shot('junction')
  await send(51.51006, -0.1258)
  assert.doesNotMatch(await el('guide-turn').innerText(), /Then/)
  await click('guide-close')
  await page.waitForFunction(() => !document.querySelector('#guide-map').childElementCount)
  // A restored drive retains the filters for each explicit or automatic reroute.
  await page.evaluate(async (api) => {
    document.querySelector('#valhalla').value = api
    const { openJourney } = await import('./journey.js')
    const { packJourney, unpackJourney } = await import('./route-map.js')
    const { journey } = await unpackJourney(
      packJourney({
        version: 1,
        name: 'Town Hall',
        mode: 'drive',
        avoid: ['tolls'],
        detours: [{ lat: 51.519, lon: -0.132 }],
        path: [
          [51.51, -0.13],
          [51.51, -0.126],
          [51.515, -0.126],
        ],
        steps: [
          { index: 0, text: 'Drive east.', minutes: 1 },
          { index: 1, text: 'Turn left.', minutes: 1 },
          { index: 2, text: 'Arrive.', minutes: 0 },
        ],
      }),
    )
    openJourney(journey)
  }, server.site + 'rendezvous/api')
  await start()
  await send(51.516, -0.13, 6, 5000)
  await send(51.516, -0.13)
  await consent('guide-reroute')
  assert.match(await el('disclosure').textContent(), /avoid tolls/)
  assert.match(await el('disclosure').textContent(), /marked area/)
  await page.waitForFunction(() => window.sent.length === 6)
  assert.deepEqual(await page.evaluate(() => window.sent.at(-1).body.bypass), { lat: 51.519, lon: -0.132 })
  assert.deepEqual(await page.evaluate(() => window.sent.at(-1).body.avoid), ['tolls'])
  await page.evaluate(() => window.answer(false, true))
  await el('guide-status')
    .filter({ hasText: /could not/i })
    .waitFor()
  await consent('guide-reroute')
  await page.waitForFunction(() => window.sent.length === 7)
  await page.evaluate(() => window.answer())
  await el('guide-turn').filter({ hasText: 'Head east on New Street.' }).waitFor()
  await send(51.519, -0.132)
  assert.ok(await el('guide-reroute').isHidden())
  assert.match(await el('guide-status').innerText(), /marked area/)
  await send(51.519, -0.137)
  await consent('guide-reroute')
  await page.waitForFunction(() => window.sent.length === 8)
  await page.evaluate(() => window.answer())
  await el('guide-status')
    .filter({ hasText: /could not/i })
    .waitFor()
  await consent('guide-reroute')
  await page.waitForFunction(() => window.sent.length === 9)
  await page.evaluate(() => window.answer(false, false, true))
  await el('guide-turn').filter({ hasText: 'Use South Street.' }).waitFor()
  await click('guide-stop')
  await start()
  await consent('guide-auto')
  assert.match(await el('disclosure').textContent(), /marked area/)
  await page.locator('#guide-auto[aria-pressed=true]').waitFor()
  await click('guide-voice')
  const initialWords = await page.evaluate(() => window.words.length)
  await send(51.519, -0.132, 6, 6000)
  await send(51.519, -0.132)
  assert.equal(await count(), 9)
  assert.equal(
    await page.evaluate(() => window.words.length),
    initialWords + 1,
    'Avoid repeating the off-route prompt during a pause',
  )
  await send(51.519, -0.137, 6, 5000)
  await send(51.519, -0.137)
  await page.waitForFunction(() => window.sent.length === 10)
  const routed = await page.evaluate(() => window.sent.slice(5).map((r) => r.body))
  for (const body of routed) {
    assert.deepEqual(body.bypass, { lat: 51.519, lon: -0.132 })
    assert.equal(body.alternates, 2)
    assert.deepEqual(body.avoid, ['tolls'])
  }
  await page.evaluate(() => window.answer(false, false, true))
  await el('guide-turn').filter({ hasText: 'Use South Street.' }).waitFor()
  await shot('rerouted')
  await click('guide-close')
  assert.deepEqual(errors, [])
  assert.deepEqual(leaked, [])
  console.log('Local-only speech, opt-in recovery, bounded requests, stale responses and cancellation passed')
} finally {
  await browser?.close()
  await server.close()
}
