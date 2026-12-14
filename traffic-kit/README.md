# Traffic Kit

A Rust crate, also built as WebAssembly with a small JavaScript binding, for reading official traffic snapshots and matching them to a route. It performs no I/O and reads no clock: the caller supplies the snapshot bytes, the route and the time. A matched report is advisory. Nothing here closes a road or changes a journey time.

## Units

- Coordinates are WGS84 `[lat, lon]` in degrees. Note that this is the reverse of GeoJSON.
- Distances are metres.
- Times are milliseconds since the Unix epoch. Convert to local time only for display.

## Sources

Each source has its own snapshot contract and freshness policy. A snapshot that is stale, ahead of the clock or damaged in any way is refused whole. An empty list of reports is accepted, because it can be genuine.

| Source | Snapshot | Lifetime | Matched within | Reports carry |
|--------|----------|----------|----------------|---------------|
| `wales` | `wales-v1`, Traffic Wales | 20 minutes | 500 m | kind (`event` or `works`), title, the publisher's times as text |
| `scotland` | `scotland-v1`, Scottish Road Works Register | 30 hours | 75 m of the register's centre point | kind (`closure` or `works`), title, detail, status (`active` or `planned`), start and end |

- **Scottish works:** they drop out at their end time and are not considered before their start, judged against the time the caller passes. `next_change` says when the result will next change within the snapshot's life.
- **Matching:** each source matches against a single point per report, without geometry, so works extending far from that point can be missed.
- **Fields not carried:** neither source gives direction, measured speeds or confidence. The kit does not infer them.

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

`read(source, snapshot, now)` gives every current report with the snapshot's provenance, `expires`, `nextChange` and `near`, the distance its reports are matched within. `match` and `read` throw on an unknown source, a time that is not a finite number, a route that is not at least two `[lat, lon]` pairs, or a snapshot that is refused.

To rebuild, run `node traffic-kit/build.mjs`. It builds with the `ffi` feature, maps the checkout and home directory to fixed names, and refuses a binary that names a local path. Then run `node traffic-kit/test.mjs`. Crates that link the kit leave `ffi` off, so they do not export its symbols.

## Performance

`node traffic-kit/bench.mjs` times the WebAssembly build on synthetic Scottish snapshots and an Edinburgh to Inverness route. These figures are from an M4 Max under Node 24. Phones have not been measured.

| Reports | Snapshot | Read | Match, 100 points | Match, 2,000 points | Match, 10,000 points |
|---------|----------|------|-------------------|---------------------|----------------------|
| 4,402 (December 2026 export size) | 1.0 MB | 10 ms | 5 ms | 8 ms | 18 ms |
| 15,000 (the snapshot limit) | 3.4 MB | 32 ms | 17 ms | 26 ms | 53 ms |

Each match reads the snapshot again. Map Kit's track already groups route segments into blocks, so no separate index over reports is used at these sizes.

## Shared vectors

`vectors.json` holds 42 cases with hand-written expectations: acceptance and refusal, freshness edges, report limits, matching distances and coverage. The crate's tests, the WebAssembly build's test (`test.mjs`) and the planner's check (`scripts/traffic.test.mjs`, for the Wales contract it shares) all read them.

From the repository root, run `cargo test --manifest-path traffic-kit/rust/Cargo.toml`, `node traffic-kit/test.mjs` and `node scripts/traffic.test.mjs`.
