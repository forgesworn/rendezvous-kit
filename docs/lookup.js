import { distanceFromCoords } from './lib/geohash/geodesy.js'
import { towns, postcode, sameTown } from './places.js'

// Pass the fixed public file into the worker. It never needs to fetch a URL.
export async function prepareDirectory(buffer, kind = 'venues') {
  if (typeof Worker !== 'function') {
    const { openDirectory } = await import('./directory.js')
    return openDirectory(buffer, kind)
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
  function close() {
    failed = true
    worker.terminate()
    for (const job of jobs.values()) job.reject(Error('Index unavailable'))
    jobs.clear()
  }
  worker.onerror = close
  const send = (options, buffer) =>
    new Promise((resolve, reject) => {
      if (failed) return reject(Error('Search unavailable'))
      const id = ++serial
      jobs.set(id, { resolve, reject })
      worker.postMessage({ id, options, buffer, kind }, buffer ? [buffer] : [])
    })
  try {
    await send(undefined, buffer)
  } catch (error) {
    worker.terminate()
    throw error
  }
  const find = (options) => send(options)
  find.close = close
  return find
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
  return towns(rows, text).find((p) => /,( GB| IE)$/.test(p.name) && sameTown(p.name.slice(0, -4), text))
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
    if (more[0]?.name.toLowerCase() === short.toLowerCase()) {
      // The same object can match both its short name and its full alias.
      const first = more[0]
      const others = hits.filter(
        (p) =>
          p.name !== first.name ||
          p.lat !== first.lat ||
          p.lon !== first.lon ||
          p.venueType !== first.venueType,
      )
      return [first, ...others].slice(0, 6)
    }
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
    if (p.alias) hint.unshift(p.alias)
    if (km != null) hint.push(km < 1 ? Math.round(km * 1000) + ' m' : km.toFixed(km < 100 ? 1 : 0) + ' km')
    return { ...p, hint: hint.join(' · ') }
  })
}

const roadWord =
  /\b(st|str|street|rd|road|avenue|ave|av|place|pl|lane|ln|way|cres|crescent|gdns|gardens|drive|dr|terrace|ter|tce|broadway|parade|square|sq|boulevard|blvd|ct|court|close|cl|quay|row|walk|hill|grove|mews|parkway|esplanade|strand|highway|bridge|green)\.?(?: (?:east|west|north|south|upper|lower))?$/i

/** Parse on the device. An unrecognised explicit town must never widen a search. */
export function streetQuery(rows, text, near) {
  if (text.length < 4 || postcode(text)) return null
  let [query, ...parts] = text
    .trim()
    .replace(/,\s*(?:UK|GB|IE|United Kingdom|Ireland)$/i, '')
    .split(/\s*,\s*/)
  const match = /^([0-9]{1,6}[a-z]?)\s+(.+)$/i.exec(query)
  const number = match?.[1].toUpperCase()
  if (match) query = match[2]
  let town
  if (parts.length) {
    town = exactTown(rows, parts.join(', '))
    if (!town) return null
  } else if (!roadWord.test(query)) {
    const words = query.split(/\s+/)
    for (let n = Math.min(3, words.length - 1); n > 0; n--) {
      const name = words.slice(0, -n).join(' ')
      if (!roadWord.test(name) && !number) continue
      town = exactTown(rows, words.slice(-n).join(' '))
      if (town) {
        query = name
        break
      }
    }
  }
  if (query.length < 3 || !/\p{L}/u.test(query)) return null
  return {
    query,
    number,
    centre: town ?? near,
    metres: town ? 25000 : undefined,
    likely: !!number || roadWord.test(query),
  }
}

/** Nearby sections of the same street count once. Never give a road point a house label. */
export function streetResults(rows, options, pins) {
  const hits = []
  for (const pin of pins) {
    if (
      hits.some(
        (other) =>
          other.street === pin.name &&
          distanceFromCoords(pin.lat, pin.lon, other.lat, other.lon) < (pin.number ? 20 : 2400),
      )
    )
      continue
    const near = nearbyTown(rows, pin)
    const town = options.metres ? options.centre.name.slice(0, -4) : null
    const km = options.centre
      ? distanceFromCoords(options.centre.lat, options.centre.lon, pin.lat, pin.lon) / 1000
      : null
    const locality =
      town && km <= 5 && !hits.some((other) => other.street === pin.name) ? town : near.replace(/^near /, '')
    const name = (pin.number ? pin.number + ' ' : '') + pin.name + ', ' + locality
    const kind = pin.number ? 'number' : 'street'
    const desc = pin.number ? 'Mapped number' : options.number ? 'Street only' : 'Street pin'
    const details = [desc]
    if (locality === town) details.push(near)
    if (km !== null)
      details.push(
        (km < 1 ? Math.round(km * 1000) + ' m' : km.toFixed(1) + ' km') + (town ? ' from ' + town : ' away'),
      )
    hits.push({
      lat: pin.lat,
      lon: pin.lon,
      kind,
      street: pin.name,
      name: name.slice(0, 100),
      hint: details.join(' · '),
    })
    if (hits.length === 4) break
  }
  return hits
}
