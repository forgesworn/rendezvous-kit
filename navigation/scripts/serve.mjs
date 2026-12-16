// Serve the web app locally. Requires only Node.js.
//   node navigation/scripts/serve.mjs [--port 8080] [--live [--service URL]]
// With --live, /rendezvous/* is forwarded to your own service, named by --service
// or by navigation/local/service.json (untracked), so you can try real routes.
// The browser's own Authorization header goes with each request; without --live
// the service paths return 404.
// --paired[=partial] serves the app as a browser already paired with a fixture service
// (the example key, and what a full or Wales-only service says about itself), for
// screenshots and layout checks. It sends nothing anywhere: the service paths still 404.
import { createServer } from 'node:http'
import { readFile, realpath } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { once } from 'node:events'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { localService } from './local-service.mjs'
import { everything, fixtureKey, info, partial } from './service-fixtures.mjs'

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
  '.pbf': 'application/x-protobuf',
  '.txt': 'text/plain; charset=utf-8',
  '.gz': 'application/gzip',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
}
async function forward(req, res, path, live) {
  const target = new URL(path.slice('/rendezvous/'.length), live)
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const out = await fetch(target, {
    method: req.method,
    headers: {
      ...(req.headers['content-type'] ? { 'content-type': req.headers['content-type'] } : {}),
      ...(req.headers.authorization ? { authorization: req.headers.authorization } : {}),
    },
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
        if (options.live) return await forward(req, res, path, options.live)
        return res.writeHead(404).end()
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405).end()
      if (options.paired && path === '/fixture-seed.js') {
        const sample = info({ features: options.paired === 'partial' ? partial : everything })
        const record = { key: fixtureKey, checked: Date.now(), info: { name: sample.name, version: sample.software.version, graph: sample.graph.date, features: { routes: true, ...(sample.features.postcodes && { postcodes: sample.features.postcodes.date }), ...(sample.features.fullLists && { fullLists: sample.features.fullLists.date }), ...(sample.features.trafficWales && { trafficWales: sample.features.trafficWales.updated }), ...(sample.features.trafficScotland && { trafficScotland: sample.features.trafficScotland.updated }), ...(sample.features.tiles && { tiles: sample.features.tiles }) }, credits: sample.credits } }
        res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-cache' })
        return res.end('try { localStorage.setItem("navigation-service-v1", ' + JSON.stringify(JSON.stringify(record)) + ') } catch {}')
      }
      // The street map's library and glyph ranges, from the planner's copies.
      const mapFile = /^\/map\/(maplibre\.js|maplibre-LICENSE\.txt|glyphs\/[\w-]+\.(?:pbf|txt))$/.exec(path)
      let file = shared[path] ?? (mapFile && resolve(here, '../docs/map', mapFile[1]))
      if (!file) {
        file = await realpath(resolve(root, '.' + (path.endsWith('/') ? path + 'index.html' : path)))
        if (!file.startsWith(root + sep)) return res.writeHead(404).end()
      }
      let body = await readFile(file)
      if (options.paired && file === resolve(root, 'index.html')) body = Buffer.from(body.toString().replace('<script type="module" src="./app.js">', '<script src="./fixture-seed.js"></script>\n    <script type="module" src="./app.js">'))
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
export async function startServer({ port = 0, live = false, service, unreachable, paired = false } = {}) {
  const server = createServer(handler({ live, service, unreachable, paired }))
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
  const named = process.argv.indexOf('--service')
  let live = false
  if (process.argv.includes('--live')) {
    const own = localService(named > 0 ? process.argv[named + 1] : undefined)
    if (!own) throw Error('--live needs your service: pass --service URL or put it in navigation/local/service.json')
    live = own.address
  }
  const flag = process.argv.find((a) => a === '--paired' || a.startsWith('--paired='))
  const { site } = await startServer({ port: at > 0 ? Number(process.argv[at + 1]) : 8080, live, paired: flag ? flag.split('=')[1] ?? 'full' : false })
  console.log('Serving ' + site + (live ? ' with your own service behind /rendezvous/' : ''))
}
