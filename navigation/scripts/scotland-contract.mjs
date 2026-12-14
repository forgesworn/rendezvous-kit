// The Scottish importer and the core must agree on the snapshot contract.
// Builds a snapshot with server/scotland.py from a synthetic export (or, with
// --live, from the publisher's current export) and reads it with the core.
//   node navigation/scripts/scotland-contract.mjs [--live]
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { loadCore } from '../web/core.js'
import { edinburghDrive } from './fixtures.mjs'

const live = process.argv.includes('--live')
const server = fileURLToPath(new URL('../../server/', import.meta.url))
// Synthetic: the test fixtures' export at their fixed time. Live: one fetch.
const program = live
  ? `import json, time, scotland
t = time.time()
data = scotland.snapshot(scotland.fetch, int(time.time()))
import resource, sys
print(json.dumps({'now': int(time.time()) * 1000, 'seconds': round(time.time() - t, 2),
  'peakMiB': round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / (1 << 20 if sys.platform == 'darwin' else 1 << 10)),
  'snapshot': data}, ensure_ascii=False))`
  : `import json, scotland, scotland_test as t
rows = [t.activity('A-OPEN'), t.activity('A-WIDE', Street='\\U0001D504' * 40, Location='\\U0001D504' * 80),
        t.activity('A-PLANNED', ActivityStatus='Proposed', TrafficManagement='Lane Closure',
                   StartDateTimeUTC=t.stamp(t.NOW + 3 * t.HOUR), EndDateTimeUTC=t.stamp(t.NOW + 9 * t.HOUR))]
print(json.dumps({'now': t.NOW * 1000, 'snapshot': scotland.snapshot(t.source(t.export(rows)), t.NOW)}, ensure_ascii=False))`
const out = JSON.parse(execFileSync('python3', ['-c', program], { cwd: server, maxBuffer: 64 << 20 }).toString())
const core = await loadCore(new Uint8Array(readFileSync(new URL('../web/core.wasm', import.meta.url))))
const drive = edinburghDrive()
const request = { from: { lat: 55.9496, lon: -3.2105 }, to: { lat: 55.9533, lon: -3.1883 }, mode: 'drive' }
const plan = core.plan(request, { trip: drive.trip })
const bytes = JSON.stringify(out.snapshot)
const started = performance.now()
const result = plan.traffic(bytes, out.now, 'scotland')
const ms = Math.round(performance.now() - started)
assert.equal(result.source, 'scotland')
assert.deepEqual(result.covered, [true])
if (live) {
  console.log(
    'Live export: ' + out.snapshot.reports.length + ' reports, ' + Buffer.byteLength(bytes) + ' bytes, built in ' + out.seconds +
      ' s using ' + out.peakMiB + ' MiB at peak; the core accepted it and matched ' + result.routes[0].length + ' along Princes Street in ' + ms + ' ms',
  )
} else {
  assert.equal(out.snapshot.reports.length, 3)
  assert.deepEqual(result.routes[0].map((r) => r.title).sort(), [
    'Princes Street, Edinburgh: lane closure',
    'Princes Street, Edinburgh: road closed',
    '\u{1D504}'.repeat(40) + ', Edinburgh: road closed',
  ])
  // Text at the importer's limits, counted in UTF-16 units, is accepted whole.
  assert.equal(result.routes[0].find((r) => r.title.startsWith('\u{1D504}')).detail, '\u{1D504}'.repeat(80))
  assert.equal(result.routes[0].find((r) => r.status === 'planned').start, (1797229907 + 3 * 3600) * 1000)
  console.log('The core accepts scotland.py output: ' + out.snapshot.reports.length + ' reports read, ' + result.routes[0].length + ' on the drive')
}
plan.free()
