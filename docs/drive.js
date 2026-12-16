import { validAreas } from './detours.js'
import { home } from './places.js'

const flags = { tolls: 'toll', motorways: 'highway', ferries: 'ferry' }

/** Accept only the compact list of filters used by Directions and saved journeys. */
export function validAvoid(avoid) {
  return (
    Array.isArray(avoid) &&
    avoid.length > 0 &&
    avoid.length <= 3 &&
    new Set(avoid).size === avoid.length &&
    avoid.every((key) => typeof key === 'string' && Object.hasOwn(flags, key))
  )
}

/** Valhalla's cost weights are preferences. Require explicit clear flags for
 * every requested filter and check the directions before promoting an alternate. */
export function matchingDrives({ trip, alternates }, avoid) {
  if (!validAvoid(avoid)) throw Error('Unknown driving option')
  const paths = [trip, ...(Array.isArray(alternates) ? alternates.slice(0, 2).map((item) => item?.trip) : [])]
  const keep = paths.filter(
    (path) =>
      Array.isArray(path?.legs) &&
      path.legs.length === 1 &&
      avoid.every((key) => {
        const flag = flags[key]
        const leg = path.legs[0]
        return (
          path.summary?.['has_' + flag] === false &&
          !leg?.summary?.['has_' + flag] &&
          Array.isArray(leg?.maneuvers) &&
          leg.maneuvers.length &&
          leg.maneuvers.every((turn) => turn && !turn[flag])
        )
      }),
  )
  if (!keep.length) throw Error('No matching drive found')
  return { trip: keep[0], alternates: keep.slice(1).map((trip) => ({ trip })) }
}

/** Add preferences only to driving requests to the service's gateway.
 * A time matrix has no path flags and can only suggest an order or detour. */
export async function driveFetch(url, options, avoid = [], bypass) {
  const filtering = !Array.isArray(avoid) || avoid.length > 0
  if (filtering && !validAvoid(avoid)) throw Error('Unknown driving option')
  const route = url === home + 'api/route'
  if (bypass && !route) throw Error('Detours require routing from your service')
  if (!filtering && !route) return fetch(url, options)
  const body = JSON.parse(options.body)
  if (body.costing !== 'auto') return fetch(url, options)
  if (!route && url !== home + 'api/sources_to_targets')
    throw Error('Driving options require routing from your service')
  if (route) body.lanes = true
  if (bypass) {
    const areas = (Array.isArray(bypass) ? bypass : [bypass]).map(({ lat, lon }) => ({ lat, lon }))
    if (!validAreas(areas)) throw Error('Invalid marked areas')
    body.bypass = areas.length === 1 ? areas[0] : areas
  }
  if (filtering) body.avoid = avoid
  const response = await fetch(url, { ...options, body: JSON.stringify(body) })
  if (!filtering || !route || !response.ok) return response
  return Response.json(matchingDrives(await response.json(), avoid))
}

/** Include the active preferences in the disclosure for each new road check. */
export function driveNotice(avoid, estimate = false) {
  if (!avoid?.length) return ''
  return (
    ' Driving requests include your choice to avoid ' +
    avoid.join(', ') +
    '.' +
    (estimate ? ' Estimates can still include them. Check the route.' : '')
  )
}
