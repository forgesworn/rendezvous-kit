// Loopback only. The HTTPS proxy supplies X-Real-IP and handles CORS.
// Neither request bodies nor identifying headers are written to disk.
import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { streetBatch } from './tiles.mjs'
import { laneResponse } from './lanes.mjs'
import { routeRequest, extractBox } from './limits.mjs'
const run = promisify(execFile)
const archive = process.env.ARCHIVE
// Defaults keep the single-box deployment unchanged; the own-service bundle sets both.
const valhalla = process.env.VALHALLA_URL || 'http://127.0.0.1:18572'
const listenHost = process.env.LISTEN_HOST || '127.0.0.1'
const sessions = new Map()
let active = 0,
  batches = 0,
  extracting = false
const max = 100 * 1024 * 1024
function admit(ip, cost, optional = false, budget = 'remaining') {
  const now = Date.now()
  let state = sessions.get(ip)
  if (!state || state.until <= now) {
    if (sessions.size >= 4096) return false
    state = { remaining: 80, maps: 48, until: now + 60000 }
    sessions.set(ip, state)
  }
  if (optional && state[budget] < cost) return false
  state[budget] -= cost
  return state[budget] >= 0
}
setInterval(() => {
  for (const [ip, limit] of sessions) if (limit.until <= Date.now()) sessions.delete(ip)
}, 30000).unref()
async function extract(bbox, signal) {
  const dir = await mkdtemp(join(tmpdir(), 'map-'))
  const path = join(dir, 'area.pmtiles')
  try {
    await run(
      'go-pmtiles',
      [
        'extract',
        '--quiet',
        '--download-threads=1',
        '--maxzoom=15',
        '--bbox=' + bbox.join(','),
        archive,
        path,
      ],
      { timeout: 20000, signal },
    )
    if ((await stat(path)).size > max) throw Error('Too large')
    return await readFile(path)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
const server = createServer(async (req, res) => {
  const fail = (code) =>
    res.writeHead(code, { 'content-type': 'application/json' }).end('{"error":"Unavailable"}')
  res.setHeader('cache-control', 'no-store')
  if (
    req.method !== 'POST' ||
    !['/isochrone', '/route', '/sources_to_targets', '/extract', '/tiles'].includes(req.url)
  )
    return fail(404)
  const batch = req.url === '/tiles'
  const area = req.url === '/extract'
  // Extracting a map area needs the go-pmtiles tool and an archive; without them there is none to offer.
  if (area && !archive) return fail(404)
  const ip = req.headers['x-real-ip'] || 'local'
  // Map downloads have their own allowance. Leave capacity for directions.
  if (active >= 6 || (area && extracting) || (batch && batches >= 2)) return fail(429)
  if (!admit(ip, area ? 20 : 1, false, batch ? 'maps' : 'remaining')) return fail(429)
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') return fail(415)
  active++
  if (area) extracting = true
  if (batch) batches++
  const ctl = new AbortController()
  res.on('close', () => ctl.abort())
  const signal = AbortSignal.any([ctl.signal, AbortSignal.timeout(24000)])
  try {
    let input = ''
    for await (const chunk of req) {
      input += chunk
      if (input.length > 8192) return fail(413)
    }
    const data = JSON.parse(input)
    if (batch) {
      const bytes = await streetBatch(data, signal)
      return res
        .writeHead(200, {
          'content-type': 'application/octet-stream',
          'content-encoding': 'gzip',
          'content-length': bytes.length,
        })
        .end(bytes)
    }
    if (area) {
      const buf = await extract(extractBox(data), signal)
      return res
        .writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': buf.length })
        .end(buf)
    }
    const request = routeRequest(req.url.slice(1), data)
    // Each optional route costs one extra unit, even if no alternative exists.
    if (request.alternates && !admit(ip, request.alternates)) return fail(429)
    // The first five destinations were already charged at admission.
    if (request.targets?.length > 5 && !admit(ip, Math.ceil(request.targets.length / 5) - 1)) return fail(429)
    const body = JSON.stringify(request)
    const out = await fetch(valhalla + req.url, {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/json' },
      redirect: 'error',
      signal,
    })
    if (!out.ok) return fail(422)
    let bytes = Buffer.from(await out.arrayBuffer())
    // Never reject a usable drive when only the optional lane budget is exhausted.
    if (
      req.url === '/route' &&
      request.costing === 'auto' &&
      data.lanes === true &&
      bytes.length <= 1024 * 1024 &&
      admit(ip, 1 + (request.alternates || 0), true)
    ) {
      bytes = await laneResponse(bytes, request, signal)
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(bytes)
  } catch {
    if (!res.headersSent) fail(400)
  } finally {
    active--
    if (area) extracting = false
    if (batch) batches--
  }
})
server.requestTimeout = 10000
server.headersTimeout = 5000
server.listen(18571, listenHost)
