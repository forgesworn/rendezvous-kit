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
                   StartDateTimeUTC=t.stamp(t.NOW + 3 * t.HOUR), EndDateTimeUTC=t.stamp(t.NOW + 9 * t.HOUR)),
        # Hanover Street: its centre is 500 m north of the drive, its line meets it.
        t.activity('A-HANOVER', Street='Hanover Street', Latitude='55.9564', Longitude='-3.1995',
                   GeometryCentroid='POINT (325201.4 674357.4)', GeometryFull='LINESTRING (325201.4 673867.4, 325201.4 674857.4)')]
def at(street, x, y, wkt):
    lat, lon = scotland.grid_to_wgs84(x, y)
    return t.activity('A-' + street.upper(), Street=street, Latitude=f'{lat:.5f}', Longitude=f'{lon:.5f}', GeometryCentroid=f'POINT ({x} {y})', GeometryFull=wkt)
# Leith: exactly as many points as the importer keeps. Unst: the far north
# east of the register, well inside the bounds both sides accept.
winding = ', '.join(f'{327000 + i * 20} {676500 + (i % 2) * 10}' for i in range(scotland.MAX_POINTS))
rows += [at('Leith', 328270, 676505, f'LINESTRING ({winding})'), at('Unst', 462050, 1212000, 'LINESTRING (462000 1212000, 462100 1212000)')]
print(json.dumps({'now': t.NOW * 1000, 'maxPoints': scotland.MAX_POINTS, 'snapshot': scotland.snapshot(t.source(t.export(rows)), t.NOW)}, ensure_ascii=False))`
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
assert.deepEqual(result.coverage, [1])
if (live) {
  console.log(
    'Live export: ' + out.snapshot.reports.length + ' reports, ' + Buffer.byteLength(bytes) + ' bytes, built in ' + out.seconds +
      ' s using ' + out.peakMiB + ' MiB at peak; ' + out.snapshot.reports.filter((r) => r.geometry).length + ' with geometry; the core accepted it and matched ' + result.routes[0].length + ' along Princes Street in ' + ms + ' ms',
  )
} else {
  assert.equal(out.snapshot.reports.length, 6)
  // The importer's point cap and bounds are ones the core accepts: these two
  // keep their geometry and the snapshot is still read.
  const points = (street) => out.snapshot.reports.find((r) => r.title.startsWith(street)).geometry?.flat().length
  assert.equal(points('Leith'), out.maxPoints)
  assert.equal(points('Unst'), 2)
  assert.equal(plan.traffic(bytes, out.now, 'scotland').routes[0].length, 4)
  // Grid geometry converted by the importer is matched by the core.
  const hanover = result.routes[0].find((r) => r.title.startsWith('Hanover Street'))
  assert.ok(hanover && hanover.offset < 30, 'Hanover Street is matched by its line: ' + JSON.stringify(hanover))
  assert.equal(hanover.geometry[0].length, 2)
  // Its pin is where the line meets the drive, about 490 m south of its centre.
  const metres = (a, b) => Math.hypot((a[0] - b[0]) * 111195, (a[1] - b[1]) * 111195 * Math.cos((a[0] * Math.PI) / 180))
  assert.ok(metres(hanover.at, [hanover.lat, hanover.lon]) > 400, 'Hanover Street pin: ' + JSON.stringify(hanover.at))
  for (const r of result.routes[0].filter((r) => !r.geometry)) assert.deepEqual(r.at, [r.lat, r.lon])
  assert.deepEqual(result.routes[0].map((r) => r.title).sort(), [
    'Hanover Street, Edinburgh: road closed',
    'Princes Street, Edinburgh: lane closure',
    'Princes Street, Edinburgh: road closed',
    '\u{1D504}'.repeat(40) + ', Edinburgh: road closed',
  ])
  // Text at the importer's limits, counted in UTF-16 units, is accepted whole.
  assert.equal(result.routes[0].find((r) => r.title.startsWith('\u{1D504}')).detail, '\u{1D504}'.repeat(80))
  assert.equal(result.routes[0].find((r) => r.status === 'planned').start, (1797229907 + 3 * 3600) * 1000)
  console.log('The core accepts scotland.py output: ' + out.snapshot.reports.length + ' reports read, ' + result.routes[0].length + ' on the drive, one by its own line, one at the ' + out.maxPoints + '-point cap')
}
plan.free()
