// Fixed tile addresses only, at one zoom from 10 to 15 (15 when none is named).
// The loopback reader serves the same Protomaps archive as individual street
// requests.
import { gzip } from 'node:zlib'
import { promisify } from 'node:util'

const compress = promisify(gzip)
const maximum = 24 * 1024 * 1024
// The tile reader. The own-service bundle points this at its tiles container.
const reader = process.env.TILES_URL || 'http://127.0.0.1:18570'

/** Return ordered x:u16, y:u16, byteLength:u32, MVT records, big endian.
 * Compress once for the whole HTTP response. No route or viewport state. */
export async function streetBatch({ zoom = 15, tiles }, signal, read = fetch) {
  if (!Number.isInteger(zoom) || zoom < 10 || zoom > 15) throw Error('Invalid zoom')
  if (!Array.isArray(tiles) || !tiles.length || tiles.length > 128) throw Error('Invalid count')
  // The z15 bounds of the islands, reduced to this zoom's own squares.
  const shift = 15 - zoom
  const [xMin, xMax, yMin, yMax] = [15399 >> shift, 16576 >> shift, 9311 >> shift, 11184 >> shift]
  const seen = new Set()
  for (const pair of tiles) {
    if (!Array.isArray(pair) || pair.length !== 2) throw Error('Invalid address')
    const [x, y] = pair
    // Regional bounds plus one square of padding on each side.
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < xMin || x > xMax || y < yMin || y > yMax)
      throw Error('Invalid square')
    const key = x * 32768 + y
    if (seen.has(key)) throw Error('Invalid duplicate')
    seen.add(key)
  }

  const parts = []
  let total = 0
  for (const [x, y] of tiles) {
    signal.throwIfAborted()
    const res = await read(reader + '/islands/' + zoom + '/' + x + '/' + y + '.mvt', {
      signal,
      redirect: 'error',
    })
    const header = Buffer.alloc(8)
    header.writeUInt16BE(x)
    header.writeUInt16BE(y, 2)
    parts.push(header)
    // The archive holds nothing for this square (open sea, say): a record of length 0, so the client draws land.
    if (res.status === 204) {
      await res.body?.cancel()
      continue
    }
    if (res.status !== 200 || !res.body) {
      await res.body?.cancel()
      throw Error('Missing square')
    }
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
