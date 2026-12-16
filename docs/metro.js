import { workerAccess } from './own.js'
/** Offer the local timetable around Greater Manchester. Proximity to a served stop is checked on device. */
export const regional = ({ lat, lon }) => lat >= 53.3 && lat <= 53.7 && lon >= -2.76 && lon <= -1.94

export const timetableNotice =
  '{Service} sees your IP when downloading the Greater Manchester timetable (about 4 MB). The timetable search runs on this device. Neither regional download sends stops, pins or meeting times. Scheduled buses and Metrolink only.'

/** Explain any gaps between the walking network and actual pins or stops. */
export function walkNotice(plan) {
  return plan.mappedWalks
    ? 'Walks use mapped paths. Dotted ends are estimates. Check access and steps.'
    : 'Dotted walks are straight-line estimates and can cross barriers.'
}

/** Link each timetable result to the credit, licence and machine-readable edition. */
export function timetableCredit() {
  const a = document.createElement('a')
  a.href = 'data.html#timetable'
  a.target = '_blank'
  a.rel = 'noopener noreferrer'
  a.textContent = 'TfGM · ODbL · Data and download'
  return a
}

let worker,
  serial = 0,
  idle
const tasks = new Map()
function stop() {
  clearTimeout(idle)
  worker?.terminate()
  worker = undefined
  for (const task of tasks.values()) task.finish(null)
}

function start() {
  const thread = new Worker(new URL('./metro-worker.js', import.meta.url), { type: 'module' })
  thread.onerror = thread.onmessageerror = () => {
    if (thread === worker) stop()
  }
  thread.onmessage = ({ data }) => {
    if (thread !== worker) return
    if (data.failed) return stop()
    tasks.get(data.id)?.finish(data.plans)
  }
  return thread
}

/** Run only after consent. Share the index across a group and discard it after inactivity. */
export function planTransit(a, b, options, signal) {
  signal?.throwIfAborted()
  if (!regional(a) || !regional(b)) return Promise.resolve([])
  worker ??= start()
  clearTimeout(idle)
  const id = ++serial
  return new Promise((resolve, reject) => {
    const cancel = () => finish(null, signal.reason)
    function finish(plans, error) {
      tasks.delete(id)
      signal?.removeEventListener('abort', cancel)
      if (plans) resolve(plans)
      else reject(error ?? Error('Timetable unavailable. Check your connection or try again later.'))
      if (!tasks.size && worker) {
        if (error) stop()
        else idle = setTimeout(stop, 15 * 60000)
      }
    }
    tasks.set(id, { finish })
    signal?.addEventListener('abort', cancel, { once: true })
    const pin = ({ lat, lon }) => ({ lat, lon })
    worker.postMessage({ id, from: pin(a), to: pin(b), options, service: workerAccess() })
  })
}
