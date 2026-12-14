// The planner and the gateway both limit the number and size of exclusion
// circles. A saved journey carries the chosen centres, never the source alerts.
export const areaLimit = 3
export const radius = 150

/** Check the compact per-leg representation before routing or opening a saved drive. */
export function validAreas(areas) {
  return (
    Array.isArray(areas) &&
    areas.length >= 1 &&
    areas.length <= areaLimit &&
    areas.every(
      (p) =>
        p &&
        typeof p === 'object' &&
        Object.keys(p).length === 2 &&
        Number.isFinite(p.lat) &&
        p.lat >= 49.5 &&
        p.lat <= 61.1 &&
        Number.isFinite(p.lon) &&
        p.lon >= -10.8 &&
        p.lon <= 2.1,
    ) &&
    new Set(areas.map((p) => p.lat + ',' + p.lon)).size === areas.length
  )
}

/** Check the full road geometry, including the middle of long segments. */
export function clearOf(track, point) {
  return track.locate(point.lat, point.lon).offsetMetres > radius
}

/** Keep marked points paired with their original leg across a drive comparison. */
export function legAreas(trip) {
  return (trip?.parts ?? [{ selected: trip }]).map((p) => p.selected?.journey?.detours)
}

/** State which additional points go to the router before consent. */
export function areaNotice(count) {
  if (!count) return ''
  return count === 1
    ? ' The request includes the centre of your marked area.'
    : ' Driving requests include the centres of your marked areas for each leg.'
}

/** Render the active areas on a local Leaflet layer without requesting any tiles. */
export function drawAreas(layer, areas, ring = L.circle) {
  for (const { lat, lon } of areas ?? []) {
    const point = [lat, lon]
    ring(point, {
      className: 'avoided-area',
      radius,
      interactive: false,
      color: '#b63c21',
      weight: 2,
      fillOpacity: 0.2,
    }).addTo(layer)
    L.circleMarker(point, {
      interactive: false,
      color: 'white',
      weight: 2,
      radius: 5,
      fillOpacity: 1,
      fillColor: '#a2371d',
    }).addTo(layer)
  }
}

/** Keep router order and test every marked area against the whole alternative. */
export function clearChoices(part, areas, trackFor) {
  return (part.choices ?? []).filter(
    (trip) => trip !== part.selected && areas.every((point) => clearOf(trackFor(trip), point)),
  )
}
