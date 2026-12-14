// FPK1 stores both ends of every edge. Bits 0 and 1 allow forward and reverse
// traversal. Bit 2 marks steps. Higher bits index the street name table.
const valid = (ok) => {
  if (!ok) throw new RangeError('Invalid footpath network')
}
const cell = (y, x) => y * 200000 + x
const scale = (y) => 1.112 * Math.cos((y * Math.PI) / 18e6)
const xy = ({ lat, lon }) => [lon, lat]

function decode(bytes) {
  valid(bytes instanceof Uint8Array && bytes.length >= 20 && bytes.length <= 48000000)
  const header = new DataView(bytes.buffer, bytes.byteOffset, 20)
  const size = header.getUint32(4, true)
  valid(header.getUint32(0) === 0x46504b31 && size <= 6000000 && size + 20 <= bytes.length)
  const meta = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(20, 20 + size)))
  const { vertices: n, arcs: m, names } = meta
  let cursor = 20 + size
  valid(
    n === header.getUint32(8, true) &&
      m === header.getUint32(12, true) &&
      names.length === header.getUint32(16, true),
  )
  valid(
    Number.isInteger(n) &&
      n >= 2 &&
      n <= 2500000 &&
      Number.isInteger(m) &&
      m >= 2 &&
      m <= 6000000 &&
      bytes.length - cursor >= 3 * n + 2 * m,
  )
  valid(
    Array.isArray(names) &&
      names.length <= 250000 &&
      names.every((name) => typeof name === 'string' && name.length <= 160),
  )
  function read() {
    let value = 0
    for (let shift = 0; shift < 28; shift += 7) {
      const byte = bytes[cursor++]
      value |= (byte & 127) << shift
      if (byte < 128) return value
    }
    throw new RangeError('Invalid integer')
  }
  function delta() {
    const n = read()
    return (n >>> 1) ^ -(n & 1)
  }
  const y = new Int32Array(n),
    x = new Int32Array(n),
    offset = new Uint32Array(n + 1),
    to = new Uint32Array(m),
    flags = new Uint32Array(m)
  const grid = new Map()
  let lat = 0,
    lon = 0,
    k = 0,
    previous = -Infinity
  for (let i = 0; i < n; i++) {
    lat += delta()
    lon += delta()
    valid(Math.abs(lat) <= 8000000 && Math.abs(lon) <= 18000000)
    y[i] = lat
    x[i] = lon
    const key = cell(Math.floor(lat / 100), Math.floor(lon / 200))
    if (key !== previous) {
      valid(key > previous)
      grid.set(key, [i, 0])
      previous = key
    }
    grid.get(key)[1] = i + 1
    offset[i] = k
    const count = read()
    valid(count >= 1 && count <= 128 && k + count <= m)
    for (let j = 0; j < count; j++) {
      const v = i + delta(),
        tags = read()
      valid(v >= 0 && v < n && v !== i && (tags & 3) !== 0 && tags >>> 3 < names.length)
      to[k] = v
      flags[k++] = tags
    }
  }
  valid(k === m && cursor === bytes.length)
  offset[n] = m
  return { grid, y, x, offset, to, flags, meta }
}

// Small, bounded searches need storage only for the neighbourhood visited.
function search(source, limit, mask, graph) {
  const { offset, to, flags, y, x } = graph
  const best = new Map(),
    heap = []
  function push(node, cost, parent, tags) {
    if (cost > limit || cost >= (best.get(node)?.cost ?? Infinity)) return
    const row = { node, cost, parent, tags }
    best.set(node, row)
    let i = heap.length
    while (i) {
      const p = (i - 1) >>> 1
      if (heap[p].cost <= cost) break
      heap[i] = heap[p]
      i = p
    }
    heap[i] = row
  }
  const { u, v, t, tags, length, gap } = source
  if (!t || tags & (3 ^ mask)) push(u, gap + t * length, null, t ? tags : 0)
  if (t === 1 || tags & mask) push(v, gap + (1 - t) * length, null, t === 1 ? 0 : tags)
  while (heap.length) {
    const row = heap[0],
      last = heap.pop()
    if (heap.length) {
      let i = 0
      for (;;) {
        let j = i * 2 + 1
        if (j >= heap.length) break
        if (j + 1 < heap.length && heap[j + 1].cost < heap[j].cost) j++
        if (heap[j].cost >= last.cost) break
        heap[i] = heap[j]
        i = j
      }
      heap[i] = last
    }
    const a = row.node
    if (row !== best.get(a)) continue
    for (let i = offset[a]; i < offset[a + 1]; i++) {
      const b = to[i]
      if (!(flags[i] & mask) || best.get(b)?.cost <= row.cost) continue
      const dx = (x[b] - x[a]) * scale((y[a] + y[b]) / 2),
        dy = (y[b] - y[a]) * 1.112
      push(b, row.cost + Math.sqrt(dx * dx + dy * dy), row, flags[i])
    }
  }
  return best
}

