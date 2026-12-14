// Synthetic worst case: up to 15,000 Scottish reports and long routes.
// From the repository root: node traffic-kit/bench.mjs
import { readFileSync } from 'node:fs'
import { createTraffic } from './index.js'

const traffic = await createTraffic(readFileSync(new URL('./traffic.wasm', import.meta.url)))
let seed = 7
const rand = () => ((seed = (1103515245 * seed + 12345) % 2 ** 31) / 2 ** 31)
const now = 1_800_000_000_000
const H = 3_600_000
// Each report gets a line of `points` points spread over `metres` around its centre.
function snapshot(n, points = 0, metres = 0) {
  const reports = []
  for (let i = 0; i < n; i++) {
    const lat = 55 + rand() * 3.5, lon = -5.5 + rand() * 3.5
    const step = metres / Math.max(1, points - 1) / 111195
    const geometry = points ? [Array.from({ length: points }, (_, k) => [lat + (k - (points - 1) / 2) * step, lon + Math.sin(k) * step])] : undefined
    reports.push({ id: 'B' + i + '/1', lat, lon, kind: i % 3 ? 'works' : 'closure', title: 'Synthetic street ' + i + ', Town: road closed', detail: 'between two junctions', status: i % 2 ? 'active' : 'planned', start: now - H, end: now + 5 * H, geometry })
  }
  return JSON.stringify({ version: 1, asOf: now - H, lifetime: 30 * H, credit: 'Contains Scottish Road Works Register data, 2027. Public sector information licensed under the Open Government Licence v3.0.', reports })
}
// Edinburgh to Inverness, densified to n points with a little wiggle.
function route(n) {
  const a = [55.95, -3.19], b = [57.48, -4.22]
  return Array.from({ length: n }, (_, i) => [a[0] + ((b[0] - a[0]) * i) / (n - 1) + Math.sin(i / 7) * 0.002, a[1] + ((b[1] - a[1]) * i) / (n - 1)])
}
const time = (f, reps = 5) => {
  f()
  const t = performance.now()
  for (let i = 0; i < reps; i++) f()
  return (performance.now() - t) / reps
}
for (const [n, points, metres] of [[4402, 0, 0], [4402, 5, 60], [15000, 5, 60], [15000, 64, 2000]]) {
  const text = snapshot(n, points, metres)
  const read = time(() => traffic.read('scotland', text, now))
  console.log(`${n} reports${points ? ` with ${points}-point lines over ${metres} m` : ', centre points only'}, ${(text.length / 1e6).toFixed(2)} MB: read ${read.toFixed(1)} ms`)
  for (const points of [100, 2000, 10000]) {
    const path = route(points)
    let hits = 0
    const ms = time(() => (hits = traffic.match('scotland', text, path, now).alerts.length))
    console.log(`  route of ${points} points: match ${ms.toFixed(1)} ms, ${hits} matched`)
  }
}
