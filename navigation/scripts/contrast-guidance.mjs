// Check 16: the guidance colours, read back from the gallery's own shots.
//
//   node navigation/scripts/contrast-guidance.mjs android|ios GALLERY_DIR OUTPUT.txt [SHOTS.txt]
//
// For each guidance shot with a saved element list (uiautomator bounds on
// Android, XCUI frames on iOS) it takes every text and control the design
// names, samples the background (the commonest colour in the element's
// rectangle) and the foreground (the colour in it nearest the token), and
// records both with the contrast ratio. A sampled background that is not the
// token's own proves the rectangle is wrong, so that fails too. Any pair under
// 7:1, a sample that does not match its token, or a shot with no pair at all
// exits non-zero. No dependencies: the PNG reader is zlib and a filter loop.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'

const [platform, dir, output, only] = process.argv.slice(2)
// SHOTS.txt, when given, names the shots of one gallery run (one per line), so older shots left in the folder are not judged.
const keep = only ? new Set(readFileSync(only, 'utf8').split('\n').filter(Boolean).map((f) => f.replace(/\.png$/, ''))) : null
if (!['android', 'ios'].includes(platform) || !dir || !output) throw Error('usage: contrast-guidance.mjs android|ios GALLERY_DIR OUTPUT.txt')

function decode(bytes) {
  let at = 8
  let header
  const parts = []
  while (at < bytes.length) {
    const length = bytes.readUInt32BE(at)
    const type = bytes.toString('latin1', at + 4, at + 8)
    const body = bytes.subarray(at + 8, at + 8 + length)
    if (type === 'IHDR') header = { w: body.readUInt32BE(0), h: body.readUInt32BE(4), depth: body[8], colour: body[9], interlace: body[12] }
    if (type === 'IDAT') parts.push(body)
    at += 12 + length
  }
  if (header.depth !== 8 || ![2, 6].includes(header.colour) || header.interlace) throw Error('Unsupported PNG: ' + JSON.stringify(header))
  const bpp = header.colour === 6 ? 4 : 3
  const stride = header.w * bpp
  const raw = inflateSync(Buffer.concat(parts))
  const pixels = Buffer.alloc(stride * header.h)
  for (let y = 0; y < header.h; y++) {
    const filter = raw[y * (stride + 1)]
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? pixels[y * stride + x - bpp] : 0
      const b = y ? pixels[(y - 1) * stride + x] : 0
      const c = x >= bpp && y ? pixels[(y - 1) * stride + x - bpp] : 0
      const p = a + b - c
      const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
      const predicted = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter]
      pixels[y * stride + x] = (line[x] + predicted) & 255
    }
  }
  return { ...header, bpp, stride, pixels }
}

const hex = (rgb) => '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase()
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
const lum = (c) => c.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0)
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }
const far = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])))

// The tokens (spec 8.1) for each mode.
const tokens = {
  light: { panel: '#0D1B2A', canvas: '#FFFFFF', ink: '#F1F5F9', muted: '#B6C3D1', text: '#0D1B2A', subtle: '#41566B', arrow: '#FFB627', caution: '#FF8A80', action: '#005A75', onAction: '#FFFFFF' },
  dark: { panel: '#13263A', canvas: '#08121C', ink: '#F1F5F9', muted: '#B6C3D1', text: '#F1F5F9', subtle: '#B6C3D1', arrow: '#FFB627', caution: '#FF8A80', action: '#4CC9F0', onAction: '#04121F' },
}

