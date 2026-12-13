// Optional private relay for small groups. Bind loopback only. A deployment
// must supply its own TLS, access controls and rate limits at the ingress.
import { createServer } from 'node:http'
const rooms = new Map()
const origin = process.env.ORIGIN
if (!origin || new URL(origin).origin !== origin) throw Error('Set ORIGIN to the planner origin')
const ttl = 60 * 60 * 1000
function expire() {
  const now = Date.now()
  for (const [id, room] of rooms) if (room.until <= now) rooms.delete(id)
}
setInterval(expire, 60000).unref()
const server = createServer(async (req, res) => {
  const end = (code, body = '') => res.writeHead(code).end(body)
  if (req.headers.origin !== origin) return end(403)
  res.setHeader('Access-Control-Allow-Origin', origin)
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  if (req.method === 'OPTIONS') return end(204)
  const id = req.url
  if (!/^\/rooms\/[A-Za-z0-9_-]{43}$/.test(id)) return end(404)
  expire()
  if (req.method === 'GET') return end(200, JSON.stringify(rooms.get(id)?.packets ?? []))
  if (req.method !== 'POST') return end(405)
  if (!Number.isSafeInteger(+req.headers['content-length']) || +req.headers['content-length'] > 2048)
    return end(413)
  let packet = ''
  try {
    for await (const chunk of req) {
      packet += chunk.toString('utf8')
      if (packet.length > 2048) return end(413)
    }
  } catch {
    return end(400)
  }
  if (!/^[rm]\.[A-Za-z0-9_-]{40,2046}$/.test(packet)) return end(400)
  if (!rooms.has(id)) {
    if (rooms.size >= 128) return end(503)
    rooms.set(id, { until: Date.now() + ttl, packets: [] })
  }
  const room = rooms.get(id)
  if (!room.packets.includes(packet)) {
    if (room.packets.length >= 32) return end(429)
    room.packets.push(packet)
  }
  return end(204)
})
server.requestTimeout = 10000
server.listen(Number(process.env.PORT ?? 48168), '127.0.0.1', () =>
  console.log('Listening on loopback port', server.address().port),
)
