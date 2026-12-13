// Local preview of the checked-in Pages site. Requires only Node.js.
import { createServer } from 'node:http'
import { readFile, realpath } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'

import { once } from 'node:events'
import { pathToFileURL } from 'node:url'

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

async function serve(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405).end()
  try {
    const url = new URL(req.url, 'http://' + host)
    const path = decodeURIComponent(url.pathname).replace(/\/$/, '/index.html')
    const file = await realpath(resolve(root, '.' + path))
    if (!file.startsWith(root + sep)) return res.writeHead(404).end()
    const body = await readFile(file)
    res.writeHead(200, {
      'Content-Type': mime[extname(file)] ?? 'text/plain; charset=utf-8',
      'Cache-Control': 'no-cache',
    })
    res.end(body)
  } catch {
    res.writeHead(404).end()
  }
}

/** Bind an OS-assigned loopback port for each browser check. */
export async function startPreview(port = 0) {
  const server = createServer(serve)
  server.listen(port, host)
  await once(server, 'listening')
  let closing
  return {
    site: 'http://' + host + ':' + server.address().port + '/',
    close() {
      return (closing ??= new Promise((resolve) => {
        server.close(resolve)
        server.closeAllConnections()
      }))
    },
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { site } = await startPreview(Number(process.env.PREVIEW_PORT || 48162))
  console.log('Preview at ' + site)
}