/** The pairs an element is expected to show: [name, foreground token, background token]. */
function pairsFor(e) {
  const t = e.text
  if (e.id === 'stop' || /^(Stop|Done)$/.test(t)) return [['Stop / Done', 'ink', 'panel']]
  if (t === 'Voice') return [['Voice label', 'text', 'canvas']]
  // The filled actions in the trip block: a new route off route, and the next part of a journey with walks.
  if (/^(New route from here|Next · .+)$/.test(t)) return [['Action button', 'onAction', 'action']]
  // On a leg of a trip with stops the time line names the stop, and a finish line follows it.
  if (/^Finish about /.test(t)) return [['Finish line', 'subtle', 'canvas']]
  // The one-node trip block: the time line's label and time, the lines of what is left, and the finish line when there is one.
  if (/^Arrive at stop \d+ about \d\d:\d\d\. /.test(t))
    return [['Arrive about (label)', 'subtle', 'canvas'], ['Arrive about (time)', 'text', 'canvas'], ['Trip detail', 'subtle', 'canvas'], / Finish about /.test(t) && ['Finish line', 'subtle', 'canvas']].filter(Boolean)
  if (/^(Arrive (at stop \d+ )?about|Location stopped)/.test(t)) return /^Arrive/.test(t) ? [['Arrive about (label)', 'subtle', 'canvas'], ['Arrive about (time)', 'text', 'canvas']] : [['Arrival line', 'text', 'canvas']]
  if (/ left$/.test(t)) return [['Trip detail', 'subtle', 'canvas']]
  if (/^Then\b/.test(t)) return [['Then row', 'muted', 'panel']]
  if (/Waiting for (your|a fresh) position|Position unclear|Head back to the route|Still waiting/.test(t)) return [['Banner', 'ink', 'panel']]
  if (/^(\d+(\.\d)? (m|km)|Off route|Arrived)$/.test(t)) return [['Distance / status', 'ink', 'panel']]
  // Lanes: the caption and choice are text; each kind of tile in the diagram is held to the same 7:1.
  if (/^In \d+(\.\d)? (m|km)$/.test(t)) return [['Lane caption', 'muted', 'panel']]
  if (/^Lanes? [\d–, ]+ of \d+$/.test(t)) return [['Lane choice', 'ink', 'panel']]
  if (/^From left to right\. /.test(t))
    return [
      / preferred /.test(t) && ['Lane preferred (fill)', 'arrow', 'panel'],
      / also possible /.test(t) && ['Lane also possible (arrow)', 'ink', 'panel'],
      / outside route /.test(t) && ['Lane outside route (arrow)', 'muted', 'panel'],
    ].filter(Boolean)
  if (e.id === 'turn-text' || (t.length > 8 && /\.$/.test(t))) return [['Instruction', 'ink', 'panel']]
  return []
}

