// Local preview of the planner, as a service would serve it, with a mock service beside it.
// The page names its service (the same origin, /rendezvous/), and the mock answers only a request that carries
// the fixture key, so every check proves the key is sent. It counts every request, refused or not. Requires only
// Node.js. Pass { published: true } to serve the page as the Pages copy is served: no service named, so none
// is called.
import { createServer } from 'node:http'
import { readFile, realpath } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'

import { once } from 'node:events'
import { pathToFileURL } from 'node:url'
import { readFileSync } from 'node:fs'
import { plannerHtml } from '../server/own/lib.mjs'

// The policy the bundle's Caddyfile sends with the planner, read from it so these checks run under the same rules.
// The one addition is loopback http, which the checks' own relay and mock servers use; a real service is https.
const caddyfile = readFileSync(new URL('../server/own/Caddyfile', import.meta.url), 'utf8')
const policy = caddyfile.match(/handle @planner \{[\s\S]*?Content-Security-Policy "([^"]+)"/)[1].replace("connect-src 'self' https: blob:", "connect-src 'self' https: blob: http://127.0.0.1:*")

/** The fixture key the mock service accepts. Not a secret: it only exists in these checks. */
export const KEY = 'fixturekey'.repeat(4) + 'abc'
/** What the mock service says about itself. Everything is offered. */
export const INFO = {
  api: 1,
  name: 'Fixture',
  software: { name: 'Evenway own service', version: '0' },
  graph: { date: '2026-12-01' },
  features: {
    routes: true,
    planner: true,
    postcodes: { date: '2026-12-02' },
    fullLists: { date: '2026-12-11' },
    tiles: { date: '2026-12-10' },
    timetable: { updated: '2026-12-16T03:00:00.000Z' },
    walks: { date: '2026-12-12' },
    searchPacks: { date: '2026-12-12' },
    extract: true,
    trafficWales: { updated: '2026-12-16T09:30:00.000Z' },
    trafficScotland: { updated: '2026-12-16T02:40:00.000Z' },
  },
  credits: ['Map data © OpenStreetMap contributors, ODbL 1.0: https://www.openstreetmap.org/copyright'],
}
const paired = new WeakSet()
/** Pair a page or context with the mock service before it loads: the key goes in this origin's storage. */
const unkeyed = []
process.on('exit', () => {
  if (!unkeyed.length) return
  console.error('Requests to the service without the key:', unkeyed)
  process.exitCode = 1
})
export async function pair(target, key = KEY) {
  if (paired.has(target)) return
  paired.add(target)
  // Every request to the service, from the page, a worker or the map, must carry the key as a header.
  target.on('request', (r) => {
    const url = new URL(r.url())
    if (url.pathname.startsWith('/rendezvous/') && r.headers().authorization !== 'Bearer ' + key) unkeyed.push(r.method() + ' ' + url.pathname)
  })
  await target.addInitScript(([k, info]) => {
    if (!localStorage.getItem('rendezvous-service-v1')) localStorage.setItem('rendezvous-service-v1', JSON.stringify({ key: k, info, checked: Date.now() }))
  }, [key, INFO])
}

const host = '127.0.0.1'
const root = await realpath('docs')
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.wasm': 'application/wasm',
  '.pbf': 'application/x-protobuf',
  '.pmtiles': 'application/octet-stream',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
}

const service = (log) => (req, res) => {
  const path = new URL(req.url, 'http://' + host).pathname
  const auth = req.headers.authorization
  log.push({ method: req.method, path, auth, referer: req.headers.referer, cookie: req.headers.cookie })
  if (auth !== 'Bearer ' + KEY) return res.writeHead(401, { 'WWW-Authenticate': 'Bearer' }).end()
  if (req.method === 'GET' && path === '/rendezvous/info.json') {
    return res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(INFO))
  }
  res.writeHead(404).end()
}

const serve = (log, published) => async (req, res) => {
  if (new URL(req.url, 'http://' + host).pathname.startsWith('/rendezvous/')) return service(log)(req, res)
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405).end()
  try {
    const url = new URL(req.url, 'http://' + host)
    const path = decodeURIComponent(url.pathname).replace(/\/$/, '/index.html')
    const file = await realpath(resolve(root, '.' + path))
    if (!file.startsWith(root + sep)) return res.writeHead(404).end()
    let body = await readFile(file)
    if (file === resolve(root, 'index.html') && !published) body = Buffer.from(plannerHtml(body.toString()))
    res.writeHead(200, {
      'Content-Type': mime[extname(file)] ?? 'text/plain; charset=utf-8',
      'Cache-Control': 'no-cache',
      ...(extname(file) === '.html' ? { 'Content-Security-Policy': policy } : {}),
    })
    res.end(body)
  } catch {
    res.writeHead(404).end()
  }
}

/** Bind an OS-assigned loopback port for each browser check. */
export async function startPreview(port = 0, { published = false } = {}) {
  const log = []
  const server = createServer(serve(log, published))
  server.listen(port, host)
  await once(server, 'listening')
  let closing
  return {
    site: 'http://' + host + ':' + server.address().port + '/',
    /** Every request that reached the mock service: method, path, Authorization, referrer and cookie. */
    log,
    close() {
      return (closing ??= new Promise((resolve) => {
        server.close(resolve)
        server.closeAllConnections()
      }))
    },
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // The demo has no service, as the published copy has none.
  const { site } = await startPreview(Number(process.env.PREVIEW_PORT || 48162), { published: true })
  console.log('Preview at ' + site)
}
