// The invitation secret is held in memory and the URL fragment only.
// Authenticated encryption separates invitations from individual reply codes.
const utf8 = new TextEncoder()
const encode = (bytes) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('/', '_')
    .replaceAll('+', '-')
    .replace(/=+$/, '')
function decode(value) {
  if (typeof value !== 'string' || !value.length || value.length > 12000 || !/^[A-Za-z0-9_-]+$/.test(value))
    throw Error('Invalid code')
  const bytes = Uint8Array.from(atob(value.replaceAll('_', '/').replaceAll('-', '+')), (c) => c.charCodeAt(0))
  if (encode(bytes) !== value) throw Error('Invalid encoding')
  return bytes
}
/** Fresh 256-bit capability. */
export function newKey() {
  return encode(crypto.getRandomValues(new Uint8Array(32)))
}
const validKey = (value) => decode(value).length === 32
function key(secret, usage) {
  if (!validKey(secret)) throw Error('Invalid key')
  return crypto.subtle.importKey('raw', decode(secret), 'AES-GCM', false, [usage])
}
const params = (iv, kind) => ({ name: 'AES-GCM', iv, additionalData: utf8.encode('rendezvous/v1/' + kind) })
/** Encrypt a bounded snapshot or response with a random 96-bit nonce. */
export async function seal(body, secret, kind) {
  const plain = utf8.encode(JSON.stringify(body))
  if (plain.length > 8000) throw Error('Plan too large')
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const bytes = await crypto.subtle.encrypt(params(iv, kind), await key(secret, 'encrypt'), plain)
  return encode(new Uint8Array([...iv, ...new Uint8Array(bytes)]))
}
/** Decrypt only for the requested purpose. Validate before applying. */
export async function open(text, secret, kind) {
  const bytes = decode(text)
  const buf = await crypto.subtle.decrypt(
    params(bytes.slice(0, 12), kind),
    await key(secret, 'decrypt'),
    bytes.slice(12),
  )
  return JSON.parse(new TextDecoder().decode(buf))
}
const check = (ok) => {
  if (!ok) throw Error('Invalid plan or out-of-date reply')
}
const isIndex = (n, list) => Number.isInteger(n) && n >= -1 && n < list.length
function checkPerson(row) {
  check(Array.isArray(row) && row.length === 4)
  const [hash, mode, mins, w] = row
  check(
    typeof hash === 'string' &&
      /^[0-9bcdefghjkmnpqrstuvwxyz]{1,6}$/.test(hash) &&
      ['walk', 'cycle', 'drive', 'public_transit'].includes(mode) &&
      Number.isInteger(mins) &&
      mins >= 1 &&
      mins <= 1440 &&
      [1, 2, 3].includes(w),
  )
}
function checkVenue(p) {
  check(Array.isArray(p) && p.length === 4)
  const [name, lat, lon, type] = p
  check(
    typeof name === 'string' &&
      name.length > 0 &&
      name.length <= 100 &&
      !/[\u0000-\u001f]/.test(name) &&
      Number.isFinite(lat) &&
      Math.abs(lat) <= 90 &&
      Number.isFinite(lon) &&
      Math.abs(lon) <= 180 &&
      typeof type === 'string' &&
      /^[a-z_]{1,40}$/.test(type),
  )
}
/** Validate exact wire shape, bounds and cross-references before rendering. */
export function validatePlan(plan) {
  const { people, places, when, votes, choice, fairness, id, rev } = plan
  check(
    Array.isArray(people) &&
      people.length >= 1 &&
      people.length <= 5 &&
      Array.isArray(places) &&
      places.length <= 5 &&
      validKey(id) &&
      Number.isSafeInteger(rev) &&
      rev > 0,
  )
  people.forEach(checkPerson)
  places.forEach(checkVenue)
  check(
    Number.isSafeInteger(when) &&
      when >= 0 &&
      when < 253402300800000 &&
      isIndex(choice, places) &&
      ['min_total', 'min_max', 'min_variance'].includes(fairness),
  )
  check(Array.isArray(votes) && votes.length === people.length && votes.every((n) => isIndex(n, places)))
  return { people, places, when, choice, votes, fairness, id, rev }
}
/** Append one response to a specific, still-open invitation. */
export function mergeReply(plan, reply, seen) {
  validatePlan(plan)
  check(
    reply.id === plan.id && reply.rev === plan.rev && validKey(reply.token) && !seen.includes(reply.token),
  )
  checkPerson(reply.person)
  return validatePlan({ ...plan, people: [...plan.people, reply.person], votes: [...plan.votes, reply.vote] })
}
const stamp = (t) =>
  new Date(t)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '')
const escape = (s) =>
  s
    .replaceAll('\\', '\\\\')
    .replace(/\r\n?|\n/g, '\\n')
    .replace(/[,;]/g, (m) => '\\' + m)
function fold(line) {
  let length = 0,
    result = ''
  for (const c of line) {
    const size = utf8.encode(c).length
    if (length + size > 75) {
      result += '\r\n '
      length = 1
    }
    result += c
    length += size
  }
  return result
}
/** RFC 5545 event at an absolute instant. No guest names or starts. */
export function calendar([name, lat, lon], when) {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//ForgeSworn//Rendezvous Kit//EN',
    'BEGIN:VEVENT',
    'UID:' + when + '-' + lat + '-' + lon + '@rendezvous-kit',
    'DTSTAMP:' + stamp(Date.now()),
    'DTSTART:' + stamp(when),
    'DURATION:PT1H',
    'SUMMARY:Meet at ' + escape(name),
    'LOCATION:' + escape(name) + '\\, ' + lat + '\\, ' + lon,
    'GEO:' + lat + ';' + lon,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ]
    .map(fold)
    .join('\r\n')
}
