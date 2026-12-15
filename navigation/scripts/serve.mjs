// Serve the web app locally. Requires only Node.js.
//   node navigation/scripts/serve.mjs [--port 8080] [--live]
// With --live, /rendezvous/* is forwarded to the ForgeSworn service so you
// can try real routes; without it the service paths return 404.
import { createServer } from 'node:http'
import { readFile, realpath } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { once } from 'node:events'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = fileURLToPath(new URL('..', import.meta.url))
const root = await realpath(resolve(here, 'web'))
// Fixed data shared with the planner, served under the app's own origin.
const shared = {
  '/shared/cities.json.gz': resolve(here, '../docs/map/cities.json.gz'),
  '/shared/landmarks.json.gz': resolve(here, '../docs/map/landmarks.json.gz'),
  '/shared/centres.bin.gz': resolve(here, '../docs/map/centres.bin.gz'),
  '/shared/land.json': resolve(here, '../docs/map/land.json'),
}
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.gz': 'application/gzip',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
}
const live = 'https://dl.forgesworn.dev/rendezvous/'

async function forward(req, res, path) {
  const target = new URL(path.slice('/rendezvous/'.length), live)
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const out = await fetch(target, {
    method: req.method,
    headers: req.headers['content-type'] ? { 'content-type': req.headers['content-type'] } : {},
    body: req.method === 'POST' ? Buffer.concat(chunks) : undefined,
    redirect: 'error',
  })
  res.writeHead(out.status, { 'Content-Type': out.headers.get('content-type') ?? 'application/octet-stream', 'Cache-Control': 'no-store' })
  res.end(Buffer.from(await out.arrayBuffer()))
}

function handler(options) {
  return async (req, res) => {
    // Tests can make the host unreachable without changing the browser.
    if (options.unreachable?.()) return req.socket.destroy()
    try {
      const url = new URL(req.url, 'http://localhost')
      const path = decodeURIComponent(url.pathname)
      if (path.startsWith('/rendezvous/')) {
        if (options.service) return await options.service(req, res, path.slice('/rendezvous/'.length))
        if (options.live) return await forward(req, res, path)
        return res.writeHead(404).end()
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405).end()
      let file = shared[path]
      if (!file) {
        file = await realpath(resolve(root, '.' + (path.endsWith('/') ? path + 'index.html' : path)))
        if (!file.startsWith(root + sep)) return res.writeHead(404).end()
      }
      const body = await readFile(file)
      res.writeHead(200, { 'Content-Type': mime[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' })
      res.end(body)
    } catch {
      if (!res.headersSent) res.writeHead(404).end()
    }
  }
}

/**
 * Start on a loopback port. Returns the site URL and a close function.
 * In tests, `service(req, res, path)` answers /rendezvous/* and
 * `unreachable()` drops every connection while it returns true.
 */
export async function startServer({ port = 0, live = false, service, unreachable } = {}) {
  const server = createServer(handler({ live, service, unreachable }))
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  return {
    site: 'http://127.0.0.1:' + server.address().port + '/',
    close: () =>
      new Promise((done) => {
        server.close(done)
        server.closeAllConnections()
      }),
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const at = process.argv.indexOf('--port')
  const { site } = await startServer({ port: at > 0 ? Number(process.argv[at + 1]) : 8080, live: process.argv.includes('--live') })
  console.log('Serving ' + site + (process.argv.includes('--live') ? ' with live ForgeSworn routing' : ''))
}
