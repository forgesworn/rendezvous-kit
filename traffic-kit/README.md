# Traffic Kit

A Rust crate for reading official traffic snapshots and matching them to a route. It performs no I/O and reads no clock: the caller supplies the snapshot bytes, the route and the time. A matched report is advisory. Nothing here closes a road or changes a journey time.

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

## Shared vectors

`vectors.json` holds 42 cases with hand-written expectations: acceptance and refusal, freshness edges, report limits, matching distances and coverage. The crate's tests read them, and so does the planner's check (`scripts/traffic.test.mjs`) for the Wales contract it shares.

From the repository root, run `cargo test --manifest-path traffic-kit/rust/Cargo.toml` and `node scripts/traffic.test.mjs`.
