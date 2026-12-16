// Fixtures for the service setting: a key that is not a secret, hosts under
// example.org, and the information file a service answers with. The harness
// mocks enforce the key the way the real service's front door does, so the
// apps are checked against the wire format and never against a live service.
import { createHash } from 'node:crypto'
import { mean, tilesInfo } from './tile-fixtures.mjs'

export const fixtureKey = 'fixture-key-do-not-use-00000000000000000000'
export const rotatedKey = 'fixture-key-do-not-use-11111111111111111111'
export const exampleHost = 'nav.example.org'
export const longHost = 'navigation-service.home-lab.example.org'
export const longName = 'Household routes for the Riverside flats'

/** The same answer as the real front door: an exact Bearer match, else 401 before anything else. */
export function keyed(headers, key = fixtureKey) {
  return headers.authorization === 'Bearer ' + key
}

const credits = [
  'Map data © OpenStreetMap contributors, ODbL 1.0: https://www.openstreetmap.org/copyright',
  'Postcodes from GeoNames, CC BY 4.0: https://download.geonames.org/export/zip/',
  'Contains Royal Mail data Royal Mail copyright and database right 2022.',
  'Traffic Wales reports © Crown copyright, Open Government Licence v3.0: https://traffic.wales/',
]

/**
 * info.json as the service writes it. `features` picks what is offered:
 * { postcodes, fullLists, wales, scotland, tiles } (booleans); `now` times the traffic stamps.
 */
export function info({ name = 'Home', features = {}, now = Date.now(), api = 1, wales = now - 5 * 60000, scotland = now - 3600000 } = {}) {
  const f = { routes: true }
  if (features.postcodes) f.postcodes = { date: '2026-12-16' }
  if (features.fullLists) f.fullLists = { date: '2026-12-12' }
  if (features.tiles) f.tiles = { ...tilesInfo, mean }
  if (features.wales) f.trafficWales = { updated: new Date(wales).toISOString() }
  if (features.scotland) f.trafficScotland = { updated: new Date(scotland).toISOString() }
  return { api, name, software: { name: 'Evenway own service', version: '1.0.0' }, graph: { date: '2026-12-12' }, features: f, credits }
}
export const everything = { postcodes: true, fullLists: true, wales: true, scotland: true, tiles: true }
export const partial = { wales: true }

/** A fingerprint for logs and assertions that must never carry the key itself. */
export const fingerprint = (key) => createHash('sha256').update(key).digest('hex').slice(0, 8)
