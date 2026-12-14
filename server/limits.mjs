// Narrow public contract. Never forward caller-controlled URLs, options or headers.
function check(ok) {
  if (!ok) throw Error('Invalid request')
}
function locations(values, min, max) {
  check(Array.isArray(values) && values.length >= min && values.length <= max)
  return values.map(({ lat, lon }) => {
    check(
      Number.isFinite(lat) &&
        Number.isFinite(lon) &&
        lat >= 49.5 &&
        lat <= 61.1 &&
        lon >= -10.8 &&
        lon <= 2.1,
    )
    // Keep endpoints near the selected pin. A distant ferry connection can
    // otherwise produce a zero-minute trip for towns outside the road graph.
    return { lat, lon, search_cutoff: 500 }
  })
}
/** Construct a bounded Valhalla request from the supported planner fields. */
export function routeRequest(action, body) {
  const { costing } = body
  check(['pedestrian', 'auto', 'bicycle'].includes(costing))
  // Prefer land routes. A passenger ferry can otherwise appear faster than
  // walking across a bridge because the graph does not know departure times.
  // Keep contours, comparison times and turn directions on the same profile.
  const profile = { costing, costing_options: { [costing]: { use_ferry: 0 } } }
  // Up to three 150 m discs. Valhalla accepts [longitude, latitude] rings.
  // Circumscribe the disc so the chords stay outside the requested radius.
  if (body.bypass !== undefined) {
    check(action === 'route' && costing === 'auto')
    // Keep single-point requests from earlier offline installations working.
    const points = locations(Array.isArray(body.bypass) ? body.bypass : [body.bypass], 1, 3)
    check(new Set(points.map((p) => p.lat + ',' + p.lon)).size === points.length)
    const rad = Math.PI / 180
    const span = 151 / (6371000 * rad * Math.cos(Math.PI / 16))
    profile.exclude_polygons = points.map(({ lat, lon }) =>
      Array.from({ length: 16 }, (_, i) => {
        const angle = (i * Math.PI) / 8
        return [lon + (span * Math.cos(angle)) / Math.cos(lat * rad), lat + span * Math.sin(angle)]
      }),
    )
  }
  const { avoid } = body
  if (avoid !== undefined) {
    check(costing === 'auto' && ['route', 'sources_to_targets'].includes(action))
    check(
      Array.isArray(avoid) &&
        avoid.length >= 1 &&
        avoid.length <= 3 &&
        new Set(avoid).size === avoid.length &&
        avoid.every((key) => ['tolls', 'motorways', 'ferries'].includes(key)),
    )
    // Ferry avoidance already has the strongest land bias. Directions checks
    // the actual flags for each returned path, including alternatives.
    const auto = profile.costing_options.auto
    if (avoid.includes('tolls')) {
      auto.use_tolls = 0
      auto.toll_booth_penalty = 3600
    }
    if (avoid.includes('motorways')) auto.use_highways = 0
  }
  if (action === 'isochrone') {
    const time = body.contours?.[0]?.time
    check(Number.isInteger(time) && time >= 1 && time <= 120)
    return {
      ...profile,
      locations: locations(body.locations, 1, 1),
      contours: [{ time }],
      polygons: true,
      generalize: 12,
    }
  }
  if (action === 'route') {
    const { alternates } = body
    check(alternates === undefined || alternates === 0 || alternates === 1 || alternates === 2)
    return {
      ...(alternates ? { alternates } : {}),
      ...profile,
      locations: locations(body.locations, 2, 2),
      directions_type: 'instructions',
      language: 'en-GB',
      units: 'kilometers',
    }
  }
  if (action === 'sources_to_targets')
    return { ...profile, sources: locations(body.sources, 1, 5), targets: locations(body.targets, 1, 25) }
  throw Error('Unsupported')
}
/** Limit the download to a small part of the regional map. */
export function extractBox({ bbox, maxzoom }) {
  check(Array.isArray(bbox) && bbox.length === 4 && bbox.every(Number.isFinite) && maxzoom === 15)
  const [w, s, e, n] = bbox
  check(w >= -10.8 && e <= 2.1 && s >= 49.5 && n <= 61.1 && w < e && s < n && e - w <= 0.5 && n - s <= 0.5)
  return [w, s, e, n]
}
