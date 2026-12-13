import { createReadStream, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { gzipSync } from 'node:zlib'
import { pathToFileURL } from 'node:url'
import { streetKey, houseCode } from '../map-kit/streets.js'

// Select real segment midpoints. Keep separate hits along a long street.
function spaced(points) {
  const cells = new Map(),
    result = []
  for (const p of points) {
    const y = Math.floor(p.y / 360),
      x = Math.floor(p.x / 720)
    let duplicate = false
    for (let i = y - 1; i <= y + 1 && !duplicate; i++)
      for (let j = x - 1; j <= x + 1 && !duplicate; j++) {
        const area = cells.get(i * 100000 + j)
        if (area)
          duplicate = area.some(
            (q) => (q.y - p.y) ** 2 + ((q.x - p.x) * Math.cos((p.y * Math.PI) / 18e6)) ** 2 < 360 ** 2,
          )
      }
    if (duplicate) continue
    const cell = y * 100000 + x
    if (!cells.has(cell)) cells.set(cell, [])
    cells.get(cell).push(p)
    result.push(p)
  }
  return result
}

function row(name, points) {
  const label = Buffer.from(name)
  if (label.length > 255 || !label.length) throw Error('Invalid street label')
  const out = [label.length, ...label]
  const put = (n) => {
    while (n >= 128) {
      out.push((n & 127) | 128)
      n >>>= 7
    }
    out.push(n)
  }
  const delta = (n) => put((n << 1) ^ (n >> 31))
  let y = 0,
    x = 0
  for (const p of points) {
    put(p.code)
    delta(p.y - y)
    delta(p.x - x)
    y = p.y
    x = p.x
  }
  return { key: streetKey(name), bytes: Buffer.from(out) }
}
function pack(rows) {
  rows.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  const header = Buffer.alloc(12 + 4 * rows.length)
  header.write('RVS1')
  header.writeUInt32LE(rows.length, 4)
  let offset = header.length
  for (const [i, r] of rows.entries()) {
    header.writeUInt32LE(offset, 8 + 4 * i)
    offset += r.bytes.length
  }
  header.writeUInt32LE(offset, 8 + 4 * rows.length)
  return Buffer.concat([header, ...rows.map((r) => r.bytes)])
}

/** Build independent street and number files from input grouped by street label. */
export async function buildStreets(lines) {
  const roads = [],
    addresses = []
  let name,
    anchors = [],
    houses = [],
    roadCount = 0,
    numberCount = 0
  function flush() {
    if (anchors.length) {
      const kept = spaced(anchors)
      roadCount += kept.length
      roads.push(row(name, kept))
    }
    if (houses.length) {
      houses.sort((a, b) => a.y - b.y || a.x - b.x || a.code - b.code)
      numberCount += houses.length
      addresses.push(row(name, houses))
    }
    anchors = []
    houses = []
  }
  for await (const line of lines) {
    const [label, number, y, x] = line.split('\t')
    if (name !== label) {
      flush()
      name = label
    }
    const code = number ? houseCode(number) : 0
    if (code === null || !streetKey(name)) continue
    if (!Number.isInteger(+y) || !Number.isInteger(+x) || Math.abs(+y) > 9e6 || Math.abs(+x) > 18e6)
      throw Error('Invalid coordinate')
    ;(number ? houses : anchors).push({ y: +y, x: +x, code })
  }
  flush()
  return { streets: pack(roads), numbers: pack(addresses), roadCount, numberCount }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const input = createInterface({ input: createReadStream(process.argv[2]) })
  const { streets, numbers, roadCount, numberCount } = await buildStreets(input)
  for (const [name, data, count] of [
    ['streets', streets, roadCount],
    ['numbers', numbers, numberCount],
  ]) {
    const compressed = gzipSync(data, { level: 9, mtime: 0 })
    writeFileSync(process.argv[3] + '/' + name + '.bin.gz', compressed)
    console.log(
      name,
      data.readUInt32LE(4),
      'labels',
      count,
      'points',
      data.length,
      'bytes',
      compressed.length,
      'gzipped',
    )
  }
}
