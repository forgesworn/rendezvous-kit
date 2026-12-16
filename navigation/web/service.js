// The service this browser is paired with: its key, what it last said about
// itself, and the words for what can go wrong. No DOM at load, so tests can
// import it. The key lives in this origin's storage under one entry and is
// never put in a URL, a cache, the console or an error message.

const entry = 'navigation-service-v1'

// A pairing link opened in this page: its fragment is read and removed from the address bar and the history
// entry before anything else runs, so no request, script or screenshot can see the key there. The text is
// held in memory until it is taken or dropped.
let held = null
/** Read and remove a `#pair=` fragment. Called at load, before any other module's code, and on a later hash change. */
export function takeFragment(where = globalThis.location, history = globalThis.history) {
  if (!where || !/^#pair=/.test(where.hash)) return
  held = where.hash.slice(1)
  history.replaceState(null, '', where.pathname + where.search)
}
/** The held fragment text (without the #), or null. */
export const incoming = () => held
/** Forget the held fragment. */
export const dropIncoming = () => {
  held = null
}
takeFragment()

/** Whether the service answered 401 or 403 to the key this browser holds, until its next good answer. */
export const refusal = { on: false }
const keyShape = /^[A-Za-z0-9_-]{43}$/

/** Whether `text` is a service key: 32 random bytes as 43 base64url characters. */
export const isKey = (text) => typeof text === 'string' && keyShape.test(text)

/** The stored pairing, or null: `{ key, info?, checked? }`. */
export function readPairing(storage = globalThis.localStorage) {
  try {
    const value = JSON.parse(storage.getItem(entry))
    return value && isKey(value.key) ? value : null
  } catch {
    return null
  }
}

/** Keep a pairing. Throws when the browser will not store it, so nothing is half-paired. */
export function writePairing(record, storage = globalThis.localStorage) {
  if (!isKey(record.key)) throw Error('This key is not complete. Paste it again, or open the pairing link.')
  storage.setItem(entry, JSON.stringify(record))
}

/** Remove the key and everything cached from the service. */
export function clearPairing(storage = globalThis.localStorage) {
  try {
    storage.removeItem(entry)
  } catch {
    // Storage is unavailable, so nothing is kept.
  }
}

/**
 * Whether a page at `url` may hold a key. HTTPS only, except loopback, which
 * the browser itself treats as secure and is how this app is developed.
 */
export const canPair = (url) => url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))

/** A remembered answer is for one service and one kind of disclosure. */
export const consentKey = (host, kind, arg) => host + '|' + kind + (arg === undefined ? '' : ':' + arg)

const dateAt = (ms) => new Date(ms).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
/** "d MMM yyyy, HH:mm" for the Checked fact. */
export const checkedAt = dateAt

/**
 * What to tell a person when a request to the service fails, by class. The
 * words follow the app's own copy, so every screen says the same thing.
 */
export function failureText(kind, { host, status, address } = {}) {
  switch (kind) {
    case 'unreachable':
      return host + ' cannot be reached. Check your connection, and that the service is running.'
    case 'timeout':
      return host + ' did not answer in time. Try again in a minute.'
    case 'key':
      return host + ' did not accept this key. If the key was changed, open the new pairing link.'
    case 'redirect':
      return host + ' answered with a redirect. This app does not follow redirects, so nothing was sent on.'
    case 'notFound':
      return 'No service answers at ' + address + '. Check the address, including the part after the name, such as /rendezvous/.'
    case 'notService':
      return host + ' answered, but not as a navigation service does. Check the address.'
    case 'incompatible':
      return host + ' runs a version of the service this app cannot use. Whoever runs it can update it.'
    case 'busy':
      return host + ' is busy. Try again in a minute.'
    case 'refused':
      return host + ' refused this request (' + status + ').'
    case 'server':
      return host + ' had a problem (' + status + '). Try again later.'
    case 'unpaired':
      return 'This browser is not paired with ' + host + ' yet.'
    case 'keyShape':
      return 'This key is not complete. Paste it again, or open the pairing link.'
    case 'link':
      return 'This pairing link is not complete. Ask whoever runs the service for a new one.'
    case 'https':
      return 'This app connects only over HTTPS. Use an address that starts with https://.'
    default:
      throw Error('No such failure')
  }
}

/** The class a response status belongs to. `info` marks the service's own information file. */
export function statusKind(status, info = false) {
  if (status === 401 || status === 403) return 'key'
  if (status === 404 && info) return 'notFound'
  if (status === 429) return 'busy'
  return status >= 500 ? 'server' : 'refused'
}

