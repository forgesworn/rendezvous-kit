// Thin binding over the Traffic Kit WebAssembly build (traffic.wasm). Every
// decision about freshness, matching and coverage is made there. This file
// only moves bytes in and JSON out, and frees what it borrows.

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const codes = { wales: 0, scotland: 1 }

/** Load the kit from the bytes of traffic.wasm. It makes no requests. */
export async function createTraffic(wasmBytes) {
  const { instance } = await WebAssembly.instantiate(wasmBytes)
  const x = instance.exports
  const put = (value) => {
    const data = value instanceof Uint8Array ? value : encoder.encode(typeof value === 'string' ? value : JSON.stringify(value))
    const ptr = x.traffic_alloc(data.length)
    if (!ptr && data.length) throw Error('Not enough memory')
    new Uint8Array(x.memory.buffer, ptr, data.length).set(data)
    return [ptr, data.length]
  }
  const take = (buf) => {
    const view = new DataView(x.memory.buffer)
    const text = decoder.decode(new Uint8Array(x.memory.buffer, view.getUint32(buf, true), view.getUint32(buf + 4, true)))
    x.traffic_buffer_free(buf)
    const value = JSON.parse(text)
    if (typeof value.error === 'string') throw Error(value.error)
    return value
  }
  const code = (source, now) => {
    const value = codes[source]
    if (value === undefined) throw Error('Unknown traffic source')
    if (!Number.isFinite(now)) throw RangeError('The time must be a finite number of milliseconds')
    return value
  }
  return {
    /**
     * Read a snapshot from 'wales' or 'scotland' as it stands at `now`
     * (milliseconds): every current report, its provenance, when it expires
     * and the distance its reports are matched within. Throws when the
     * snapshot is stale, ahead of the clock or damaged.
     */
    read(source, snapshot, now) {
      const value = code(source, now)
      const held = put(snapshot)
      try {
        return take(x.traffic_read(value, ...held, now))
      } finally {
        x.traffic_dealloc(...held)
      }
    },
    /**
     * Journey times as they stand at `now` (milliseconds), from
     * `{ journeys: [{ id, minutes, mode }], delays: [{ journey, minutes,
     * source, verified, from, until, reason }] }`. Only verified, official,
     * current delays to drives apply; overlapping delays are not added, the
     * largest applies. Throws on damaged input.
     */
    adjust(journeys, now) {
      if (!Number.isFinite(now)) throw RangeError('The time must be a finite number of milliseconds')
      const held = put(journeys)
      try {
        return take(x.traffic_adjust(...held, now))
      } finally {
        x.traffic_dealloc(...held)
      }
    },
    /**
     * Read a snapshot from 'wales' or 'scotland' as it stands at `now`
     * (milliseconds) and match it against a route of [lat, lon] pairs.
     * Throws when the snapshot is stale, ahead of the clock or damaged.
     */
    match(source, snapshot, route, now) {
      const value = code(source, now)
      const held = []
      try {
        held.push(put(snapshot))
        held.push(put(route))
        return take(x.traffic_match(value, ...held[0], ...held[1], now))
      } finally {
        for (const [ptr, len] of held) x.traffic_dealloc(ptr, len)
      }
    },
  }
}
