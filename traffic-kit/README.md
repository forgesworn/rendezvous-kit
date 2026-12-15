# Traffic Kit

A Rust crate, also built as WebAssembly with a small JavaScript binding, for reading official traffic snapshots and matching them to a route. It performs no I/O and reads no clock: the caller supplies the snapshot bytes, the route and the time. A matched report is advisory. Nothing here closes a road. Journey times change only through `adjust`, and only for verified, official, current delays to drives.

## Units

- Coordinates are WGS84 `[lat, lon]` in degrees. Note that this is the reverse of GeoJSON.
- Distances are metres.
- Times are milliseconds since the Unix epoch. Convert to local time only for display.

## Sources

Each source has its own snapshot contract and freshness policy. A snapshot that is stale, ahead of the clock or damaged in any way is refused whole. An empty list of reports is accepted, because it can be genuine.

| Source | Snapshot | Lifetime | Matched within | Reports carry |
|--------|----------|----------|----------------|---------------|
| `wales` | `wales-v1`, Traffic Wales | 20 minutes | 500 m | kind (`event` or `works`), title, the publisher's times as text |
| `scotland` | `scotland-v1`, Scottish Road Works Register | 30 hours | 30 m of the works' own geometry, or 75 m of the centre point without it | kind (`closure` or `works`), title, detail, status (`active` or `planned`), start, end and geometry |

- **Scottish works:** they drop out at their end time and are not considered before their start, judged against the time the caller passes. `next_change` says when the result will next change within the snapshot's life.
- **Matching:** a Welsh report is a single point. A Scottish report can carry its own geometry: up to 16 parts and 128 points in all, each part a point, line or ring as `[lat, lon]` pairs. Geometry is sampled every 10 m and matched within 30 m. The importer leaves out geometry longer than 50 km in all. Longer geometry from elsewhere is sampled 5,000 times in all, so a crossing is still found up to 300 km. The importer and the kit share the part, point and bounds limits. Changing one needs a new snapshot name, such as `scotland-v2`, because an older client refuses a whole snapshot that breaks its limits. A ring is matched by its outline: a route wholly inside a works area that never comes within 30 m of its edge is not matched. A report without geometry is matched by its centre point within 75 m. Each alert gives `at`, the report's point nearest the route: its centre, or the nearest point on its geometry. Pin the report there. A route that crosses a closed road at a junction or on a bridge is matched as well, because direction and level are not known.
- **Fields not carried:** neither source gives direction, measured speeds or confidence. The kit does not infer them.

## Journey times

`adjust({ journeys, delays }, now)` takes baseline journeys, each `{ id, minutes, mode }`, and delays, each `{ journey, minutes, source, verified, from, until, reason }`. It returns each journey's minutes at `now`, with its baseline, the delay applied, a `live` flag and the reason. It also returns `at`, the moment judged, and `nextChange`, when a delay next starts or ends. Only a delay that is official, verified, current and on a drive applies. Walks, cycles and public transport keep their times. Overlapping delays for one journey are not added; the largest applies, and of equal ones the first listed. Nothing is cached, so a delay stops counting at its end. Up to 1,024 journeys and 4,096 delays are accepted; a delay is more than 0 and at most 600 minutes.

No source read here gives delay minutes yet. Road works registers and incident lists say where, not how long. A delay is never inferred from how many reports there are. The planner's `docs/traffic-fairness.js` builds on `adjust` to compare meeting places at one moment. `scripts/traffic-fairness.test.mjs` checks the case of two places, two drivers and a walker: a 15-minute delay to one driver moves the fairest place, and its end moves it back.

## Coverage

`coverage(source, path)` gives the share of a route's length, from 0 to 1, that lies in the area the source reports on. The outlines are coarse, and along the English border they run a little inside Wales and Scotland, so they only under-claim. Say "no reports nearby" only of the part a usable source covers.

## Rust

