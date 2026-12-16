// The service this planner runs against. Nothing here is a default: a page has
// a service only when it was served by one (its own origin), and a request to
// that service leaves only when this browser holds the key. The key lives in
// this origin's storage under one entry and is never put in a URL, a console
// message or an error. A copy published on a static host has no service and
// sends nothing.

const entry = 'rendezvous-service-v1'
/** The setup guide, opened by link only. */
export const guide = 'https://github.com/forgesworn/rendezvous-kit/blob/main/navigation/docs/own-service.md'
const keyShape = /^[A-Za-z0-9_-]{43}$/
const none = 'https://service.invalid/rendezvous/'

/** Whether `text` is a service key: 32 random bytes as 43 base64url characters. */
export const isKey = (text) => typeof text === 'string' && keyShape.test(text)

/** Whether a page at `url` may hold a key: https, or loopback for development and checks. */
export const canPair = (url) =>
  url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))

// A pairing link opened in this page: its fragment is read and removed from the address bar and history
// before anything else runs. The text is held in memory until it is taken or dropped.
let held = null
/** Read and remove a `#pair=` fragment. */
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

/**
 * The service base, or null. Only a page served by a service has one: the
 * service puts a `rendezvous-service` meta tag on the copy it serves.
 */
export function serviceBase(doc = globalThis.document, where = globalThis.location) {
  const value = doc?.querySelector?.('meta[name="rendezvous-service"]')?.content
  if (!value || !where || !canPair(where)) return null
  try {
    const url = new URL(value, where.href)
    if (url.origin !== where.origin || url.username || url.password || url.search || url.hash || !url.pathname.endsWith('/'))
      return null
    return url
  } catch {
    return null
  }
}

const base = serviceBase()
/** The service address with a final slash. A fixed unreachable name when this page has no service. */
export const home = base ? base.href : none
/** Whether this page was served by a service. */
export const hosted = () => base !== null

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
  if (!isKey(record.key)) throw Error(failureText('keyShape'))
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
/** Whether this browser holds a key for this page's service. */
export const connected = () => base !== null && readPairing() !== null

/** The service host, or "your service" with no service. */
export const hostName = () => (base ? base.host : 'your service')

/** Whether the service answered 401 or 403 to the key this browser holds, until its next good answer. */
export const refusal = { on: false }
function setRefusal(on) {
  if (refusal.on === on) return
  refusal.on = on
  globalThis.document?.dispatchEvent(new Event('service-refusal'))
}

