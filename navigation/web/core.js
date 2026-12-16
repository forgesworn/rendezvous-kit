// Thin binding over the Rust navigation core (core.wasm). Every decision about
// routes, guidance, traffic and search is made there. This file only moves
// bytes in and JSON out, and frees what it borrows.

const encoder = new TextEncoder()
const decoder = new TextDecoder()
/** A journey's stages in travel order, as the core numbers them. */
const stageCode = (stage) => {
  const code = { firstWalk: 0, road: 1, walk: 2 }[stage]
  if (code === undefined) throw Error('No such stage')
  return code
}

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

  // Each plan's handle, so a trip can copy an option out of it.
  const plans = new WeakMap()
  const session = (ptr) => {
    const h = owned(handle(ptr), x.nav_guide_free)
    return {
      info: () => take(x.nav_guide_info(h.ptr)),
      /** The request for a new route for this stage from a position. */
      reroute: (lat, lon) => take(x.nav_guide_reroute(h.ptr, lat, lon)),
      /** Follow the router's answer in place when it still fits; returns the new info. */
      replace: (request, response) => take(call((a, b, c, d) => x.nav_guide_replace(h.ptr, a, b, c, d), [request, response])),
      fix: (lat, lon, accuracy, time) => take(x.nav_guide_fix(h.ptr, lat, lon, accuracy, time)),
      reset: () => x.nav_guide_reset(h.ptr),
      free: h.free,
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
      const plan = {
        summary: () => take(x.nav_plan_summary(h.ptr)),
        /** The walking request for option `index`'s first ('firstWalk') or final ('walk') walk. */
        walkRequest: (index, stage) => take(x.nav_plan_walk_request(h.ptr, index, stageCode(stage))),
        /** Check the router's answer to that request; returns the updated summary. */
        walk: (index, stage, response) => take(call((p, l) => x.nav_plan_walk(h.ptr, index, stageCode(stage), p, l), [response])),
        /** Match a snapshot from 'wales' or 'scotland' as it stands at `now`. */
        traffic: (bulletin, now, source = 'wales') => {
          const code = { wales: 0, scotland: 1 }[source]
          if (code === undefined) throw Error('Unknown traffic source')
          return take(call((p, l) => x.nav_plan_traffic(h.ptr, p, l, now, code), [bulletin]))
        },
        journey: (index, name) => take(call((p, l) => x.nav_plan_journey(h.ptr, index, p, l), [name])),
        free: h.free,
      }
      plans.set(plan, h)
      return plan
    },
    /** A trip with stops, built from separately planned legs. Free it when done. */
    trip() {
      const h = owned(handle(x.nav_trip_new()), x.nav_trip_free)
      return {
        /** Copy option `index` of `plan` (with its checked walks) into leg `leg`; returns the summary with no stays. */
        set: (leg, plan, index) => {
          const p = plans.get(plan)
          if (!p) throw Error('No plan')
          return take(x.nav_trip_set(h.ptr, leg, p.ptr, index))
        },
        /** Totals and each leg's times from minute 0, given the stays between legs. */
        summary: (stays) => take(call((p, l) => x.nav_trip_summary(h.ptr, p, l), [stays])),
        /** The planner's saved itinerary (version 2), given each leg's destination name. */
        record: (names, stays, index = 0) => take(call((a, b, c, d) => x.nav_trip_record(h.ptr, a, b, c, d, index), [names, stays])),
        free: h.free,
      }
    },
    /** The totals and leg times of a saved trip with stops (version 2), in a trip summary's shape. */
    savedTripSummary(record) {
      return take(call(x.nav_trip_saved_summary, [record]))
    },
    /** Prepare to follow one stage of a saved journey ('firstWalk', 'road'
     * or 'walk'; the road by default). Free it when guidance stops. */
    guide(journey, stage = 'road') {
      return session(call((p, l) => x.nav_guide_open(p, l, stageCode(stage)), [journey]))
    },
    /** Check a whole saved trip with stops (version 2), then follow one stage
     * of part `part`. Free it when guidance stops. */
    guidePart(record, part, stage) {
      return session(call((p, l) => x.nav_guide_open_part(p, l, part, stageCode(stage)), [record]))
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
    /** The map squares to fetch along a route given as [[lat, lon], ...]: [[z, x, y], ...], coarse levels first. */
    mapCorridor: (route) => take(call(x.nav_map_corridor, [route])),
    /** One step of the follow camera, as JSON: see the core's map module. */
    mapFollow: (step) => take(call(x.nav_map_follow, [step])),
    postcodeArea: (query) => take(call(x.nav_postcode_area, [query])),
    /** Read a pairing link, hand-off link or bare key into { service, key }; `loopback` lets http through for 127.0.0.1 and localhost (check builds). */
    pairing: (text, loopback = false) => take(call((p, l) => x.nav_pairing(p, l, loopback ? 1 : 0), [text])),
    postcodeMatch: (pack, query) => take(call(x.nav_postcode_match, [pack, query])),
  }
}