Reference the crate by path as `forgesworn-traffic`. It depends only on `forgesworn-map` from this repository.

```rust
use forgesworn_traffic::{alerts_within, coverage, json, Source};
use forgesworn_map::track::Track;

let bulletin = Source::Scotland.parse(&json::parse(bytes)?, now_ms)?;
let track = Track::new(&path)?;
for alert in alerts_within(&track, &bulletin.reports, Source::Scotland.near_metres()) {
    let report = &bulletin.reports[alert.report];
    // alert.metres along the route, alert.offset metres from it
}
let share = coverage(Source::Scotland, &path);
```

## Web

`traffic.wasm` is the same crate built for WebAssembly with its C ABI, and `index.js` is a thin binding with no other code. The binding makes no requests, so the host fetches the snapshot itself.

```js
import { createTraffic } from '@forgesworn/traffic-kit'

const traffic = await createTraffic(wasmBytes)
const result = traffic.match('scotland', snapshotText, [[55.9496, -3.2105], [55.9533, -3.1883]], Date.now())
const bulletin = traffic.read('scotland', snapshotText, Date.now())
// result.alerts in order along the route, result.coverage from 0 to 1,
// result.expires and result.nextChange for when to judge again
```

`read(source, snapshot, now)` gives every current report with the snapshot's provenance, `expires` and `nextChange`. It also gives `near` and `nearGeometry`, the distances within which a centre point and a report's own geometry are matched. `match` and `read` throw on an unknown source, a time that is not a finite number, a route that is not at least two `[lat, lon]` pairs, or a snapshot that is refused.

To rebuild, run `node traffic-kit/build.mjs`. It builds with the `ffi` feature, maps the checkout and home directory to fixed names, and refuses a binary that names a local path. Then run `node traffic-kit/test.mjs`. Crates that link the kit leave `ffi` off, so they do not export its symbols.

## Performance

`node traffic-kit/bench.mjs` times the WebAssembly build on synthetic Scottish snapshots and an Edinburgh to Inverness route. These figures are from an M4 Max under Node 24. Phones have not been measured. Read returns every report, with its geometry, as JSON to JavaScript; matching returns only the reports on the route.

| Reports | Geometry | Snapshot | Read | Match, 100 points | Match, 2,000 points | Match, 10,000 points |
|---------|----------|----------|------|-------------------|---------------------|----------------------|
| 4,402 (December 2026 export size) | none | 1.0 MB | 10 ms | 5 ms | 8 ms | 18 ms |
| 4,402 | 5-point lines over 60 m | 1.9 MB | 18 ms | 8 ms | 11 ms | 20 ms |
| 15,000 (the report limit) | 5-point lines over 60 m | 6.6 MB | 64 ms | 26 ms | 35 ms | 61 ms |
| 15,000 | 64-point lines over 2 km | 42 MB | 450 ms | 135 ms | 145 ms | 186 ms |

The last two rows are beyond the 4 MB a snapshot may use. They bound the cost if the register grows. A report's geometry is only sampled when its centre point, less its reach, is within 30 m of the route.

Each match reads the snapshot again. Map Kit's track already groups route segments into blocks, so no separate index over reports is used at these sizes.

## Shared vectors

`vectors.json` holds 58 cases with hand-written expectations, generated by `vectors.py`, which computes only the offsets: acceptance and refusal, freshness edges, report limits, matching distances, crossings found only by sampling along a line, and coverage. The crate's tests, the WebAssembly build's test (`test.mjs`) and the planner's check (`scripts/traffic.test.mjs`, for the Wales contract it shares) all read them.

`delay-vectors.json` holds 26 hand-written journey-time cases, read by the crate's tests and `test.mjs`.

From the repository root, run `cargo test --manifest-path traffic-kit/rust/Cargo.toml`, `node traffic-kit/test.mjs`, `node scripts/traffic.test.mjs` and `node scripts/traffic-fairness.test.mjs`.
