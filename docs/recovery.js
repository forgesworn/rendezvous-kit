import { driveFetch, driveNotice } from './drive.js'
import { ValhallaEngine } from './lib/index.js'
import { distanceFromCoords } from './lib/geohash/geodesy.js'
import { home } from './places.js'
import { permission } from './maps.js'
import { journeyFor, prepareGuide } from './guidance.js'

/** Only offer supplementary routing with the planner's own service selected. */
export const routerAvailable = () => document.getElementById('valhalla').value.trim() === home + 'api'

const roadRouter = (avoid) =>
  new ValhallaEngine({
    baseUrl: home + 'api',
    timeoutMs: 12000,
    fetch(url, options) {
      if (url !== home + 'api/route') throw Error('Unknown route service')
      return driveFetch(
        url,
        {
          ...options,
          credentials: 'omit',
          cache: 'no-store',
          referrerPolicy: 'no-referrer',
          redirect: 'error',
        },
        avoid,
      )
    },
  })

/** Fixed endpoint for consented walking requests from the journey view. */
export const router = roadRouter()

// Keep the requested destination stable across detours. Only this traveller's
// two road coordinates, mode and optional filters are passed to the routing adapter.
async function newRoad(journey, sample, signal, join) {
  const [lat, lon] = journey.path.at(-1)
  const route = await roadRouter(journey.avoid).computeRoute(
    { lat: sample.lat, lon: sample.lon },
    { lat, lon },
    journey.mode,
    signal,
  )
  signal.throwIfAborted()
  if (journey.avoid) route.avoid = journey.avoid
  const next = journeyFor(route, journey.name, journey.mode)
  const guide = prepareGuide(next)
  if (
    // A detour must still join the next stage.
    (join && distanceFromCoords(...next.path.at(-1), ...join) > 15) ||
    distanceFromCoords(...next.path.at(-1), lat, lon) > 50 ||
    distanceFromCoords(...next.path[0], sample.lat, sample.lon) > 35
  )
    throw Error('Route endpoints do not match')
  return { next, guide }
}

/** Session-scoped opt-in. The caller supplies only accurate off-route samples. */
export function recoverySession(
  journey,
  { join, auto, once, current, report, serviceLabel, replace, resetCues },
) {
  let automatic = false,
    latest,
    pending,
    failed = false,
    lastRequest = -Infinity
  const usable = () =>
    current() &&
    !document.hidden &&
    routerAvailable() &&
    latest &&
    latest.accuracy <= 30 &&
    Math.abs(Date.now() - latest.timestamp) <= 12000 &&
    navigator.onLine !== false
  function update() {
    serviceLabel(automatic || Number.isFinite(lastRequest))
    auto.hidden = !routerAvailable()
    auto.setAttribute('aria-pressed', String(automatic))
    auto.textContent = automatic ? 'Auto reroute on' : 'Auto reroute'
    once.hidden = !usable() || !!pending
    if (!latest) return
    if (pending) report('Finding a new route with ForgeSworn…')
    else if (failed) report('Off route. Could not find a new route. Check your position or try again.')
    else
      report(
        'Off route · Straight-line distance.' +
          (navigator.onLine === false
            ? ' Offline.'
            : latest.accuracy > 30
              ? ' Waiting for a clearer position.'
              : ''),
      )
  }
  function cancel() {
    pending?.abort()
    pending = undefined
  }
  function clear() {
    cancel()
    latest = undefined
    failed = false
    once.hidden = true
  }
  async function request() {
    if (!usable() || pending) return
    const job = (pending = new AbortController())
    lastRequest = performance.now()
    failed = false
    update()
    try {
      const { next, guide } = await newRoad(journey, latest, job.signal, join)
      if (job !== pending || !current()) return
      if (!usable() || guide.track.locate(latest.lat, latest.lon).offsetMetres > 35)
        throw Error('Stale position')
      const sample = latest
      pending = undefined
      clear()
      replace(next, guide, sample)
    } catch {
      if (job !== pending || !current()) return
      failed = true
    } finally {
      if (job === pending && current()) {
        pending = undefined
        update()
      }
    }
  }
  const explain =
    'dl.forgesworn.dev on Hetzner will receive your current precise position, route destination, travel mode and IP. Your group will not receive these updates. The new route lasts until you stop following.' +
    driveNotice(journey.avoid)
  auto.onclick = async () => {
    if (automatic) {
      automatic = false
      cancel()
      update()
      return
    }
    if (
      !(await permission(
        'Allow automatic rerouting?',
        'After a sustained departure from the route, ' +
          explain +
          ' This can repeat at most once every 30 seconds. Turn it off here or stop location to end permission.',
      ))
    )
      return
    if (!current() || document.hidden || !routerAvailable()) return
    automatic = true
    resetCues()
    update()
  }
  once.onclick = async () => {
    if (!usable() || pending) return
    const previous = lastRequest
    if ((await permission('Find a new route once?', explain)) && previous === lastRequest) await request()
  }
  update()
  return {
    clear,
    away(sample, deviation) {
      latest = sample
      if (sample.accuracy > 30) cancel()
      update()
      if (automatic && deviation && performance.now() - lastRequest >= 30000) void request()
    },
    end() {
      clear()
      automatic = false
      auto.setAttribute('aria-pressed', 'false')
      auto.hidden = true
      auto.onclick = once.onclick = null
    },
  }
}
