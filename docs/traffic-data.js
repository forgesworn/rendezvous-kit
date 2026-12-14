import { home } from './places.js'
import { createTraffic } from './traffic-kit/index.js'

const limit = 512 * 1024
let kit = null
let loading = null

/**
 * Load Traffic Kit once, which decides whether a snapshot is current and
 * complete. The page fetches its own copy; tests pass the bytes. Callers
 * share one load, bounded by its own timeout. Each caller's signal ends only
 * that caller's wait. A failed load is forgotten, so the next request tries
 * again.
 */
export function loadTraffic(bytes, signal) {
  if (kit) return Promise.resolve(kit)
  if (signal?.aborted) return Promise.reject(signal.reason)
  loading ??= (async () => {
    let wasm = bytes
    if (!wasm) {
      const response = await fetch(new URL('./traffic-kit/traffic.wasm', import.meta.url), {
        credentials: 'omit',
        redirect: 'error',
        signal: AbortSignal.timeout(12000),
      })
      if (!response.ok) throw Error('Traffic Kit is unavailable')
      wasm = new Uint8Array(await response.arrayBuffer())
    }
    return (kit = await createTraffic(wasm))
  })().catch((error) => {
    loading = null
    throw error
  })
  if (!signal) return loading
  const shared = loading
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    shared.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

/**
 * Reject a whole expired or incomplete snapshot. An empty feed can be
 * genuine. The result carries `expires` and `near`, the distance reports
 * are matched within, from Traffic Kit.
 */
export function parseBulletin(data, now = Date.now()) {
  if (!kit) throw Error('Traffic Kit is not loaded')
  return kit.read('wales', data, now)
}

/** Fetch the same file for every route. Never persist or follow redirects. */
export async function readBulletin(signal) {
  const response = await fetch(home + 'traffic/wales-v1.json', {
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
  })
  if (!response.ok || Number(response.headers.get('content-length')) > limit) throw Error('No bulletin')
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let size = 0,
    text = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > limit) throw Error('Large bulletin')
      text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
    await loadTraffic(undefined, signal)
    return parseBulletin(text)
  } finally {
    await reader.cancel()
  }
}

/** Order reports by progress along the drive, including mid-segment matches. */
export function alertsNear(track, bulletin) {
  return bulletin.reports
    .map((report) => ({ report, ...track.locate(report.lat, report.lon) }))
    .filter((hit) => hit.offsetMetres <= bulletin.near)
    .sort((a, b) => a.metres - b.metres)
}

/** Compare hits from one snapshot. The same title can describe several locations. */
export function reportChanges(current, proposed) {
  const before = new Set(current.map((hit) => hit.report))
  const after = new Set(proposed.map((hit) => hit.report))
  return {
    shared: proposed.filter((hit) => before.has(hit.report)),
    added: proposed.filter((hit) => !before.has(hit.report)),
    removed: current.filter((hit) => !after.has(hit.report)),
  }
}
