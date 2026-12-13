import { matchCities } from './map/index.js'
export const home = 'https://dl.forgesworn.dev/rendezvous/'
let british
/** Accept the country forms commonly typed after UK town names. */
export function towns(rows, query) {
  const q = query.trim()
  const name = q.replace(
    /(?:,\s*|\s+)(?:uk|gb|united kingdom|great britain|england|scotland|wales|northern ireland)$/i,
    '',
  )
  if (name === q) return matchCities(rows, q)
  if (british?.source !== rows) british = { source: rows, rows: rows.filter((row) => row[1] === 'GB') }
  return matchCities(british.rows, name)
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
