// Fixed, zoom-15 addresses only. The loopback reader serves the same
// Protomaps archive as individual street requests.
import { gzip } from 'node:zlib'
import { promisify } from 'node:util'

const compress = promisify(gzip)
const maximum = 24 * 1024 * 1024
// The tile reader. The own-service bundle points this at its tiles container.
const reader = process.env.TILES_URL || 'http://127.0.0.1:18570'

/** Return ordered x:u16, y:u16, byteLength:u32, MVT records, big endian.
 * Compress once for the whole HTTP response. No route or viewport state. */
export async function streetBatch({ tiles }, signal, read = fetch) {
  if (!Array.isArray(tiles) || !tiles.length || tiles.length > 128) throw Error('Invalid count')
  const seen = new Set()
  for (const pair of tiles) {
    if (!Array.isArray(pair) || pair.length !== 2) throw Error('Invalid address')
    const [x, y] = pair
    // Regional bounds plus one square of padding on each side.
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 15399 || x > 16576 || y < 9311 || y > 11184)
      throw Error('Invalid square')
    const key = x * 32768 + y
    if (seen.has(key)) throw Error('Invalid duplicate')
    seen.add(key)
  }

  const parts = []
  let total = 0
  for (const [x, y] of tiles) {
    signal.throwIfAborted()
    const res = await read(reader + '/islands/15/' + x + '/' + y + '.mvt', {
      signal,
      redirect: 'error',
    })
    if (res.status !== 200 || !res.body) {
      await res.body?.cancel()
      throw Error('Missing square')
    }
    const header = Buffer.alloc(8)
    header.writeUInt16BE(x)
    header.writeUInt16BE(y, 2)
    parts.push(header)
    let size = 0
    for await (const data of res.body) {
      size += data.byteLength
      total += data.byteLength
      if (size > 2 * 1024 * 1024 || total > maximum) throw Error('Map too large')
      parts.push(data)
    }
    if (!size) throw Error('Empty square')
    header.writeUInt32BE(size, 4)
  }
  signal.throwIfAborted()
  return compress(Buffer.concat(parts), { level: 1 })
}