/** The words for what can go wrong, by class. The same words as the Evenway app. */
export function failureText(kind, { host, status, address } = {}) {
  switch (kind) {
    case 'unreachable':
      return host + ' cannot be reached. Check your connection, and that the service is running.'
    case 'timeout':
      return host + ' did not answer in time. Try again in a minute.'
    case 'key':
      return host + ' did not accept this key. If the key was changed, open the new pairing link.'
    case 'redirect':
      return host + ' answered with a redirect. This planner does not follow redirects, so nothing was sent on.'
    case 'notFound':
      return 'No service answers at ' + address + '. Check the address, including the part after the name, such as /rendezvous/.'
    case 'notService':
      return host + ' answered, but not as a service does. Check the address.'
    case 'incompatible':
      return host + ' runs a version of the service this planner cannot use. Whoever runs it can update it.'
    case 'busy':
      return host + ' is busy. Try again in a minute.'
    case 'refused':
      return host + ' refused this request (' + status + ').'
    case 'server':
      return host + ' had a problem (' + status + '). Try again later.'
    case 'unpaired':
      return 'This browser is not connected to a service yet. Choose Your service to connect one.'
    case 'notOffered':
      return host + ' does not offer this.'
    case 'keyShape':
      return 'This key is not complete. Paste it again, or open the pairing link.'
    case 'link':
      return 'This pairing link is not complete. Ask whoever runs the service for a new one.'
    case 'other':
      return 'This planner runs on one service, the one that served this page. Open the planner at the address of the service you want to use.'
    case 'https':
      return 'This planner connects only over HTTPS. Use an address that starts with https://.'
    case 'noService':
      return 'This copy of the planner is published software and runs on no service. To use roads, postcodes, tiles and timetables, run the planner on your own service.'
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

/** An error carrying its class. */
export function failure(kind, context) {
  return Object.assign(Error(failureText(kind, { host: hostName(), ...context })), {
    kind,
    service: kind !== 'refused',
    status: context?.status,
  })
}

const control = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069<>]/g
const plain = (text, max) => String(text ?? '').replace(control, ' ').replace(/\s+/g, ' ').trim().slice(0, max)

/**
 * The service's information file, kept to what the planner reads and as plain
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
  for (const [name, field] of [
    ['postcodes', 'date'],
    ['fullLists', 'date'],
    ['trafficWales', 'updated'],
    ['trafficScotland', 'updated'],
    ['tiles', 'date'],
    ['timetable', 'updated'],
    ['walks', 'date'],
    ['searchPacks', 'date'],
  ]) {
    const value = stamp(offered[name], field)
    if (value) features[name] = value
  }
  if (offered.planner === true) features.planner = true
  if (offered.extract === true) features.extract = true
  return {
    name: plain(raw.name, 40),
    version: plain(raw.software?.version, 40),
    graph: stamp(raw.graph, 'date'),
    features,
    credits: Array.isArray(raw.credits) ? raw.credits.slice(0, 12).map((line) => plain(line, 200)) : [],
  }
}

/** Which service feature a path under the service base needs. */
export function featureFor(path) {
  if (path.startsWith('postal/')) return 'postcodes'
  if (path.startsWith('search/')) return 'searchPacks'
  if (path.startsWith('timetable/') && path.includes('walks')) return 'walks'
  if (path.startsWith('timetable/')) return 'timetable'
  if (path === 'traffic/wales-v1.json') return 'trafficWales'
  if (path === 'traffic/scotland-v1.json') return 'trafficScotland'
  if (path === 'map.json' || path.startsWith('tiles/') || path === 'api/tiles') return 'tiles'
  if (path === 'api/extract') return 'extract'
  if (path.startsWith('api/')) return 'routes'
  return undefined
}

/** Whether the service offers a feature, as of its last check. One never checked is taken to offer it. */
export function offers(feature, pairing = readPairing()) {
  return !!pairing && (!pairing.info || feature in pairing.info.features)
}

/** The key as the last four characters only. */
export const lastFour = (key) => key.slice(-4)

const nativeFetch = globalThis.fetch?.bind(globalThis)
/**
 * Every request to the service goes through here: it needs the key, carries
 * it in the Authorization header only, and is refused before it leaves when
 * there is no key or the service does not offer what the path needs. Other
 * addresses (a service of your own choosing under Maps & offline) pass
 * through unchanged and never receive the key.
 */
export function keyed(input, init) {
  let url
  try {
    url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, globalThis.location?.href)
  } catch {
    return nativeFetch(input, init)
  }
  if (!url.href.startsWith(home)) return nativeFetch(input, init)
  const paired = base && readPairing()
  if (!paired) return Promise.reject(failure('unpaired'))
  const path = url.href.slice(home.length)
  if (url.search || url.hash) return Promise.reject(failure('refused', { status: 400 }))
  const feature = featureFor(path)
  if (feature && !offers(feature, paired)) return Promise.reject(failure('notOffered'))
  const headers = new Headers(init?.headers ?? (typeof input === 'object' && 'headers' in input ? input.headers : undefined))
  headers.set('Authorization', 'Bearer ' + paired.key)
  return nativeFetch(input, {
    ...init,
    headers,
    credentials: 'omit',
    redirect: init?.redirect ?? 'manual',
    referrerPolicy: 'no-referrer',
  }).then(
    (res) => {
      if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) throw failure('redirect')
      setRefusal(res.status === 401 || res.status === 403)
      return res
    },
    (e) => {
      if (e?.name === 'AbortError') throw e
      throw failure(e?.name === 'TimeoutError' ? 'timeout' : 'unreachable')
    },
  )
}
if (nativeFetch) globalThis.fetch = keyed

