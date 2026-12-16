import { driveFetch } from './drive.js'
import { planTransit } from './metro.js'
import { home } from './places.js'
import { ValhallaEngine, timetableQuery } from './lib/index.js'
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
async function timetable(url, origin, destination, when, signal, geometry) {
  if (url?.regional) {
    const options = when ? { arriveBy: Date.parse(when) } : { leaveAt: url.leaveAt }
    return (
      (
        await planTransit(origin, destination, { ...options, geometry, mappedWalks: url.mappedWalks }, signal)
      )[0] ?? null
    )
  }
  const request = timetableQuery(origin, destination, {
    latestArrival: when ? Date.parse(when) : undefined,
    geometry,
  })
  const res = await read(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request.body),
    signal,
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
  })
  return request.read(await res.json())
}
/** Assemble the timed steps shared by group and personal directions. */
export function connection(plan) {
  const legs = plan.legs.map((leg) => {
    const mode = leg.mode[0] + leg.mode.slice(1).toLowerCase().replaceAll('_', ' ')
    if (leg.walk) {
      const { metres, via, steps, gaps } = leg.walk
      const line = via.length
        ? ' via ' + via.slice(0, 3).join(', ') + (via.length > 3 ? ' and other paths' : '')
        : ''
      const gap = Math.max(...gaps)
      return {
        instruction:
          'Walk ' +
          metres +
          ' m' +
          line +
          (steps ? ' · Includes steps' : '') +
          ' · ' +
          leg.from +
          ' → ' +
          leg.to +
          (gap >= 10 ? ' · Check access across a ' + gap + ' m gap' : ''),
      }
    }
    const title = [
      plan.regional && mode === 'Walk' ? 'Estimated walk' : mode,
      leg.service,
      leg.headsign && 'towards ' + leg.headsign,
    ]
      .filter(Boolean)
      .join(' ')
    return { instruction: title + ' · ' + leg.from + ' → ' + leg.to }
  })
  return { timetable: plan, durationMinutes: plan.durationMinutes, legs, geometry: { coordinates: [] } }
}
/** Keep schedules distinct from road profiles. Never substitute a car for transit. */
export function liveEngine(road, transit, when, avoid = []) {
  const makeRouter = (bypass) =>
    road
      ? new ValhallaEngine({
          baseUrl: road.href,
          timeoutMs: 15000,
          fetch: (url, options) =>
            driveFetch(
              url,
              {
                ...options,
                credentials: 'omit',
                redirect: 'error',
                cache: 'no-store',
                referrerPolicy: 'no-referrer',
              },
              avoid,
              bypass,
            ),
        })
      : null
  const valhalla = makeRouter()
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
          const trip = await timetable(transit, a, b, when, signal, false)
          entries.push({
            originIndex: i,
            destinationIndex: j,
            durationMinutes: trip?.requiredMinutes ?? -1,
            timetable: trip,
          })
        }
      return { entries }
    },
    async computeRoutes(from, to, mode, signal, detours) {
      if (detours && (mode !== 'drive' || road.href !== home + 'api'))
        throw Error('Detours require routing from your service')
      // The controlled gateway supports bounded alternatives. Preserve the
      // existing single-route contract and pacing for a custom service.
      if (road.href === home + 'api') {
        const router = detours ? makeRouter(detours) : valhalla
        const routes = await router.computeRoutes(from, to, mode, signal)
        if (detours) for (const route of routes) route.detours = detours
        if (mode === 'drive' && avoid.length) for (const route of routes) route.avoid = avoid
        return routes
      }
      return [await request(signal, () => valhalla.computeRoute(from, to, mode, signal))]
    },
    async computeRoute(from, to, mode, signal) {
      if (mode !== 'public_transit')
        return request(signal, () => valhalla.computeRoute(from, to, mode, signal))
      const plan = await timetable(transit, from, to, when, signal, true)
      if (!plan) throw Error('No itinerary')
      return connection(plan)
    },
  }
}
/** Optional operator-supplied Overpass source. Return only bounded display fields. */
export async function details(point, types, url, signal) {
  if (!types.every((t) => /^[a-z_]+$/.test(t))) throw Error('Unknown category')
  const boxes = clipBox(areaBounds([point], 2000))
  const fields = types.includes('mall')
    ? 'amenity|tourism|leisure|railway|shop'
    : 'amenity|tourism|leisure|railway'
  const filters = boxes
    .map(
      ([w, s, e, n]) =>
        'nwr[~"^(' + fields + ')$"~"^(' + types.join('|') + ')$"]["name"](' + [s, w, n, e].join(',') + ');',
    )
    .join('')
  const body = new URLSearchParams({ data: '[out:json][timeout:12];(' + filters + ');out center 100;' })
  const res = await read(url, { method: 'POST', body, signal })
  const { elements } = await res.json()
  if (!Array.isArray(elements)) throw Error('Venue source unavailable.')
  return elements.slice(0, 100).flatMap((el) => {
    const { lat, lon } = el.center ?? el,
      tags = el.tags ?? {}
    const type = [
      tags.amenity,
      tags.tourism,
      tags.leisure,
      tags.railway,
      tags.shop === 'mall' && 'mall',
    ].find((t) => types.includes(t))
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
