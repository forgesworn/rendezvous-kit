// Thin binding over the Rust navigation core (core.wasm). Every decision about
// routes, guidance, traffic and search is made there. This file only moves
// bytes in and JSON out, and frees what it borrows.

const encoder = new TextEncoder()
const decoder = new TextDecoder()

/** Load the core from bytes or a same-origin URL. */
export async function loadCore(source = new URL('./core.wasm', import.meta.url)) {
  const bytes = source instanceof Uint8Array ? source : new Uint8Array(await (await fetch(source)).arrayBuffer())
  const { instance } = await WebAssembly.instantiate(bytes)
  const x = instance.exports

  const put = (value) => {
    const data = value instanceof Uint8Array ? value : encoder.encode(typeof value === 'string' ? value : JSON.stringify(value))
    const ptr = x.nav_alloc(data.length)
    if (!ptr && data.length) throw Error('Not enough memory')
    new Uint8Array(x.memory.buffer, ptr, data.length).set(data)
    return [ptr, data.length]
  }
  const take = (buf) => {
    const view = new DataView(x.memory.buffer)
    const ptr = view.getUint32(buf, true)
    const len = view.getUint32(buf + 4, true)
    const text = decoder.decode(new Uint8Array(x.memory.buffer, ptr, len))
    x.nav_buffer_free(buf)
    const value = JSON.parse(text)
    if (value && typeof value === 'object' && !Array.isArray(value) && typeof value.error === 'string')
      throw Error(value.error)
    return value
  }
  // Pass each input as (pointer, length), then release the copies.
  const call = (fn, inputs, ...rest) => {
    const held = inputs.map(put)
    try {
      return fn(...held.flat(), ...rest)
    } finally {
      for (const [ptr, len] of held) x.nav_dealloc(ptr, len)
    }
  }
  const handle = (ptr) => {
    if (!ptr) take(x.nav_error())
    return ptr
  }
  const owned = (ptr, free) => {
    let live = true
    return {
      get ptr() {
        if (!live) throw Error('Released')
        return ptr
      },
      free() {
        if (live) free(ptr)
        live = false
      },
    }
  }

  return {
    /** Router body for {from, to, mode, avoid?, alternates?}. */
    routeRequest(input) {
      return take(call(x.nav_route_request, [input]))
    },
    /** Decode a router response. Free the plan when the options are closed. */
    plan(request, response) {
      const h = owned(handle(call(x.nav_plan_new, [request, response])), x.nav_plan_free)
      return {
        summary: () => take(x.nav_plan_summary(h.ptr)),
        /** Match a snapshot from 'wales' or 'scotland' as it stands at `now`. */
        traffic: (bulletin, now, source = 'wales') => {
          const code = { wales: 0, scotland: 1 }[source]
          if (code === undefined) throw Error('Unknown traffic source')
          return take(call((p, l) => x.nav_plan_traffic(h.ptr, p, l, now, code), [bulletin]))
        },
        journey: (index, name) => take(call((p, l) => x.nav_plan_journey(h.ptr, index, p, l), [name])),
        free: h.free,
      }
    },
    /** Prepare to follow a saved journey. Free it when guidance stops. */
    guide(journey) {
      const h = owned(handle(call(x.nav_guide_new, [journey])), x.nav_guide_free)
      return {
        info: () => take(x.nav_guide_info(h.ptr)),
        fix: (lat, lon, accuracy, time) => take(x.nav_guide_fix(h.ptr, lat, lon, accuracy, time)),
        reset: () => x.nav_guide_reset(h.ptr),
        free: h.free,
      }
    },
    /** Index the fixed town directory. */
    towns(rows) {
      const h = owned(handle(call(x.nav_towns_new, [rows])), x.nav_towns_free)
      return {
        search: (query) => take(call((p, l) => x.nav_towns_search(h.ptr, p, l), [query])),
        free: h.free,
      }
    },
    /** Index the town list with a landmark list and an RVS1 street index
     * (uncompressed bytes; either may be empty). `complete` marks the
     * planner's full venue and street lists rather than the bundled subsets.
     * Searching sends nothing. */
    directory(towns, landmarks = new Uint8Array(), streets = new Uint8Array(), complete = false) {
      const h = owned(handle(call(x.nav_directory_new, [towns, landmarks, streets], complete ? 1 : 0)), x.nav_directory_free)
      return {
        /** `near` is a point already chosen, such as the other end of the trip. */
        search: (text, near) => take(call((p, l) => x.nav_directory_search(h.ptr, p, l), [near ? { text, near } : { text }])),
        free: h.free,
      }
    },
    postcodeArea: (query) => take(call(x.nav_postcode_area, [query])),
    postcodeMatch: (pack, query) => take(call(x.nav_postcode_match, [pack, query])),
  }
}
