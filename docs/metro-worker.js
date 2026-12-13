import { createTimetable } from './lib/transit-kit.js'

// One fixed regional download. Never build a URL from a location or a journey time.
const url = 'https://dl.forgesworn.dev/rendezvous/timetable/greater-manchester-v1.json.gz'
function limit(max) {
  let size = 0
  return new TransformStream({
    transform(bytes, controller) {
      size += bytes.byteLength
      if (size > max) throw Error('Oversize timetable')
      controller.enqueue(bytes)
    },
  })
}

async function load() {
  const response = await fetch(url, {
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(45000),
  })
  if (!response.ok) throw Error('No timetable')
  const stream = response.body
    .pipeThrough(limit(12000000))
    .pipeThrough(new DecompressionStream('gzip'))
    .pipeThrough(limit(48000000))
  const pack = await new Response(stream).json()
  const now = Date.now() / 1000
  for (const stamp of [pack.published, pack.built]) {
    if (!Number.isSafeInteger(stamp) || stamp > now + 300 || now - stamp > 3 * 86400)
      throw Error('Expired timetable')
  }
  return {
    schedule: createTimetable(pack),
    expires: (Math.min(pack.built, pack.published) + 3 * 86400) * 1000,
  }
}

let index
self.onmessage = async ({ data: { id, from, to, options } }) => {
  try {
    index ??= load()
    const { schedule, expires } = await index
    if (Date.now() > expires) throw Error('Expired timetable')
    self.postMessage({ id, plans: schedule.journeys(from, to, options) })
  } catch {
    self.postMessage({ id, failed: true })
  }
}
