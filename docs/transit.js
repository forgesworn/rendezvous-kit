import { prepareRoute } from './map/index.js'

/** Draw each reported stage independently. Missing shapes cannot join unrelated stops. */
export function transitStages(route, project, layer, colour) {
  const stages = route.timetable.legs.map((leg) => leg.coordinates.map(([lon, lat]) => project({ lat, lon })))
  for (const [i, path] of stages.entries()) {
    if (!path.length) continue
    const walk = route.timetable.legs[i].mode === 'WALK'
    const mapped = route.timetable.legs[i].walk
    const line = mapped ? path.slice(1, -1) : path
    if (mapped) {
      for (const gap of [path.slice(0, 2), path.slice(-2)])
        L.polyline(gap, {
          color: colour,
          weight: 3,
          dashArray: '2 5',
          className: 'transit-gap',
          interactive: false,
        }).addTo(layer)
    }
    L.polyline(line, { color: 'white', weight: 8, interactive: false }).addTo(layer)
    L.polyline(line, {
      color: colour,
      weight: mapped ? 4 : 5,
      footpaths: route.timetable.legs[i].footpaths,
      dashArray: mapped ? '10 4' : walk ? '4 6' : undefined,
      className: mapped ? 'transit-route transit-walk' : 'transit-route',
      interactive: false,
    }).addTo(layer)
    if (!walk) {
      for (const [point, name] of [
        [path[0], route.timetable.legs[i].from],
        [path.at(-1), route.timetable.legs[i].to],
      ]) {
        const marker = L.circleMarker(point, {
          radius: 4,
          color: colour,
          weight: 2,
          fillColor: 'white',
          fillOpacity: 1,
          interactive: !!route.timetable.regional,
        }).addTo(layer)
        if (route.timetable.regional) {
          const text = document.createElement('span')
          text.textContent = name
          marker.bindTooltip(text)
        }
      }
    }
  }
  return stages
}

/** Interpolate by time within each stage and hold position during a wait.
 * Without a continuous set of shapes use the same direct estimate as the map. */
export function transitPlayback(schedule, stages, start, end) {
  const { legs, departure, arrival } = schedule
  const mapped = stages?.every((path) => path.length)
  const sample = mapped ? stages.map((path) => prepareRoute(path)) : null
  const duration = legs.reduce((sum, leg) => sum + (leg.arrival - leg.departure), 0)
  return (minutes) => {
    const now = departure + minutes * 60000
    if (now <= departure) return sample ? sample[0](0) : start
    if (now >= arrival) return sample ? sample.at(-1)(1) : end
    let elapsed = 0
    for (const [i, leg] of legs.entries()) {
      const span = leg.arrival - leg.departure
      if (now <= leg.arrival) {
        const progress = Math.max(0, now - leg.departure)
        if (sample) return now < leg.departure && i ? sample[i - 1](1) : sample[i](span ? progress / span : 1)
        const fraction = (elapsed + progress) / duration
        return start.map((n, j) => n + (end[j] - n) * fraction)
      }
      elapsed += span
    }
    return end
  }
}
