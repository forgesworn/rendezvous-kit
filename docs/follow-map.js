import { tilePlan, mapCoverage, downloadMap, mapLayer } from './route-map.js'
import { permission } from './maps.js'

/** Offer one fixed download for the route being followed. No GPS or viewport
 * callbacks can request tiles. A different route needs a fresh decision. */
export function followMap(journey, { current, enabled, existing, replacement, downloading, apply }) {
  const button = document.getElementById('guide-streets')
  const plan = enabled() && tilePlan(journey)
  const count = plan && plan.keys.filter((key) => !existing?.has(key)).length
  button.hidden = !count
  if (!count) return
  const label = replacement ? 'New route map' : 'Route map'
  const lifetime = new AbortController()
  const valid = () => !lifetime.signal.aborted && current() && enabled()
  let loading
  button.textContent = label
  button.onclick = async () => {
    if (loading) {
      loading.abort()
      loading = undefined
      downloading(false)
      button.textContent = label
      return
    }
    if (!valid()) return
    const granted = await permission(
      replacement ? 'Load a map of the new route?' : 'Load a map along this route?',
      mapCoverage(plan) +
        'Request ' +
        count +
        ' map ' +
        (count === 1 ? 'tile' : 'tiles') +
        ' from dl.forgesworn.dev on Hetzner. The server sees your IP and tile addresses. These can reveal ' +
        (replacement
          ? 'the replacement route, including where you rerouted. '
          : 'the planned route, including any other legs and walks. ') +
        'Up to 24 MiB. Moving, zooming and future reroutes request no more tiles. ' +
        (replacement
          ? 'This map lasts until the route changes or you stop following. Your saved trip stays unchanged.'
          : 'After stopping location you can save this map offline. Closing the journey discards unsaved maps.'),
      false,
      lifetime.signal,
    )
    if (!granted || !valid()) return
    const job = (loading = new AbortController())
    const active = () => loading === job && valid()
    const progress = (n) => {
      if (active()) button.textContent = 'Cancel · ' + n + '/' + count
    }
    downloading(true)
    progress(0)
    try {
      const fixed = await downloadMap(plan, job.signal, progress, existing)
      if (!active()) return
      const layer = await mapLayer(fixed)
      if (!active()) return
      apply(fixed, layer)
      button.hidden = true
    } catch {
      if (active()) button.textContent = 'Retry map'
    } finally {
      if (job === loading) {
        loading = undefined
        downloading(false)
      }
    }
  }
  return () => {
    lifetime.abort()
    if (loading) {
      loading.abort()
      loading = undefined
      downloading(false)
    }
    button.hidden = true
    button.onclick = null
    button.textContent = ''
  }
}
