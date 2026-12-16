import assert from 'node:assert/strict'
import { PbfWriter } from 'pbf'
import { gunzipSync } from 'node:zlib'
import { streetBatch } from '../server/tiles.mjs'
import { downloadMap, fullMap } from '../docs/route-map.js'
import { home } from '../docs/places.js'

const source = new PbfWriter()
source.writeMessage(3, (_, layer) => {
  layer.writeVarintField(15, 2)
  layer.writeStringField(1, 'roads')
  layer.writeMessage(2, (_, feature) => {
    feature.writeVarintField(3, 2)
    feature.writePackedVarint(4, [9, 0, 4096, 10, 8192, 0])
  })
})
const bytes = source.finish()
const controller = new AbortController()
const { signal } = controller
const get = async () => new Response(bytes)
const first = [16372, 10901]
for (const tiles of [
  [],
  [first, first],
  Array(129).fill(first),
  [[1, 0]],
  [[16372, 10901.1]],
  [[...first, 1]],
  ['15/16372/10901'],
])
  await assert.rejects(
    streetBatch({ tiles }, signal, () => assert.fail('Read before validation')),
    /Invalid/,
  )
await assert.rejects(streetBatch({ tiles: [first] }, signal, async () => new Response('', { status: 404 })))
await assert.rejects(
  streetBatch({ tiles: [first] }, signal, async () => new Response(new Uint8Array(2 ** 21 + 1))),
)
await assert.rejects(streetBatch({ tiles: [first] }, AbortSignal.abort(), get), { name: 'AbortError' })
const original = globalThis.fetch
const plan = fullMap({
  path: [
    [51.53, -0.1],
    [53, -1.2],
    [53.75, -2.44],
  ],
})
const already = new Map(plan.keys.slice(0, 12).map((k) => [k, bytes]))
const expected = plan.keys.slice(12)
const requests = [],
  reads = [],
  progress = []
try {
  globalThis.fetch = async (url, options) => {
    assert.equal(url, home + 'api/tiles')
    assert.equal(options.method, 'POST')
    assert.equal(options.referrerPolicy, 'no-referrer')
    assert.equal(options.credentials, 'omit')
    assert.equal(options.redirect, 'error')
    assert.equal(options.cache, 'no-store')
    const data = JSON.parse(options.body)
    assert.deepEqual(Object.keys(data), ['tiles'])
    requests.push(data.tiles)
    const result = await streetBatch(data, options.signal, async (url, options) => {
      assert.equal(options.redirect, 'error')
      reads.push(url)
      return get()
    })
    return new Response(gunzipSync(result))
  }
  const map = await downloadMap(plan, signal, (n) => progress.push(n), already)
  assert.ok(requests.length > 1)
  assert.equal(requests.length, Math.ceil(expected.length / 128))
  assert.deepEqual(
    requests.flat().map((pair) => '15/' + pair.join('/')),
    expected,
  )
  assert.deepEqual(reads.sort(), expected.map((k) => 'http://127.0.0.1:18570/islands/' + k + '.mvt').sort())
  assert.deepEqual([...map.keys()].sort(), plan.keys.slice().sort())
  assert.equal(progress.at(-1), expected.length)
  for (const data of map.values()) assert.deepEqual([...data], [...bytes])
  // Reused bytes count towards the same limit. A nearly complete cache
  // must not let a response take the assembled map over 24 MiB.
  const large = new Uint8Array(2 ** 21)
  const filled = new Map(plan.keys.slice(0, 12).map((key) => [key, large]))
  await assert.rejects(
    downloadMap(plan, signal, () => {}, filled),
    /too large/,
  )
  assert.equal(filled.size, 12)
  const realFetch = globalThis.fetch
  for (const change of [
    (b) => b.subarray(1),
    (b) => b.subarray(0, b.length - 1),
    (b) => Buffer.concat([b, b]),
    (b) => {
      b[0] ^= 1
      return b
    },
    (b) => {
      b.writeUInt32BE(0, 4)
      return b
    },
  ]) {
    globalThis.fetch = async (url, opt) =>
      new Response(change(Buffer.from(await (await realFetch(url, opt)).arrayBuffer())))
    await assert.rejects(downloadMap(plan, signal, () => {}))
  }
  const stop = new AbortController()
  globalThis.fetch = realFetch
  const before = requests.length
  await assert.rejects(
    downloadMap(plan, stop.signal, () => stop.abort()),
    { name: 'AbortError' },
  )
  assert.equal(requests.length, before + 1)
  assert.equal(already.size, 12)
} finally {
  globalThis.fetch = original
}
console.log('Batched streets, limits, cancellation, reuse and damaged replies checked')

// A corridor asks for one zoom from 10 to 15: each square is read at that zoom, inside that zoom's share of the
// islands, and a square the archive holds nothing for comes back as an empty record, not a failed batch.
{
  const { gunzipSync } = await import('node:zlib')
  const asked = []
  const read = async (url) => {
    asked.push(url)
    return url.endsWith('/1/1.mvt') ? new Response(null, { status: 204 }) : new Response(bytes)
  }
  const zoom = 12
  const [x, y] = [16372 >> 3, 10901 >> 3]
  const out = gunzipSync(await streetBatch({ zoom, tiles: [[x, y], [x + 1, y]] }, signal, read))
  assert.ok(asked[0].endsWith('/islands/12/' + x + '/' + y + '.mvt'))
  assert.deepEqual([out.readUInt16BE(0), out.readUInt16BE(2), out.readUInt32BE(4)], [x, y, bytes.length])
  await assert.rejects(streetBatch({ zoom: 10, tiles: [[1, 1]] }, signal, read), /Invalid square/, 'a square outside the zoom-10 bounds is refused')
  for (const bad of [{ zoom: 9, tiles: [first] }, { zoom: 16, tiles: [first] }, { zoom: 12.5, tiles: [[x, y]] }, { zoom: 12, tiles: [first] }])
    await assert.rejects(streetBatch(bad, signal, () => assert.fail('Read before validation')), /Invalid/)
  const sea = gunzipSync(await streetBatch({ zoom: 15, tiles: [first] }, signal, async () => new Response(null, { status: 204 })))
  assert.deepEqual([sea.length, sea.readUInt32BE(4)], [8, 0], 'an empty square is a record of length 0')
  console.log('Corridor zooms, per-zoom bounds and empty squares checked')
}
