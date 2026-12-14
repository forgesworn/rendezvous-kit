import { createTimetable } from './lib/transit-kit.js'
import { openFootpaths } from './lib/footpath-kit.js'

// Fixed regional files. Never build a URL from a location or a journey time.
const url = 'https://dl.forgesworn.dev/rendezvous/timetable/greater-manchester-v1.json.gz'
const walks = 'https://dl.forgesworn.dev/rendezvous/timetable/greater-manchester-walks-v1.bin.gz'
function limit(max) {
  let size = 0
  return new TransformStream({
    transform(bytes, controller) {
      size += bytes.byteLength
      if (size > max) throw Error('Oversize file')
      controller.enqueue(bytes)
    },
  })
}

async function download(file, max) {
  const response = await fetch(file, {
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(60000),
  })
  if (!response.ok) throw Error('No file')
  const stream = response.body
    .pipeThrough(limit(max))
    .pipeThrough(new DecompressionStream('gzip'))
    .pipeThrough(limit(48000000))
  return new Response(stream)
}

async function load() {
  const pack = await (await download(url, 12000000)).json()
  const now = Date.now() / 1000
  for (const stamp of [pack.published, pack.built]) {
    if (!Number.isSafeInteger(stamp) || stamp > now + 300 || now - stamp > 3 * 86400)
      throw Error('Expired timetable')
  }
  return { pack, expires: (Math.min(pack.built, pack.published) + 3 * 86400) * 1000 }
}

async function withFootpaths(pack) {
  const bytes = await (await download(walks, 16000000)).arrayBuffer()
  const footpaths = openFootpaths(new Uint8Array(bytes))
  const timetable = createTimetable(pack, { footpaths })
  return {
    journeys(from, to, options) {
      const plans = timetable.journeys(from, to, options)
      const nearby = new Map()
      for (const { legs } of plans)
        for (const leg of legs) {
          if (!leg.walk) continue
          const key = [...leg.coordinates[0], ...leg.coordinates.at(-1)].join(',')
          if (!nearby.has(key)) nearby.set(key, footpaths.nearby(leg.coordinates))
          leg.footpaths = nearby.get(key)
        }
      return plans
    },
  }
}

let index, estimated, mapped
self.onmessage = async ({ data: { id, from, to, options } }) => {
  try {
    index ??= load()
    const { pack, expires } = await index
    if (Date.now() > expires) throw Error('Expired timetable')
    const schedule = options.mappedWalks
      ? await (mapped ??= withFootpaths(pack))
      : (estimated ??= createTimetable(pack))
    self.postMessage({ id, plans: schedule.journeys(from, to, options) })
  } catch {
    self.postMessage({ id, failed: true })
  }
}
