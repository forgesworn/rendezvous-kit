// First suggestions in a narrow Directions view. This is a repeatable sample,
// not an estimate of national coverage. Only fixed files should be requested.
import assert from 'node:assert/strict'
import { pair, startPreview } from './preview.mjs'

const cases = [
  ['Tate Modern', 'Tate Modern', 'gallery'],
  ['Borough Market, London', 'Borough Market', 'marketplace'],
  ['York Minster, York'],
  ['Manchester Piccadilly, Manchester', 'Manchester Piccadilly', 'station'],
  ['Cardiff Central, Cardiff', 'Cardiff Central', 'station'],
  ['Belfast City Hall, Belfast'],
  ['Edinburgh Castle, Edinburgh'],
  ['Glasgow Central, Glasgow', 'Glasgow Central', 'station'],
  ['Glastonbury Tor, Glastonbury'],
  ['Whitby Abbey, Whitby'],
  ['Conwy Castle, Conwy'],
  ['The Shambles, York', 'Shambles, York', 'Street pin'],
  ['Roman Baths, Bath', 'The Roman Baths', 'attraction'],
  ['Oxford Street, London', 'Oxford Street, London', 'Street pin'],
  ['British Museum, London'],
  ['Natural History Museum, London'],
  ['Birmingham New Street, Birmingham', 'Birmingham New Street', 'station'],
  ['Leeds Station, Leeds', 'Leeds', 'station'],
  ['Liverpool Lime Street, Liverpool', 'Liverpool Lime Street', 'station'],
  ['Brighton Palace Pier, Brighton', 'Brighton Pier', 'attraction'],
  ['Eden Project, St Austell'],
  ['Angel of the North, Gateshead', 'Angel of the North', 'statue'],
]
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const preview = await startPreview()
const site = process.env.SITE_URL || preview.site
let browser
try {
  browser = await chromium.launch()
  const page = await browser.newPage({
    viewport: { width: 390, height: 820 },
    hasTouch: true,
    reducedMotion: 'reduce',
  })
  const errors = [],
    files = new Set()
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (r) => {
    const req = r.request(),
      url = req.url()
    if (url.startsWith('blob:')) return r.continue()
    if (
      !(url.startsWith(site) && !url.startsWith(site + 'rendezvous/')) ||
      req.method() !== 'GET' ||
      req.postData() ||
      url.includes('?') ||
      /\/(tiles|api|postal|search)\//.test(url)
    ) {
      errors.push(new URL(url).origin)
      return r.abort()
    }
    const path = url.slice(site.length)
    if (path.endsWith('.gz')) files.add(path)
    return r.continue()
  })
  await pair(page)
  await page.goto(site + '#route')
  const field = page.locator('#from')
  await field.waitFor()
  const misses = []
  for (const [input, wanted = input.split(',')[0], type] of cases) {
    await field.fill('')
    await field.fill(input)
    await page
      .locator('#solo-status')
      .filter({ hasText: /^(Local matches|No local match|Place list unavailable)/ })
      .waitFor({ timeout: 45000 })
    const hit = await page.locator('#from-list button').evaluateAll((buttons) => {
      const b = buttons[0]
      return [b?.firstChild?.textContent, b?.querySelector('small')?.textContent]
    })
    if (hit[0] !== wanted || (type && !hit[1]?.split(' · ').includes(type)))
      misses.push({ input, wanted, type, hit })
  }
  console.log(
    cases.length - misses.length,
    'of',
    cases.length,
    'first suggestions, fixed downloads',
    Array.from(files),
  )
  assert.deepEqual(errors, [])
  assert.deepEqual(misses, [])
} finally {
  await browser?.close()
  await preview?.close()
}
