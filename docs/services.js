import { home } from './places.js'
import { ValhallaEngine } from './lib/index.js'
import { areaBounds, clipBox } from './map/index.js'
import { permission, read } from './maps.js'
const $ = (id) => document.getElementById(id)
let queue = Promise.resolve(),
  nextCall = 0
// Serialise calls and leave at least one second between starts, including
// changes of travel mode, cancellation and repeated clicks in this planner.
function paced(signal, fn) {
  const pending = queue.then(async () => {
    signal.throwIfAborted()
    if (nextCall > Date.now()) await new Promise((resolve) => setTimeout(resolve, nextCall - Date.now()))
    signal.throwIfAborted()
    nextCall = Date.now() + 1100
    return fn()
  })
  queue = pending.catch(() => {})
  return pending
}
const locationInput = ({ lat, lon }) => ({ location: { coordinate: { latitude: lat, longitude: lon } } })
async function timetable(url, origin, destination, when, signal) {
  const variables = {
    origin: locationInput(origin),
    destination: locationInput(destination),
    dateTime: when ? { latestArrival: new Date(when).toISOString() } : null,
  }
  const query =
    'query Trip($origin:PlanLabeledLocationInput!,$destination:PlanLabeledLocationInput!,$dateTime:PlanDateTimeInput){planConnection(origin:$origin,destination:$destination,dateTime:$dateTime,first:3){edges{node{duration legs{mode from{name} to{name}}}}}}'
  const res = await read(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
    signal,
  })
  const result = await res.json()
  const plan = result.data?.planConnection?.edges?.[0]?.node
  if (!Number.isFinite(plan?.duration) || plan.duration < 0) return null
  return {
    durationMinutes: plan.duration / 60,
    legs: plan.legs.map((l) => ({ instruction: l.mode + ' · ' + l.from.name + ' → ' + l.to.name })),
    geometry: { coordinates: [] },
  }
}
/** Keep schedules distinct from road profiles. Never substitute a car for transit. */
export function liveEngine(road, transit, when) {
  const valhalla = road
    ? new ValhallaEngine({
        baseUrl: road.href,
        timeoutMs: 15000,
        fetch: (url, options) =>
          fetch(url, {
            ...options,
            credentials: 'omit',
            redirect: 'error',
            cache: 'no-store',
            referrerPolicy: 'no-referrer',
          }),
      })
    : null
  const request = (signal, fn) => (road?.href === home + 'api' ? fn() : paced(signal, fn))
  return {
    maxDestinations: !transit && road?.href === home + 'api' ? 25 : 5,
    async computeIsochrone(origin, mode, minutes, signal) {
      if (mode === 'public_transit') throw Error('Transit reach requires a timetable.')
      const result = await request(signal, () => valhalla.computeIsochrone(origin, mode, minutes, signal))
      const { polygon } = result
      if (
        polygon?.type !== 'Polygon' ||
        !polygon.coordinates?.length ||
        !polygon.coordinates.every(
          (r) =>
            Array.isArray(r) &&
            r.length >= 4 &&
            r.length <= 20000 &&
            r.every(
              ([lon, lat]) =>
                Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lon) && Math.abs(lon) <= 180,
            ),
        )
      )
        throw Error('No road contour')
      return result
    },
    async computeRouteMatrix(from, to, mode, signal) {
      if (mode !== 'public_transit')
        return request(signal, () => valhalla.computeRouteMatrix(from, to, mode, signal))
      const entries = []
      for (const [i, a] of from.entries())
        for (const [j, b] of to.entries()) {
          const trip = await timetable(transit, a, b, when, signal)
          entries.push({ originIndex: i, destinationIndex: j, durationMinutes: trip?.durationMinutes ?? -1 })
        }
      return { entries }
    },
    async computeRoutes(from, to, mode, signal) {
      // The controlled gateway supports bounded alternatives. Preserve the
      // existing single-route contract and pacing for a custom service.
      if (road.href === home + 'api') return valhalla.computeRoutes(from, to, mode, signal)
      return [await request(signal, () => valhalla.computeRoute(from, to, mode, signal))]
    },
    async computeRoute(from, to, mode, signal) {
      if (mode !== 'public_transit')
        return request(signal, () => valhalla.computeRoute(from, to, mode, signal))
      const plan = await timetable(transit, from, to, when, signal)
      if (!plan) throw Error('No itinerary')
      return plan
    },
  }
}
/** Optional operator-supplied Overpass source. Return only bounded display fields. */
export async function details(point, types, url, signal) {
  if (!types.every((t) => /^[a-z_]+$/.test(t))) throw Error('Unknown category')
  const boxes = clipBox(areaBounds([point], 2000))
  const filters = boxes
    .map(
      ([w, s, e, n]) =>
        'nwr[~"^(amenity|tourism|leisure|railway)$"~"^(' +
        types.join('|') +
        ')$"]["name"](' +
        [s, w, n, e].join(',') +
        ');',
    )
    .join('')
  const body = new URLSearchParams({ data: '[out:json][timeout:12];(' + filters + ');out center 100;' })
  const res = await read(url, { method: 'POST', body, signal })
  const { elements } = await res.json()
  if (!Array.isArray(elements)) throw Error('Venue source unavailable.')
  return elements.slice(0, 100).flatMap((el) => {
    const { lat, lon } = el.center ?? el,
      tags = el.tags ?? {}
    const type = [tags.amenity, tags.tourism, tags.leisure, tags.railway].find((t) => types.includes(t))
    if (
      !type ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      Math.abs(lat) > 90 ||
      Math.abs(lon) > 180 ||
      typeof tags.name !== 'string'
    )
      return []
    return [
      {
        name: tags.name.slice(0, 100),
        venueType: type,
        lat,
        lon,
        hours: tags.opening_hours,
        wheelchair: tags.wheelchair,
        photo: tags.image,
      },
    ]
  })
}
export function showDestination(v) {
  $('picked').textContent = v.name
  const info = $('metadata')
  $('steps').replaceChildren()
  info.textContent =
    v.venueType === 'centroid' || v.venueType === 'pin'
      ? 'Suggested location. Check access before travelling.'
      : v.venueType.replaceAll('_', ' ') +
        ' · ' +
        (v.hours ? 'Hours ' + String(v.hours).slice(0, 240) : 'Hours unknown') +
        ' · Wheelchair access ' +
        String(v.wheelchair || 'unknown').slice(0, 45)
  if (typeof v.photo !== 'string') return
  let img
  try {
    const url = new URL(v.photo)
    if (url.protocol !== 'https:' || url.username || url.password) return
    img = url
  } catch {
    return
  }
  const show = document.createElement('button')
  show.textContent = 'View photo ↗'
  show.className = 'wide'
  show.onclick = async () => {
    if (!(await permission('Load venue photo?', img.host + ' will see your IP and the requested image.')))
      return
    if (!show.isConnected) return
    const photo = new Image()
    photo.alt = v.name
    photo.referrerPolicy = 'no-referrer'
    photo.src = img.href
    photo.onerror = () => photo.replaceWith('Photo unavailable.')
    show.replaceWith(photo)
  }
  info.append(show)
}
