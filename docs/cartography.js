// Labels use the same Protomaps geometry and 4096-unit squares as the local overview.
// Keep short, reasonably straight spans so a name cannot bridge a road bend.
const pointKinds = new Set([
  'station',
  'museum',
  'library',
  'hospital',
  'attraction',
  'park',
  'garden',
  'theatre',
  'cinema',
  'university',
])
function title(value) {
  if (
    typeof value !== 'string' ||
    value.length > 56 ||
    /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value)
  )
    return ''
  return value.trim()
}

function runs(points, scale, add) {
  let a = points[0],
    b = a
  for (let i = 1; i < points.length; i++) {
    const p = points[i]
    const x = b.x - a.x,
      y = b.y - a.y,
      u = p.x - b.x,
      v = p.y - b.y
    const dot = x * u + y * v
    if ((x || y) && (u || v) && (dot <= 0 || Math.abs(x * v - y * u) > 0.14 * dot)) {
      add(a, b, scale)
      a = b
    }
    b = p
  }
  if (a && b !== a) add(a, b, scale)
}

/** Extract compact name candidates from a decoded Protomaps tile. */
export function tileNames(layers, z) {
  const rows = []
  for (const group of ['places', 'pois', 'roads']) {
    const layer = layers[group]
    if (!layer || (z === 8 && group === 'pois') || (z !== 8 && group === 'places')) continue
    for (let i = 0; i < layer.length; i++) {
      const f = layer.feature(i)
      const p = f.properties,
        k = p.kind
      const scale = 4096 / f.extent
      if (!Number.isFinite(scale) || scale <= 0) continue
      if (group === 'roads') {
        if (f.type !== 2 || !['highway', 'major_road', 'minor_road', 'path'].includes(k)) continue
        const shield = z === 8
        const name = shield ? title(p.ref) : title(p.name) || title(p['name:en'])
        if (!name || (shield && !/^[AMNR][0-9]{1,4}(?:\(M\))?$/.test(name))) continue
        const kind = shield ? 'shield' : k === 'path' ? 'path' : 'road'
        let best
        for (const part of f.loadGeometry()) {
          runs(part, scale, (a, b, s) => {
            const x = Math.round(a.x * s),
              y = Math.round(a.y * s),
              u = Math.round(b.x * s),
              v = Math.round(b.y * s)
            if (x + u < 0 || x + u >= 8192 || y + v < 0 || y + v >= 8192) return
            const length = Math.hypot(u - x, v - y)
            if (length < (shield ? 12 : z === 12 ? 105 : 38)) return
            if (shield) {
              if (!best || length > best[0]) best = [length, Math.round((x + u) / 2), Math.round((y + v) / 2)]
            } else rows.push([kind, name, x, y, u, v])
          })
        }
        if (best) rows.push([kind, name, best[1], best[2]])
      } else {
        if (f.type !== 1) continue
        if (group === 'places' ? k !== 'locality' || !(p.population_rank >= 8) : !pointKinds.has(k)) continue
        const name = title(p.name) || title(p['name:en'])
        if (!name) continue
        const point = f.loadGeometry()[0]?.[0]
        if (!point) continue
        const x = Math.round(point.x * scale),
          y = Math.round(point.y * scale)
        if (x >= 0 && x < 4096 && y >= 0 && y < 4096) rows.push([k, name, x, y])
      }
    }
  }
  return rows
}

/** Join short named edges at shared ends, splitting labels at bends or forks. */
export function pathNames(segments) {
  const points = new Map(),
    rows = []
  function vertex(name, p) {
    const key = name + '|' + p.x + ',' + p.y
    if (!points.has(key)) points.set(key, { name, p, links: new Set() })
    return points.get(key)
  }
  for (const [raw, a, b] of segments) {
    const name = title(raw)
    if (!name) continue
    const u = vertex(name, a),
      v = vertex(name, b)
    if (u === v) continue
    u.links.add(v)
    v.links.add(u)
  }
  for (const u of points.values()) u.end = u.links.size !== 2
  function follow(start) {
    while (start.links.size) {
      const part = [start.p]
      let u = start
      do {
        const v = u.links.values().next().value
        u.links.delete(v)
        v.links.delete(u)
        part.push(v.p)
        u = v
      } while (!u.end && u.links.size)
      runs(part, 1, (a, b) => rows.push(['path', start.name, a.x, a.y, b.x, b.y]))
    }
  }
  for (const v of points.values()) if (v.end) follow(v)
  for (const v of points.values()) if (v.links.size) follow(v) // closed loops
  return rows
}