const lines = []
let failures = 0
let shots = 0
const names = readdirSync(dir).filter((f) => f.startsWith('guide-') && f.endsWith(platform === 'android' ? '.nodes.json' : '.frames.json') && (!keep || keep.has(f.replace(/\.(nodes|frames)\.json$/, '')))).sort()
for (const file of names) {
  const base = file.replace(/\.(nodes|frames)\.json$/, '')
  const mode = base.includes('-dark-') ? 'dark' : 'light'
  if (platform === 'ios' && !/-L-(iphone|ipad)$/.test(base)) continue // AX5 hides the map and is read by eye
  const data = JSON.parse(readFileSync(join(dir, file), 'utf8'))
  const image = decode(readFileSync(join(dir, base + '.png')))
  let elements
  if (platform === 'android') {
    // The lane diagram has no text: it is one image, named by its content description.
    // The trip block on a stop leg is one node: its lines are read from the description, over the block's rectangle.
    const named = (n) => n.text || (/^(From left to right\. |Arrive at stop \d+ about )/.test(n['content-desc'] ?? '') ? n['content-desc'] : '')
    elements = data.filter((n) => n.bounds && named(n)).map((n) => { const [x1, y1, x2, y2] = n.bounds.match(/\d+/g).map(Number); return { text: named(n), id: '', x1, y1, x2, y2 } })
  } else {
    const k = image.w / data.window.w
    // Text (48) and buttons (9); the Voice switch (40) shares its label with the text beside it. The lane diagram is an image (43).
    elements = data.elements.filter((e) => [48, 9].includes(e.type) || (e.type === 43 && /^From left to right\. /.test(e.label ?? ''))).map((e) => ({ text: e.label, id: e.id, x1: e.x * k, y1: e.y * k, x2: (e.x + e.w) * k, y2: (e.y + e.h) * k }))
  }
  const palette = tokens[mode]
  // Off route (also while a new route is found) and uncertain, the arrival time is muted to guide.subtle on purpose;
  // the mark is guide.caution, a graphic that needs 3:1.
  const muted = /guide-(away|rerouting|uncertain)-/.test(base)
  const away = /^guide-(away|rerouting)-/.test(base)
  const sample = (e) => {
    const x1 = Math.max(0, Math.floor(e.x1)), y1 = Math.max(0, Math.floor(e.y1)), x2 = Math.min(image.w, Math.ceil(e.x2)), y2 = Math.min(image.h, Math.ceil(e.y2))
    const counts = new Map()
    for (let y = y1; y < y2; y++) for (let x = x1; x < x2; x++) {
      const o = y * image.stride + x * image.bpp
      const key = (image.pixels[o] << 16) | (image.pixels[o + 1] << 8) | image.pixels[o + 2]
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    return [...counts].map(([key, n]) => ({ c: [key >> 16, (key >> 8) & 255, key & 255], n }))
  }
  const rows = []
  const seen = new Set()
  for (const e of elements) {
    for (const [name, wanted, bg] of pairsFor(e)) {
      const fg = name === 'Arrive about (time)' && muted ? 'subtle' : wanted
      if (e.x2 <= e.x1 || e.y2 <= e.y1) continue
      const colours = sample(e)
      if (!colours.length) continue
      const back = colours.reduce((a, b) => (b.n > a.n ? b : a)).c
      const want = rgb(palette[fg])
      const front = colours.filter((p) => p.n >= 3).reduce((a, b) => (far(b.c, want) < far(a.c, want) ? b : a), { c: [128, 128, 128], n: 1 }).c
      rows.push({ name, fg, bg, front, back, e })
      seen.add(name)
    }
  }
  // The turn glyph is not an element: it is the amber inside the panel, left of the distance.
  const distance = elements.find((e) => pairsFor(e)[0]?.[0] === 'Distance / status')
  if (distance && distance.x1 > 40) {
    const region = { x1: 8, y1: distance.y1 - 20, x2: distance.x1, y2: distance.y2 + 160 }
    const colours = sample(region)
    const back = colours.reduce((a, b) => (b.n > a.n ? b : a)).c
    const want = rgb(palette[away ? 'caution' : 'arrow'])
    rows.push({ name: away ? 'Off-route mark' : 'Turn glyph', graphic: away, fg: away ? 'caution' : 'arrow', bg: 'panel', front: colours.filter((p) => p.n >= 20).reduce((a, b) => (far(b.c, want) < far(a.c, want) ? b : a), { c: [128, 128, 128], n: 1 }).c, back, e: region })
    seen.add('glyph')
  }
  shots++
  if (!rows.length) { lines.push(`${base}: FAIL no pair found`); failures++; continue }
  for (const r of rows) {
    const used = ratio(r.front, r.back)
    const token = ratio(rgb(palette[r.fg]), rgb(palette[r.bg]))
    const errors = []
    if (far(r.back, rgb(palette[r.bg])) > 3) errors.push(`background ${hex(r.back)} is not ${r.bg} ${palette[r.bg]}`)
    if (far(r.front, rgb(palette[r.fg])) > 40) errors.push(`no pixel near ${r.fg} ${palette[r.fg]}`)
    if (used < (r.graphic ? 3 : 7)) errors.push('under ' + (r.graphic ? '3' : '7') + ':1')
    if (token < (r.graphic ? 3 : 7)) errors.push('token pair under ' + (r.graphic ? '3' : '7') + ':1')
    if (errors.length) failures++
    lines.push(`${base} | ${r.name} | ${r.fg} ${palette[r.fg]} on ${r.bg} ${palette[r.bg]} | sampled ${hex(r.front)} on ${hex(r.back)} | ${used.toFixed(2)}:1 (token ${token.toFixed(2)}:1) | ${errors.length ? 'FAIL ' + errors.join('; ') : 'ok'}`)
  }
}
if (!shots) throw Error('No guidance shots with element lists in ' + dir)
const summary = `Guidance contrast, ${platform}: ${shots} shots, ${lines.length} pairs sampled, ${failures} failing. Text pairs need 7:1 (the off-route mark, a graphic, 3:1) and a background equal to its token.`
writeFileSync(output, summary + '\n' + lines.join('\n') + '\n')
console.log(summary)
if (failures) process.exit(1)
