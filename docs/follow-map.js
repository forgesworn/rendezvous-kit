import { mapChoices, mapCoverage, downloadMap, mapLayer } from './route-map.js'
import { permission } from './maps.js'

/** Ask about a fixed set of addresses. Show only the count actually being
 * requested. Never retain a full-route choice for another download. */
export async function chooseMap(choices, { replacement, following, legs, signal } = {}) {
  const options = document.getElementById('map-options')
  const dialog = document.getElementById('consent')
  dialog.classList.add('route-consent')
  const compact = document.getElementById('map-compact')
  const full = document.getElementById('map-full')
  const note = document.getElementById('disclosure')
  const amount = ({ count }) => count + (count === 1 ? ' map tile' : ' map tiles')
  let selected = choices[0]
  const disclosure = () => {
    const { plan } = selected
    const stages = legs ? 'all ' + legs + ' legs and checked walks' : 'the route and checked walks'
    return (
      (options.hidden ? mapCoverage(plan) : '') +
      'Request ' +
      amount(selected) +
      (plan.full ? ' in batches' : '') +
      ' from dl.forgesworn.dev on Hetzner. Your IP and tile addresses can reveal ' +
      (replacement ? 'the replacement route and where you rerouted. ' : stages + '. ') +
      'Up to 24 MiB unpacked. No tile requests as you move. ' +
      (replacement
        ? 'Stays until you reroute or stop. Saved trips stay unchanged.'
        : (following ? 'Stop location before saving. ' : '') + 'Choose Save offline to keep this map.')
    )
  }
  options.hidden = choices.length < 2
  if (!options.hidden) {
    compact.checked = true
    document.getElementById('compact-size').textContent = amount(selected)
    document.getElementById('full-size').textContent = amount(choices[1])
    document.getElementById('compact-coverage').textContent = mapCoverage(selected.plan)
    options.onchange = () => {
      selected = choices[Number(full.checked)]
      note.textContent = disclosure()
    }
  }
  try {
    const granted = await permission(replacement ? 'New route map' : 'Route map', disclosure(), false, signal)
    if (granted) return selected
  } finally {
    dialog.classList.remove('route-consent')
    options.hidden = true
    options.onchange = null
    compact.checked = true
  }
}

/** Offer one fixed download for the route being followed. No GPS or viewport
 * callbacks can request tiles. A different route needs a fresh decision. */
export function followMap(journey, { current, enabled, existing, replacement, downloading, apply }) {
  const button = document.getElementById('guide-streets')
  const choices = enabled() ? mapChoices(journey, existing) : []
  button.hidden = !choices.length
  if (!choices.length) return
  const label = replacement ? 'New route map' : existing ? 'More detail' : 'Route map'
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
    const choice = await chooseMap(choices, {
      replacement,
      following: true,
      legs: journey.parts?.length,
      signal: lifetime.signal,
    })
    if (!choice || !valid()) return
    const { plan, count } = choice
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
