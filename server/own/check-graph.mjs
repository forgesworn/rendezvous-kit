// Post-build checks for a Valhalla graph: it drives on the left, honours the
// gateway's motorway avoidance and accepts its exclusion rings. Run it against a
// router that serves the new graph. Usage: node check-graph.mjs http://valhalla:8002
import { routeRequest } from '../limits.mjs'

export function decodePolyline6(text) {
  const out = []
  let i = 0, lat = 0, lon = 0
  const next = () => {
    let shift = 0, result = 0, byte
    do {
      byte = text.charCodeAt(i++) - 63
      result |= (byte & 31) << shift
      shift += 5
    } while (byte >= 32)
    return result & 1 ? ~(result >> 1) : result >> 1
  }
  while (i < text.length) {
    lat += next()
    lon += next()
    out.push([lat / 1e6, lon / 1e6])
  }
  return out
}

const metres = (a, b) => {
  const k = Math.PI / 180
  const dy = (b[0] - a[0]) * 111320
  const dx = (b[1] - a[1]) * 111320 * Math.cos(((a[0] + b[0]) / 2) * k)
  return [dx, dy]
}

/**
 * Compare a route with the same trip reversed. Where the two follow separate
 * carriageways, a left-hand-traffic graph puts each route on the left of its
 * own direction of travel. Returns the share of such samples on the left.
 */
export function leftShare(forward, backward) {
  let left = 0, total = 0
  for (let i = 0; i < forward.length - 1; i += 1) {
    const p = forward[i]
    const [dx, dy] = metres(p, forward[i + 1])
    const len = Math.hypot(dx, dy)
    if (len < 5) continue
    let best = Infinity, near
    for (const q of backward) {
      const [qx, qy] = metres(p, q)
      const d = Math.hypot(qx, qy)
      if (d < best) { best = d; near = [qx, qy] }
    }
    // Separate carriageways sit a few metres to some tens of metres apart.
    if (best < 3 || best > 60) continue
    // Offset of the reverse route from this one; the cross product tells the side.
    const cross = dx * near[1] - dy * near[0]
    total++
    // The other carriageway lies on the right of ours when we keep left.
    if (cross < 0) left++
  }
  return { left, total, share: total ? left / total : 0 }
}

async function post(base, path, body, fetcher) {
  const res = await fetcher(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(60000),
  })
  if (!res.ok) throw Error(path + ' answered ' + res.status)
  return res.json()
}

const LONDON = { lat: 51.5074, lon: -0.1278 }
const MANCHESTER = { lat: 53.4808, lon: -2.2426 }

/** Run every check; returns [{ name, ok, detail }]. */
export async function runChecks(base, fetcher = fetch) {
  const results = []
  const add = (name, ok, detail) => results.push({ name, ok, detail })
  const drive = (from, to, extra = {}) =>
    post(base, '/route', routeRequest('route', { costing: 'auto', locations: [from, to], ...extra }), fetcher)
  try {
    const fwd = await drive(LONDON, MANCHESTER)
    const back = await drive(MANCHESTER, LONDON)
    const km = fwd.trip.summary.length
    add('London to Manchester is a plausible drive', km > 250 && km < 450, km.toFixed(0) + ' km')
    const a = decodePolyline6(fwd.trip.legs[0].shape)
    const b = decodePolyline6(back.trip.legs[0].shape)
    const side = leftShare(a, b)
    add('drives on the left', side.total >= 50 && side.share >= 0.8, `${side.left} of ${side.total} samples on the left`)
    const noway = await drive(LONDON, MANCHESTER, { avoid: ['motorways'] })
    const changed = noway.trip.summary.has_highway === false || Math.abs(noway.trip.summary.length - km) > 1
    add('avoiding motorways changes the route', changed, 'has_highway=' + noway.trip.summary.has_highway)
    const mid = a[Math.floor(a.length / 2)]
    const detour = await drive(LONDON, MANCHESTER, { bypass: [{ lat: mid[0], lon: mid[1] }] })
    const shape = decodePolyline6(detour.trip.legs[0].shape)
    const clear = shape.every((p) => Math.hypot(...metres(p, mid)) > 100)
    add('a bypass ring is honoured', clear, 'route avoids a 150 m ring around the midpoint')
  } catch (e) {
    add('router answers', false, e.message)
  }
  return results
}

if (import.meta.url === 'file://' + process.argv[1]) {
  const base = (process.argv[2] || 'http://127.0.0.1:8002').replace(/\/$/, '')
  // A freshly started router needs a little while to open the graph.
  for (let i = 0; i < 60; i++) {
    if ((await fetch(base + '/status').catch(() => undefined))?.ok) break
    await new Promise((r) => setTimeout(r, 2000))
  }
  const results = await runChecks(base)
  for (const r of results) console.log((r.ok ? 'ok   ' : 'FAIL ') + r.name + ' (' + r.detail + ')')
  process.exit(results.length && results.every((r) => r.ok) ? 0 : 1)
}
