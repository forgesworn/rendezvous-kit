import { matchCities } from './map/index.js'
export const home = 'https://dl.forgesworn.dev/rendezvous/'
const regions = new WeakMap()
const saint = /^(?:st\.?|saint)\s+/i
/** Accept abbreviated saint names while keeping the place label from the directory. */
export function sameTown(name, query) {
  return (
    name
      .replace(saint, 'Saint ')
      .localeCompare(query.replace(saint, 'Saint '), 'en', { sensitivity: 'base' }) === 0
  )
}
/** Resolve a country suffix and give same-name settlements a nearby landmark. */
export function towns(rows, query) {
  const q = query.trim()
  const uk = q.match(
    /(?:,\s*|\s+)(?:uk|gb|united kingdom|great britain|england|scotland|wales|northern ireland)$/i,
  )
  const suffix = uk || q.match(/,\s*([a-z]{2})$/i)
  const country = uk ? 'GB' : suffix?.[1].toUpperCase()
  let source = rows
  if (country) {
    if (!regions.has(rows)) {
      const codes = new Map()
      for (const row of rows) {
        if (!codes.has(row[1])) codes.set(row[1], [])
        codes.get(row[1]).push(row)
      }
      regions.set(rows, codes)
    }
    source = regions.get(rows).get(country) ?? []
  }
  const text = suffix ? q.slice(0, suffix.index) : q
  let hits = matchCities(source, text)
  // Prioritise exact local spellings and their aliases over longer prefixes.
  // Keep the country restriction on every lookup.
  if (saint.test(text)) {
    for (const prefix of ['Saint ', 'St ', 'St. ']) {
      const variant = text.replace(saint, prefix)
      if (variant.toLowerCase() !== text.toLowerCase()) hits.push(...matchCities(source, variant))
    }
  }
  const strength = (hit) => {
    if (!sameTown(hit.name.slice(0, -4), text)) return 0
    return ['GB', 'IE'].includes(hit.name.slice(-2)) ? 2 : 1
  }
  hits.sort((a, b) => strength(b) - strength(a))
  hits = hits.slice(0, 6)
  for (const hit of hits) {
    if (!hits.some((other) => other !== hit && other.name === hit.name)) continue
    let nearest = 120
    const scale = Math.cos((hit.lat * Math.PI) / 180)
    for (let i = 0; i < Math.min(rows.length, 15000); i++) {
      const [name, code, lat, lon] = rows[i]
      if (Math.abs(lat - hit.lat) > 1.1 || !hit.name.endsWith(', ' + code) || hit.name === name + ', ' + code)
        continue
      const km = Math.hypot(lat - hit.lat, (lon - hit.lon) * scale) * 111.2
      if (km < nearest) {
        nearest = km
        hit.hint = km.toFixed(1) + ' km from ' + name
      }
    }
    hit.hint ??= hit.lat.toFixed(3) + ', ' + hit.lon.toFixed(3)
  }
  return hits
}
/** Return only the broad letter area to request from the map server. */
export function postcode(query) {
  return /^([A-Z]{1,2})[0-9][0-9A-Z]?\s*[0-9][A-Z]{2}$/.exec(query.trim().toUpperCase())?.[1] || null
}
/** Match the full code on the device. */
export function fromPack(rows, query) {
  const code = query.toUpperCase().replace(/\s+/g, '')
  const row = rows.find((r) => r[0].replace(/\s+/g, '') === code)
  return row ? [{ name: row[0] + ', ' + row[1], lat: row[2], lon: row[3] }] : []
}

// Use the same population ordering and exact coordinates in the builder and browser.
const coverage = new WeakMap()
/** Radius in metres where the town-centre file contains every street pin. */
export function centreRadius(rows, point) {
  if (!coverage.has(rows)) {
    const areas = new Map()
    let rank = 0
    for (const [, code, lat, lon] of rows) {
      if (code !== 'GB' && code !== 'IE') continue
      const radius = rank < 8 ? 2500 : rank < 100 ? 1000 : rank < 700 ? 500 : rank < 2000 ? 240 : 60
      const key = lat + ',' + lon
      if (!areas.has(key)) areas.set(key, radius)
      rank++
    }
    coverage.set(rows, areas)
  }
  return coverage.get(rows).get(point.lat + ',' + point.lon) ?? 0
}
