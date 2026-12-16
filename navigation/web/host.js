// Platform services for the web host. Native hosts implement the same small
// set: fetch from the chosen service, device location, local voices and
// local storage. Nothing here keeps a position, a search or a route history.
import { canPair, failure, readPairing, refusal, statusKind } from './service.js'

/** The routing and data service. Set it in index.html to self-host. */
export function serviceBase(doc = document) {
  const value = doc.querySelector('meta[name="navigation-service"]')?.content || '/rendezvous/'
  const url = new URL(value, location.href)
  const local = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !local) || url.username || url.password || url.search || url.hash)
    throw Error('Use an HTTPS service without credentials.')
  return url
}

function setRefusal(on) {
  if (refusal.on === on) return
  refusal.on = on
  document.dispatchEvent(new Event('service-refusal'))
}

/**
 * Read a bounded response from the service, with this browser's key. Never
 * send cookies or a referrer, and never follow a redirect: the key would go
 * with it. A failure carries its class, so every screen says the same words.
 * `key` tries a key that is not stored yet, for the one request that connects it.
 */
export async function request(url, { body, limit = 4 << 20, timeout = 20000, signal, key } = {}) {
  const host = new URL(url).host
  const paired = key ? { key } : readPairing()
  if (!paired || !canPair(location)) throw failure('unpaired', { host })
  const headers = { Authorization: 'Bearer ' + paired.key }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const res = await fetch(url, {
    method: body === undefined ? 'GET' : 'POST',
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'omit',
    redirect: 'manual',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
  }).catch((e) => {
    if (e?.name === 'AbortError' && signal?.aborted) throw e
    throw failure(e?.name === 'TimeoutError' ? 'timeout' : 'unreachable', { host })
  })
  // A refused redirect arrives opaque, so its target cannot be read or followed.
  if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) throw failure('redirect', { host })
  if (!res.ok) {
    const kind = statusKind(res.status, new URL(url).pathname.endsWith('/info.json'))
    if (kind === 'key' && !key) setRefusal(true)
    throw failure(kind, { host, status: res.status, address: new URL('./', url).href })
  }
  if (!key) setRefusal(false)
  if (Number(res.headers.get('content-length')) > limit) throw Error('Response too large')
  const reader = res.body.getReader()
  const parts = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > limit) {
      await reader.cancel()
      throw Error('Response too large')
    }
    parts.push(value)
  }
  const out = new Uint8Array(size)
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

/** Undo gzip when a static host serves the stored file as-is, within `limit` bytes. */
export async function gunzip(bytes, limit = 32 << 20) {
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes
  const reader = new Response(bytes).body.pipeThrough(new DecompressionStream('gzip')).getReader()
  const parts = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > limit) {
      await reader.cancel()
      throw Error('Unpacked data too large')
    }
    parts.push(value)
  }
  const out = new Uint8Array(size)
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

/**
 * Follow the device location until stopped. Fixes go straight to `onFix`
 * and are not stored. Returns a stop function that always clears the watch.
 */
export function watchLocation(onFix, onError) {
  if (!navigator.geolocation) {
    onError({ code: 2, message: 'Location is not available in this browser.' })
    return () => {}
  }
  let id = navigator.geolocation.watchPosition(
    (p) => onFix(p.coords.latitude, p.coords.longitude, p.coords.accuracy, p.timestamp),
    (e) => onError(e),
    { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 },
  )
  return () => {
    if (id !== undefined) navigator.geolocation.clearWatch(id)
    id = undefined
  }
}

/** One fix for choosing a start, then stop. */
export function currentLocation() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(Error('Location is not available in this browser.'))
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy }),
      (e) => reject(Error(e.code === 1 ? 'Location permission denied.' : 'No position available.')),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 },
    )
  })
}

/**
 * Speak with on-device voices only. Remote voices would send each instruction
 * to a speech service, so they are never used. Returns null without one.
 */
export function localVoice() {
  const synth = globalThis.speechSynthesis
  if (!synth) return null
  // English voices installed on this device only; prompts are English.
  // Some devices write the region with an underscore (en_GB).
  const british = (v) => v.lang.replace('_', '-').toLowerCase() === 'en-gb'
  const pick = () =>
    synth
      .getVoices()
      .filter((v) => v.localService && /^en([-_]|$)/i.test(v.lang))
      .sort((a, b) => Number(british(b)) - Number(british(a)))[0]
  return {
    /** Some browsers list voices only after a moment; wait briefly for them. */
    async ready() {
      if (pick() || synth.getVoices().length) return !!pick()
      await new Promise((done) => {
        const timer = setTimeout(done, 1500)
        synth.addEventListener?.('voiceschanged', () => (clearTimeout(timer), done()), { once: true })
      })
      return !!pick()
    },
    say(text) {
      const voice = pick()
      if (!voice) return false
      synth.cancel()
      const u = new SpeechSynthesisUtterance(text)
      u.voice = voice
      u.lang = voice.lang
      synth.speak(u)
      return true
    },
    stop: () => synth.cancel(),
  }
}

// A saved journey lives in its own cache, read only by this app. The service
// worker serves the application shell and never this entry.
const journeyCache = 'navigation-journey-v1'
const journeyEntry = new URL('./saved-journey.json', location.href).href

/** Keep one journey on this device after an explicit choice. */
export async function saveJourney(journey) {
  const cache = await caches.open(journeyCache)
  await cache.put(journeyEntry, new Response(JSON.stringify({ savedAt: Date.now(), journey }), { headers: { 'Content-Type': 'application/json' } }))
}

/** Read the saved journey without any network request. */
export async function readJourney() {
  if (!globalThis.caches) return null
  const res = await caches.match(journeyEntry, { cacheName: journeyCache })
  return res ? res.json() : null
}

/** Delete the saved journey. */
export async function forgetJourney() {
  if (globalThis.caches) await caches.delete(journeyCache)
}

/** Make the application available offline. */
export async function installShell() {
  if (!navigator.serviceWorker) throw Error('Offline use needs a browser with service workers.')
  await navigator.serviceWorker.register('./sw.js')
  const registration = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise((_, reject) => setTimeout(() => reject(Error('Offline installation timed out.')), 60000)),
  ])
  if (!registration.active) throw Error('Offline use is unavailable.')
  // An active worker has finished storing the shell; confirm before saying so.
  if (!(await caches.match(new URL('./index.html', location.href)))) throw Error('Offline files were not stored.')
}
