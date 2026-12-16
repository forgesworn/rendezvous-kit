// Valhalla's native reply has spoken instructions and signs. Its OSRM
// serialisation has the turn lanes on each approach, even between manoeuvres.
// Match complete polyline6 shapes and every step boundary before joining them.
function junctions(leg, route) {
  const turns = leg.maneuvers
  const steps = route.legs?.[0]?.steps
  if (
    route.legs?.length !== 1 ||
    !Array.isArray(turns) ||
    !Array.isArray(steps) ||
    steps.length !== turns.length ||
    steps.length > 10000
  )
    return
  const rows = []
  let previous = -1
  for (const [i, step] of steps.entries()) {
    const points = step?.intersections
    const start = turns[i]?.begin_shape_index
    const end = turns[i + 1]?.begin_shape_index
    if (!Array.isArray(points) || !points.length || points[0]?.geometry_index !== start) return
    for (const p of points) {
      const index = p?.geometry_index
      if (!Number.isInteger(index) || index < previous || (end !== undefined && index >= end)) return
      previous = index
      if (!Array.isArray(p.lanes) || p.lanes.length < 2 || p.lanes.length > 12 || !index || !end) continue
      if (rows.length >= 2048 || rows.at(-1)?.geometry_index === index) return
      rows.push({
        geometry_index: index,
        location: p.location,
        lanes: p.lanes.map(({ indications, active, valid, valid_indication }) => ({
          indications,
          active,
          valid,
          ...(valid_indication === undefined ? {} : { valid_indication }),
        })),
      })
    }
  }
  if (rows.length) return rows
}

/** Extend only paths with one unambiguous match, independent of alternative order. */
export function attachLanes(native, extra) {
  if (extra?.code !== 'Ok' || !Array.isArray(extra.routes) || extra.routes.length > 3) return false
  let added = false
  for (const path of [native, ...(native.alternates ?? [])]) {
    const leg = path.trip?.legs?.[0]
    if (path.trip?.legs?.length !== 1 || !leg?.shape) continue
    const matches = extra.routes.filter((route) => route?.geometry === leg.shape)
    if (matches.length !== 1) continue
    const rows = junctions(leg, matches[0])
    if (rows) {
      leg.lane_guidance = rows
      added = true
    }
  }
  return added
}

const limit = 4 * 1024 * 1024
/** Bound optional work. Failure, large replies and unmatched shapes leave the
 * original directions intact. The only input is the sanitised loopback profile. */
export async function laneResponse(bytes, request, signal, fetcher = fetch) {
  if (bytes.length > 1024 * 1024 || signal.aborted) return bytes
  try {
    const response = await fetcher((process.env.VALHALLA_URL || 'http://127.0.0.1:18572') + '/route', {
      method: 'POST',
      body: JSON.stringify({ ...request, format: 'osrm' }),
      headers: { 'content-type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]),
    })
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit) {
      await response.body?.cancel()
      return bytes
    }
    const parts = []
    let length = 0
    for await (const chunk of response.body) {
      length += chunk.length
      if (length > limit) return bytes
      parts.push(chunk)
    }
    const reply = JSON.parse(bytes)
    if (attachLanes(reply, JSON.parse(Buffer.concat(parts, length)))) {
      const result = Buffer.from(JSON.stringify(reply))
      if (result.length <= bytes.length + 512 * 1024) return result
    }
  } catch {
    // No retries or outside providers.
  }
  return bytes
}
