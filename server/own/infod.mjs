// Serves info.json from the config and stamps under DATA_DIR. Loopback or
// internal network only: Caddy checks the key first. Never logs.
import { createServer } from 'node:http'
import { infoForDir } from './lib.mjs'

const dataDir = process.env.DATA_DIR || '/data'
const version = process.env.SERVICE_VERSION || '0'
createServer((req, res) => {
  res.setHeader('cache-control', 'no-store')
  if (req.method !== 'GET' || req.url !== '/info.json') return res.writeHead(404).end()
  try {
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(infoForDir(dataDir, version)))
  } catch {
    res.writeHead(500).end()
  }
}).listen(18573, process.env.LISTEN_HOST || '0.0.0.0')