/** An error carrying its class. `offline` keeps the existing "no connection" handling; a refusal by the router itself is not a service fault, so it keeps its "No route" wording. */
export function failure(kind, context) {
  return Object.assign(Error(failureText(kind, context)), { kind, service: kind !== 'refused', offline: kind === 'unreachable' || kind === 'timeout', status: context?.status })
}

const control = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069<>]/g
const plain = (text, max) => String(text ?? '').replace(control, ' ').replace(/\s+/g, ' ').trim().slice(0, max)

/**
 * The service's information file, kept to what the app reads and as plain
 * text only: the name (40), the software version, the dates, the features
 * offered and up to 12 credit lines of 200. Anything else is dropped.
 */
export function readInfo(bytes, host) {
  let raw
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw failure('notService', { host })
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !('api' in raw)) throw failure('notService', { host })
  if (raw.api !== 1) throw failure('incompatible', { host })
  const offered = raw.features
  if (!offered || typeof offered !== 'object' || offered.routes !== true) throw failure('notService', { host })
  const stamp = (value, field) => (typeof value?.[field] === 'string' && value[field] ? plain(value[field], 40) : undefined)
  const features = { routes: true }
  const postcodes = stamp(offered.postcodes, 'date')
  const fullLists = stamp(offered.fullLists, 'date')
  const wales = stamp(offered.trafficWales, 'updated')
  const scotland = stamp(offered.trafficScotland, 'updated')
  if (postcodes) features.postcodes = postcodes
  if (fullLists) features.fullLists = fullLists
  if (wales) features.trafficWales = wales
  if (scotland) features.trafficScotland = scotland
  // The street map is offered only in the schema the style is made for, with bounds to keep requests inside.
  const t = offered.tiles
  if (t && typeof t === 'object' && t.schema === 'protomaps-v4' && t.maxzoom === 15 && Array.isArray(t.bounds) && t.bounds.length === 4 && t.bounds.every(Number.isFinite)) {
    const batch = Number.isInteger(t.batch) ? Math.min(128, Math.max(1, t.batch)) : 128
    const mean = Object.fromEntries([10, 12, 14, 15].filter((z) => Number.isFinite(t.mean?.[z])).map((z) => [z, t.mean[z]]))
    features.tiles = { schema: 'protomaps-v4', maxzoom: 15, bounds: t.bounds.slice(), batch, mean, ...(stamp(t, 'date') && { date: stamp(t, 'date') }) }
  }
  return {
    name: plain(raw.name, 40),
    version: plain(raw.software?.version, 40),
    graph: stamp(raw.graph, 'date'),
    features,
    credits: Array.isArray(raw.credits) ? raw.credits.slice(0, 12).map((line) => plain(line, 200)) : [],
  }
}

/**
 * Whether the service offers a feature, as of its last check. Nothing is
 * offered without a service; one never checked is taken to offer everything
 * (a pairing made without a check, as the tests make).
 */
export const offers = (paired, info, feature) => paired && (!info || feature in info.features)

const day = (text) => new Date(text).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const stampText = (text) => new Date(text).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const hour = 3600_000

/**
 * The rows under "What it offers": a name, whether it is offered, and a line
 * of detail. Text carries every state, so no row depends on colour.
 */
export function featureRows(info, now = Date.now()) {
  const f = info.features
  const traffic = (name, updated, longest) => {
    if (!updated) return { name, offered: false, detail: 'Not offered by this service' }
    const old = now - new Date(updated).getTime() > longest
    return { name, offered: true, detail: old ? 'Not updated since ' + stampText(updated) : 'Last updated ' + stampText(updated) }
  }
  return [
    { name: 'Routes, with lanes and walks', offered: true, detail: info.graph ? 'Map data from ' + day(info.graph) : '' },
    f.postcodes ? { name: 'Postcodes', offered: true, detail: 'GeoNames, ' + day(f.postcodes) } : { name: 'Postcodes', offered: false, detail: 'Not offered by this service' },
    f.fullLists ? { name: 'Full place lists', offered: true, detail: day(f.fullLists) } : { name: 'Full place lists', offered: false, detail: 'Not offered by this service' },
    traffic('Welsh traffic reports', f.trafficWales, hour),
    traffic('Scottish road works', f.trafficScotland, 48 * hour),
  ]
}
