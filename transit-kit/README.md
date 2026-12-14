# Transit Kit

Dependency-free ES module for scheduled regional bus and tram journeys. Run it in a worker on the web or in a mobile JavaScript runtime. The caller supplies an immutable timetable. The library has no network or storage access.

```js
import { createTimetable } from '@forgesworn/transit-kit'

const local = createTimetable(pack)
const trips = local.journeys(from, to, { arriveBy: meeting.getTime() })
const next = local.journeys(from, to, { leaveAt: Date.now(), geometry: false })
```

Pins have numeric `lat` and `lon`. Results use Unix milliseconds and [longitude, latitude] paths. Set one time. Searches cover four hours and up to three rides. The first option arrives earliest or leaves latest. Up to two other service combinations can follow. This is a round-based search with one best transfer time per stop. It does not enumerate every path. Empty results mean no match within those limits and the supplied service calendar.

Allow two minutes before boarding. Nearby stops use direct distances up to 700 m from the pins or 180 m between rides. Walking estimates use 54 metres per minute rounded up, plus three minutes for a change. Distances use a local projection within a region, away from the poles and date line. Check barriers, platform access and disruptions independently. No fares, live updates, station pathways or guaranteed connections. For arrive-by journeys, requiredMinutes includes waiting at the destination.

## Mapped walks

Pass `createTimetable(pack, { footpaths })` to supply a local routing provider such as @forgesworn/footpath-kit. The provider remains optional. Use a fresh timetable index if the network changes. The initial direct distance search still applies. Mapped walks can cover up to 1,100 m at each end and 300 m between services. Missing links exclude those stops or transfers. The search checks direction when walking to a destination or finding the latest departure. The same distances apply to comparisons and detailed journeys. Mapped walk legs include distance, street names, step flags and estimated access gaps when geometry is requested.

## Timetable format v1

The reference compiler is `server/manchester.py` in Rendezvous Kit. The host must check provenance, size, freshness and licence before passing in a decoded object. Keep notices with every copy of the data. The code licence covers the library only.

- `version` is 1. `days` contains up to 30 GTFS service day origins in epoch seconds. Each origin is local noon minus 12 elapsed hours.
- `stops` holds [latitude × 100000, longitude × 100000, name], rounded to integers.
- `paths` holds [shape, sequence]. Shape is a flat sequence of latitude and longitude deltas from zero in the same units. Sequence repeats stop index, flags (1 pickup, 2 set down), vertex index. Use an empty shape and indices of −1 for missing geometry.
- `runs` holds [path index, BUS or TRAM, service, headsign, times, starts]. Times alternate arrival and departure offsets in seconds from the first arrival. Starts alternate first arrival in seconds from a service day origin and a bit mask of active days, sorted by first arrival. Day zero uses the least significant bit. Trips can run after midnight.

Run `node transit-kit/test.mjs` and `node transit-kit/conformance.mjs` from the repository root. The latter compares arrival and departure searches with exhaustive enumeration of journeys on a small network.
