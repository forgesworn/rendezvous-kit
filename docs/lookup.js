import { distanceFromCoords } from './lib/geohash/geodesy.js'
import { towns, postcode } from './places.js'

// Pass the fixed public file into the worker. It never needs to fetch a URL.
export async function prepareDirectory(buffer) {
  if (typeof Worker !== 'function') {
    const { openDirectory } = await import('./directory.js')
    return openDirectory(buffer)
  }
  const worker = new Worker(new URL('./directory-worker.js', import.meta.url), { type: 'module' })
  const jobs = new Map()
  let serial = 0,
    failed = false
  worker.onmessage = ({ data: { id, results, failed } }) => {
    const job = jobs.get(id)
    if (!job) return
    jobs.delete(id)
    if (failed) job.reject(Error('Search unavailable'))
    else job.resolve(results)
  }
  worker.onerror = () => {
    failed = true
    worker.terminate()
    for (const job of jobs.values()) job.reject(Error('Index unavailable'))
    jobs.clear()
  }
  const send = (options, buffer) =>
    new Promise((resolve, reject) => {
      if (failed) return reject(Error('Search unavailable'))
      const id = ++serial
      jobs.set(id, { resolve, reject })
      worker.postMessage({ id, options, buffer }, buffer ? [buffer] : [])
    })
  try {
    await send(undefined, buffer)
  } catch (error) {
    worker.terminate()
    throw error
  }
  return (options) => send(options)
}

const byLatitude = new WeakMap()
function nearbyTown(rows, point) {
  if (!byLatitude.has(rows))
    byLatitude.set(
      rows,
      [...rows].sort((a, b) => a[2] - b[2]),
    )
  const ordered = byLatitude.get(rows)
  let lo = 0,
    hi = ordered.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (ordered[mid][2] < point.lat - 0.18) lo = mid + 1
    else hi = mid
  }
  let closest = '',
    best = 20000
  for (let i = lo; i < ordered.length && ordered[i][2] <= point.lat + 0.18; i++) {
    const [name, , lat, lon] = ordered[i]
    if (name === point.name || Math.abs(lon - point.lon) > 0.4) continue
    const d = distanceFromCoords(lat, lon, point.lat, point.lon)
    if (d < best) {
      best = d
      closest = name
    }
  }
  return closest ? 'near ' + closest : point.lat.toFixed(3) + ', ' + point.lon.toFixed(3)
}

function exactTown(rows, text) {
  return towns(rows, text).find(
    (p) =>
      /,( GB| IE)$/.test(p.name) &&
      p.name.slice(0, -4).localeCompare(text, 'en', { sensitivity: 'base' }) === 0,
  )
}
/** Explicit town suffixes limit the directory to 25 km around that town.
 * Try full landmark names before interpreting trailing words as a town.
 */
export async function namedPlaces(rows, search, text, near) {
  if (text.length < 3 || postcode(text)) return []
  let query = text,
    centre = near,
    metres
  const comma = text.indexOf(',')
  if (comma >= 0) {
    query = text.slice(0, comma).trim()
    const town = text.slice(comma + 1).trim()
    if (!town || /^(uk|gb|ie)$/i.test(town)) return []
    centre = exactTown(rows, town)
    if (!centre) return []
    metres = 25000
  }
  if (query.length < 2) return []
  async function find(name) {
    const hits = await search({ query: name, centre, metres })
    if (!/^the\s+/i.test(name) || hits[0]?.name.toLowerCase() === name.toLowerCase()) return hits
    const short = name.replace(/^the\s+/i, '')
    const more = await search({ query: short, centre, metres })
    if (!hits.length) return more
    if (more[0]?.name.toLowerCase() === short.toLowerCase()) return [more[0], ...hits].slice(0, 6)
    return hits
  }
  let items = await find(query)
  if (!items.length && comma < 0) {
    const words = query.split(/\s+/)
    for (let n = Math.min(words.length - 1, 3); n > 0; n--) {
      const town = exactTown(rows, words.slice(-n).join(' '))
      if (!town) continue
      centre = town
      metres = 25000
      items = await find(words.slice(0, -n).join(' '))
      if (items.length) break
    }
  }
  return items.map((p) => {
    const km = centre ? distanceFromCoords(centre.lat, centre.lon, p.lat, p.lon) / 1000 : null
    const hint = [p.venueType.replaceAll('_', ' '), nearbyTown(rows, p)]
    if (km != null) hint.push(km < 1 ? Math.round(km * 1000) + ' m' : km.toFixed(km < 100 ? 1 : 0) + ' km')
    return { ...p, hint: hint.join(' · ') }
  })
}
