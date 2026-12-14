import { home } from './places.js'

const limit = 512 * 1024
export const lifetime = 20 * 60000

/** Reject a whole expired or incomplete snapshot. An empty feed can be genuine. */
export function parseBulletin(data, now = Date.now()) {
  if (
    data.version !== 1 ||
    !Number.isSafeInteger(data.asOf) ||
    data.asOf > now + 120000 ||
    now - data.asOf >= lifetime ||
    typeof data.credit !== 'string' ||
    !/^Traffic Wales © Crown copyright \d{4}$/.test(data.credit) ||
    !Array.isArray(data.reports) ||
    data.reports.length > 1000 ||
    !data.reports.every(
      ({ lat, lon, kind, title, times }) =>
        Number.isFinite(lat) &&
        lat >= 51 &&
        lat <= 54 &&
        Number.isFinite(lon) &&
        lon >= -6 &&
        lon <= -2 &&
        (kind === 'event' || kind === 'works') &&
        typeof title === 'string' &&
        title.trim() &&
        title.length <= 500 &&
        typeof times === 'string' &&
        times.length <= 40,
    )
  )
    throw Error('No current bulletin')
  return data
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
    return parseBulletin(JSON.parse(text + decoder.decode()))
  } finally {
    await reader.cancel()
  }
}

/** Order reports by progress along the drive, including mid-segment matches. */
export function alertsNear(track, reports) {
  return reports
    .map((report) => ({ report, ...track.locate(report.lat, report.lon) }))
    .filter((hit) => hit.offsetMetres <= 500)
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