/** Open the decompressed bytes of a regional OSM-derived walking network. No I/O or storage. */
export function openFootpaths(bytes) {
  const graph = decode(bytes)
  const { grid, y, x, offset, to, flags, meta } = graph
  const snaps = new WeakMap()
  function snap(pin) {
    const { lat, lon } = pin
    valid(Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 80 && Math.abs(lon) <= 180)
    const cached = snaps.get(pin)
    if (cached && cached.lat === lat && cached.lon === lon) return cached.match
    const py = lat * 1e5,
      px = lon * 1e5,
      s = scale(py)
    const row = Math.floor(py / 100),
      col = Math.floor(px / 200),
      span = Math.ceil((35 / s + 45) / 200)
    let best = 35 * 35,
      match = null
    for (let a = row - 1; a <= row + 1; a++)
      for (let b = col - span; b <= col + span; b++) {
        const bounds = grid.get(cell(a, b))
        if (!bounds) continue
        for (let u = bounds[0]; u < bounds[1]; u++) {
          const dx = (px - x[u]) * s,
            dy = (py - y[u]) * 1.112
          if (Math.abs(dx) > 86 || Math.abs(dy) > 86) continue
          for (let i = offset[u]; i < offset[u + 1]; i++) {
            const v = to[i]
            if (v < u) continue
            const east = (x[v] - x[u]) * s,
              north = (y[v] - y[u]) * 1.112,
              d = east * east + north * north
            // A round trip through decimal degrees can move an exact junction by
            // a fraction of a micrometre onto an inbound one-way edge.
            const projected = d ? (dx * east + dy * north) / d : 0
            const t = projected < 1e-8 ? 0 : projected > 1 - 1e-8 ? 1 : projected
            const error = (dx - east * t) ** 2 + (dy - north * t) ** 2
            if (error >= best) continue
            best = error
            const length = Math.hypot((x[v] - x[u]) * scale((y[u] + y[v]) / 2), north)
            match = {
              u,
              v,
              t,
              length,
              tags: flags[i],
              gap: Math.sqrt(error),
              point: [(x[u] + t * (x[v] - x[u])) / 1e5, (y[u] + t * (y[v] - y[u])) / 1e5],
            }
          }
        }
      }
    snaps.set(pin, { lat, lon, match })
    return match
  }

  /** Find paths between a pin and several others. In reverse, every route ends at the pin. */
  function routes(pin, others, { reverse = false, limit = 1100, geometry = true } = {}) {
    valid(Number.isFinite(limit) && limit >= 0 && limit <= 5000)
    const mask = reverse ? 2 : 1
    let source, tree
    return others.map((other) => {
      if (pin.lat === other.lat && pin.lon === other.lon) {
        valid(
          Number.isFinite(pin.lat) &&
            Math.abs(pin.lat) <= 80 &&
            Number.isFinite(pin.lon) &&
            Math.abs(pin.lon) <= 180,
        )
        return { metres: 0, steps: false, via: [], coordinates: [], gaps: [0, 0] }
      }
      source ??= snap(pin)
      if (!source) return null
      const target = snap(other)
      if (!target) return null
      tree ??= search(source, limit, mask, graph)
      const { u, v, t, tags, gap, length } = target
      let cost = Infinity,
        path,
        final
      function finish(node, extra, edge) {
        const row = tree.get(node)
        if (row && row.cost + extra + gap < cost) {
          cost = row.cost + extra + gap
          path = row
          final = edge
        }
      }
      if (!t || tags & mask) finish(u, t * length, t ? tags : 0)
      if (t === 1 || tags & (3 ^ mask)) finish(v, (1 - t) * length, t === 1 ? 0 : tags)
      if (source.u === u && source.v === v && (t === source.t || tags & (t > source.t ? mask : 3 ^ mask))) {
        const direct = source.gap + gap + Math.abs(t - source.t) * length
        if (direct < cost) {
          cost = direct
          path = null
          final = t === source.t ? 0 : tags
        }
      }
      if (cost > limit) return null
      const metres = Math.ceil(cost)
      if (!geometry) return { metres }
      const coords = [xy(other), target.point],
        via = []
      let steps = false
      function describe(tag) {
        if (tag & 4) steps = true
        const name = meta.names[tag >>> 3]
        if (name && via.at(-1) !== name) via.push(name)
      }
      describe(final)
      for (let row = path; row; row = row.parent) {
        coords.push([x[row.node] / 1e5, y[row.node] / 1e5])
        describe(row.tags)
      }
      coords.push(source.point, xy(pin))
      const gaps = [gap, source.gap].map(Math.round)
      if (!reverse) {
        coords.reverse()
        gaps.reverse()
        via.reverse()
      }
      return { metres, coordinates: coords, gaps, via, steps }
    })
  }
  /** Copy nearby edges into a compact drawing buffer, without exposing the full network. */
  function nearby(coordinates) {
    const cells = new Set()
    for (const [lon, lat] of coordinates) {
      valid(Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 80 && Math.abs(lon) <= 180)
      const row = Math.floor(lat * 1000),
        col = Math.floor(lon * 500)
      for (let a = row - 1; a <= row + 1; a++) for (let b = col - 1; b <= col + 1; b++) cells.add(cell(a, b))
      if (cells.size >= 96) break
    }
    const names = [''],
      local = new Map([[0, 0]]),
      lines = []
    outer: for (const key of cells) {
      const bounds = grid.get(key)
      if (!bounds) continue
      for (let u = bounds[0]; u < bounds[1]; u++)
        for (let i = offset[u]; i < offset[u + 1]; i++) {
          const v = to[i]
          if (v < u) continue
          const id = flags[i] >>> 3
          if (!local.has(id)) {
            local.set(id, names.length)
            names.push(meta.names[id])
          }
          lines.push(x[u], y[u], x[v], y[v], local.get(id))
          if (lines.length >= 30000) break outer
        }
    }
    return { segments: new Int32Array(lines), names }
  }
  return { routes, nearby, vertices: y.length, arcs: to.length, source: meta.source }
}
