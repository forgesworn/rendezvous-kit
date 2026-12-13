import { foldName } from './names.js'

const endings = new Map(
  Object.entries({
    st: 'street',
    rd: 'road',
    ave: 'avenue',
    av: 'avenue',
    ln: 'lane',
    pl: 'place',
    sq: 'square',
    dr: 'drive',
    cres: 'crescent',
    ct: 'court',
    gdns: 'gardens',
    blvd: 'boulevard',
    ter: 'terrace',
    tce: 'terrace',
    cl: 'close',
  }),
)

/** Keep "St" at the start of a name distinct from the street suffix. */
export function streetKey(text) {
  return foldName(text).replace(/ ([a-z]+)$/, (part, end) =>
    endings.has(end) ? ' ' + endings.get(end) : part,
  )
}

/** Encode a single house number with an optional letter. Zero denotes a street pin. */
export function houseCode(value) {
  const match = /^(0|[1-9][0-9]{0,5})([A-Z]?)$/.exec(value.toUpperCase())
  if (!match) return null
  return 1 + Number(match[1]) * 27 + (match[2] ? match[2].charCodeAt(0) - 64 : 0)
}

function invalid() {
  throw Error('Invalid street index')
}

/** Search a sorted RVS1 byte array without constructing in-memory rows.
 * Only exact street names can return a house number. Keep the input immutable.
 */
export function streetSearch(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.length < 12 || view.getUint32(0) !== 0x52565331) invalid()
  const count = view.getUint32(4, true)
  const offset = (i) => view.getUint32(8 + i * 4, true)
  if (12 + count * 4 > bytes.length || offset(0) !== 12 + count * 4 || offset(count) !== bytes.length)
    invalid()
  const decoder = new TextDecoder('utf8', { fatal: true })
  function label(i) {
    const at = offset(i),
      end = at + 1 + bytes[at]
    if (!(at >= 12 + count * 4 && bytes[at] && end < offset(i + 1) && offset(i + 1) <= bytes.length))
      invalid()
    return decoder.decode(bytes.subarray(at + 1, end))
  }
  return (text, { number, rank, limit = 6 } = {}) => {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw RangeError('Invalid limit')
    const key = streetKey(text)
    const code = number === undefined ? 0 : houseCode(number)
    if (code === null || key.length < 2) return []
    let lo = 0,
      hi = count
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (streetKey(label(mid)) < key) lo = mid + 1
      else hi = mid
    }
    const best = []
    let pos, end
    function read() {
      let n = 0
      for (let shift = 0; shift <= 28; shift += 7) {
        if (pos >= end) invalid()
        const b = bytes[pos++]
        if (shift === 28 && b > 7) invalid()
        n |= (b & 127) << shift
        if (b < 128) return n
      }
      invalid()
    }
    function delta() {
      const value = read()
      return (value >>> 1) ^ -(value & 1)
    }
    for (let i = lo; i < count; i++) {
      const name = label(i),
        full = streetKey(name)
      const tier = full === key ? 0 : 1
      if (tier && (code || key.length < 4 || !full.startsWith(key))) break
      if (tier && best.length === limit && best[limit - 1].tier === 0) break
      pos = offset(i) + 1 + bytes[offset(i)]
      end = offset(i + 1)
      let y = 0,
        x = 0
      while (pos < end) {
        const current = read()
        y += delta()
        x += delta()
        if (current > 27000000 || Math.abs(y) > 9000000 || Math.abs(x) > 18000000) invalid()
        if (current !== code) continue
        const lat = y / 1e5,
          lon = x / 1e5
        const score = rank ? rank(lat, lon) : 0
        if (!Number.isFinite(score)) continue
        let at = best.length
        while (at) {
          const other = best[at - 1]
          if (other.tier < tier || (other.tier === tier && other.score <= score)) break
          at--
        }
        if (at === limit) continue
        const point = { name, lat, lon }
        if (code) point.number = number.toUpperCase()
        best.splice(at, 0, { tier, score, point })
        if (best.length > limit) best.pop()
      }
    }
    return best.map((hit) => hit.point)
  }
}