/** Headers for a request made by something that cannot use `fetch` here (a map worker or a web worker). */
export function authHeaders(url) {
  const href = new URL(url, globalThis.location?.href).href
  const paired = base && href.startsWith(home) ? readPairing() : null
  return paired ? { Authorization: 'Bearer ' + paired.key } : undefined
}
/** What a web worker needs to fetch a fixed file of the service. Null when there is none. */
export const workerAccess = () => {
  const paired = base && readPairing()
  return paired ? { home, key: paired.key } : null
}

/**
 * Connect: read info.json once with a key that is not stored yet, and keep the
 * pairing only when the answer is a service of the right version. Throws a
 * classed failure and stores nothing otherwise.
 */
export async function connect(key, timeout = 15000) {
  if (!base) throw failure('noService')
  if (!isKey(key)) throw failure('keyShape')
  const url = new URL('info.json', home)
  let res
  try {
    res = await nativeFetch(url, {
      headers: { Authorization: 'Bearer ' + key },
      credentials: 'omit',
      redirect: 'manual',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(timeout),
    })
  } catch (e) {
    throw failure(e?.name === 'TimeoutError' ? 'timeout' : 'unreachable')
  }
  if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) throw failure('redirect')
  if (!res.ok) throw failure(statusKind(res.status, true), { status: res.status, address: home })
  const bytes = new Uint8Array(await res.arrayBuffer())
  if (bytes.length > 16 * 1024) throw failure('notService')
  const info = readInfo(bytes, base.host)
  writePairing({ key, info, checked: Date.now() })
  setRefusal(false)
  return info
}

/**
 * What a pasted pairing link or typed address and key says. A link names a
 * service by its host, so a link for another host is refused: this planner
 * only ever talks to the service that served it.
 */
export function readLink(text, where = globalThis.location) {
  const value = String(text ?? '').trim()
  if (isKey(value)) return { key: value }
  const hash = value.startsWith('pair=') ? '#' + value : null
  let url
  try {
    url = hash ? new URL(where.href) : new URL(value)
  } catch {
    throw failure('link')
  }
  if (!hash && url.protocol === 'http:' && !canPair(url)) throw failure('https')
  if (!hash && url.protocol !== 'https:' && !canPair(url)) throw failure('link')
  if (url.username || url.password) throw failure('link')
  const params = new URLSearchParams((hash ?? url.hash).slice(1))
  const key = params.get('pair') ?? params.get('key')
  if (!isKey(key)) throw failure(key ? 'keyShape' : 'link')
  const service = params.get('service')
  if (service !== null && !/^\/([A-Za-z0-9._~-]+\/)*$/.test(service)) throw failure('link')
  if (!hash && url.origin !== where.origin) throw failure('other')
  if (service !== null && new URL(service, where.href).href !== home) throw failure('link')
  return { key }
}

/** A typed address and key, for the same service as this page. */
export function readTyped(address, key, where = globalThis.location) {
  const text = String(address ?? '').trim()
  const secret = String(key ?? '').trim()
  if (!isKey(secret)) throw failure('keyShape')
  if (!text) return { key: secret }
  let url
  try {
    url = new URL(text)
  } catch {
    throw failure('link')
  }
  if (url.protocol === 'http:' && !canPair(url)) throw failure('https')
  if (url.username || url.password || url.search || url.hash) throw failure('link')
  if (url.origin !== where.origin) throw failure('other')
  return { key: secret }
}

/**
 * Fill the placeholders in a consent text. `{service}` and `{Service}` stand
 * for the service; the text then also says who sees what. Returns `needs`
 * when the text discloses to the service but there is none to ask.
 */
export function fillService(detail) {
  if (!/\{[Ss]ervice\}/.test(detail)) return { text: detail, uses: false }
  const label = connected() ? base.host + ' (your service)' : 'your service'
  const text = detail.replaceAll('{service}', label).replaceAll('{Service}', label[0].toUpperCase() + label.slice(1))
  return {
    text: text + '\nWhoever runs this service sees each request and may keep it.',
    uses: true,
  }
}
