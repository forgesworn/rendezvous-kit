/** Fixed grid for Britain and Ireland. Only the public area ID is used in a download. */
export function regionFor({ lat, lon }) {
  if (!(lat >= 49 && lat < 61 && lon >= -11 && lon < 3)) return null
  return String(10 + (Math.floor(lat) - 49) * 7 + Math.floor((lon + 11) / 2))
}

/** Read a verified search pack into three independent, transferable buffers. */
export async function unpackRegion(id, bytes, entry) {
  if (!entry || bytes.byteLength !== entry.size) throw Error('Incomplete search area')
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  const hex = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('')
  if (hex !== entry.sha256) throw Error('Search area checksum mismatch')
  const raw = await new Response(
    new Response(bytes).body.pipeThrough(new DecompressionStream('gzip')),
  ).arrayBuffer()
  const header = new DataView(raw)
  const a = 16 + header.getUint32(8, true),
    b = a + header.getUint32(12, true)
  if (header.getUint32(0) !== 0x52564131 || String(header.getUint32(4, true)) !== id || b >= raw.byteLength)
    throw Error('Invalid search area')
  return { streets: raw.slice(16, a), numbers: raw.slice(a, b), venues: raw.slice(b) }
}
