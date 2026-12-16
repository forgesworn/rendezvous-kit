// Fixture data for the native state galleries: real router responses and the
// positions to feed the core for each guidance state. The gallery builds
// every state by giving these to the core, never by setting text on a view.
import { bayDrives, bayLanes, bayStops, bayStopsBulletin, bayWalks, bulletin, castle, scottishWorks, senedd, trip, metres } from './fixtures.mjs'
import { prepareTrack } from '../../map-kit/index.js'
import { everything, info as serviceInfo, longName, partial } from './service-fixtures.mjs'

const along = (path, from, to, step = 30) => {
  const track = prepareTrack(path)
  const out = []
  for (let m = from; m <= Math.min(to, track.lengthMetres); m += step) out.push(track.pointAt(m))
  return out
}

/**
 * The two answers a router gives when a leg cannot be planned, as the status
 * and JSON body the service passes on: no path between the points, and a
 * point with no road near it.
 */
export const routerErrors = {
  noPath: { status: 400, body: { error_code: 442, error: 'No path could be found for input', status_code: 400, status: 'Bad Request' } },
  farFromRoad: { status: 400, body: { error_code: 171, error: 'No suitable edges near location', status_code: 400, status: 'Bad Request' } },
}

export function galleryFixtures() {
  const { paths, response } = bayDrives()
  const request = (to = senedd) => ({ from: { lat: castle.lat, lon: castle.lon }, to: { lat: to.lat, lon: to.lon }, mode: 'drive', alternates: true })
  // A third option, with long street names, for the pinned bar.
  const third = trip(
    [[51.4821, -3.1811], [51.4801, -3.1789], [51.4835, -3.176], [51.478, -3.169], [51.4651, -3.1641], [51.4643, -3.1632]],
    [
      { type: 2, text: 'Drive south-east on Castle Street.', street: 'Castle Street' },
      { type: 10, text: 'Turn right onto Charles Street.', street: 'Charles Street' },
      { type: 15, text: 'Turn left onto Llantrisant Road Dual Carriageway Link.', street: 'Llantrisant Road Dual Carriageway Link' },
      { type: 8, text: 'Continue onto Pierhead Street.', street: 'Pierhead Street' },
      { type: 10, text: 'Turn right onto Bute Place.', street: 'Bute Place' },
      { type: 4, text: 'You have arrived at your destination.' },
    ],
    { speed: 6.5 },
  )
  const end = paths[0].at(-1)
  // About 120 m beyond where the road ends.
  const beyond = { lat: end[0] - 120 / 111_000, lon: end[1] }
  const one = { trip: response.trip }
  const slide = (n) => along(paths[0], 0, n)
  const stray = Array.from({ length: 6 }, (_, k) => ({ lat: slide(300).at(-1)[0], lon: slide(300).at(-1)[1] + (250 + k * 10) / 69000, accuracy: 8 }))
  const now = Date.now()
  const track = (points, accuracy = 5) => points.map(([lat, lon]) => ({ lat, lon, accuracy }))
  // Off route, a new route from the last stray position back to the road's end.
  const back = stray.at(-1)
  const rerouted = trip(
    [[back.lat, back.lon], [51.476, -3.17], [51.47, -3.168], [51.4651, -3.1641], end],
    [
      { type: 2, text: 'Head west to rejoin Bute Street.', street: 'Bute Street' },
      { type: 15, text: 'Turn left onto Bute Place.', street: 'Bute Place' },
      { type: 8, text: 'Continue onto Pierhead Street.', street: 'Pierhead Street' },
      { type: 8, text: 'Continue.', street: 'Pierhead Street' },
      { type: 4, text: 'You have arrived at your destination.' },
    ],
  )
  // A road route that starts and ends a short walk from its pins, and the two walks that close the gaps.
  const walks = bayWalks()
  return {
    names: { to: 'Senedd, Cardiff Bay', toLong: 'Senedd, Pierhead Street, Cardiff Bay, Cardiff, Wales', from: 'Cardiff Castle' },
    places: { castle, senedd },
    routes: {
      'routes-1': { request: { ...request(), alternates: false }, response: one },
      'routes-2': { request: request(), response },
      'routes-3': { request: request(), response: { ...response, alternates: [...response.alternates, { trip: third.trip }] } },
      gap: { request: request(beyond), response: one },
      // The same drives with lane diagrams; the gallery shows the widest, seven lanes.
      lanes: { request: request(), response: bayLanes().response },
      walks: { request: walks.request, response: walks.response },
    },
    // The router's answers to the walk checks, and to a new route asked for off route.
    answers: {
      firstWalk: walks.firstWalk.response,
      walk: walks.walk.response,
      rerouted: { trip: rerouted.trip },
    },
    fixes: {
      waiting: [],
      following: track(slide(150)),
      then: track(slide(250)),
      roundabout: track(slide(330)),
      lanes: track(along(paths[0], 1800, 2000)),
      uncertain: [...track(slide(150)), { lat: slide(150).at(-1)[0], lon: slide(150).at(-1)[1], accuracy: 400 }],
      away: [...track(slide(300)), ...stray],
      arrived: [...track(along(paths[0], 0, Infinity, 60)), ...track([end, end, end], 4)],
      firstWalkEnd: [...track(along(walks.firstWalk.path, 0, Infinity, 15)), ...track(Array(3).fill(walks.firstWalk.path.at(-1)), 4)],
    },
    // The two shared traffic files, as they stood at `now`: Welsh reports a minute old and Scottish works four hours old.
    traffic: { now, wales: bulletin(now - 60_000), scotland: scottishWorks(now - 4 * 3_600_000) },
    // A trip with two stops (Senedd, Harbour Road) back to the castle: each leg's request and the router's
    // answers, with the walks checked on leg 1; stays are [20, 0]; `errors` answer a leg that cannot be planned.
    // `traffic` is the two shared files for that trip: works on leg 1's first option only and an incident on leg 3.
    stops: { ...bayStops(), stays: [20, 0], errors: routerErrors, traffic: { now, wales: bayStopsBulletin(now - 60_000), scotland: scottishWorks(now - 4 * 3_600_000) } },
    // What a service says about itself, for the Your service states: every feature, Wales only, a stale Welsh file and a long name.
    // The gallery holds the service at nav.example.org in memory; nothing is requested.
    service: {
      now,
      full: serviceInfo({ features: everything, now }),
      partial: serviceInfo({ features: partial, now }),
      none: serviceInfo({ features: {}, now }),
      stale: serviceInfo({ features: partial, now, wales: now - 3 * 3_600_000 }),
      long: serviceInfo({ name: longName, features: everything, now }),
    },
    metres,
  }
}
