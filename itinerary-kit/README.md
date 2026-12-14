# Itinerary Kit

A zero-dependency ES module and Rust crate for deciding which order to visit several stops and when to set off. The caller provides directed costs. Neither implementation makes requests or reads device state.

```js
import { visitOrder, schedule } from '@forgesworn/itinerary-kit'

const result = visitOrder([
  [0, 8, 1, 3],
  [null, 0, 10, 1],
  [2, 2, 0, null],
  [4, 1, 4, 0],
])
// 0 → 2 → 1 → 3 costs 4
const plan = schedule([1, 2, 1], [15, 5], 600)
// Set off at minute 576 to arrive at minute 600
```

## Ordering

Use a square matrix for 2 to 16 points. Row i, column j is the cost from i to j. Use whole numbers from 0 to 4,294,967,295 or null for unavailable connections. The first and last indices are fixed. The Held–Karp algorithm chooses the cheapest order visiting every intermediate index once. It returns the full order and total cost, or null when no complete route exists. Ties prefer lower input indices at the first difference.

With k intermediate stops the solver needs O(k² 2ᵏ) time and O(k 2ᵏ) memory. It assumes fixed costs. Road conditions, time windows and departure-dependent services need separate consideration. Compare elapsed driving or walking time with a consistent matrix for one mode. Supply the actual selected leg times for the schedule.

## Timing

Pass 1 to 15 travel durations and one fewer stays, already in visit order. Each stay starts when the preceding leg ends. Use the same unsigned 32-bit integer units for all durations. An optional deadline uses a signed safe integer in the same units. If omitted, departure is zero. The result contains start, end, duration and one [departure, arrival] pair per leg. Times are elapsed units. Convert to local wall time only for display. Invalid arguments throw in JavaScript.

## Rust

Extract the crate and reference its path as `forgesworn-itinerary` in Cargo.toml. The crate exposes `visit_order(&[Vec<Option<u32>>])` returning an optional (cost, indices) pair and `schedule(&[u32], &[u32], Option<i64>)` returning an optional Schedule. Missing connections are None. Invalid inputs return None. Both implementations use the same bounds and tie order.

From the repository root, run `node itinerary-kit/test.mjs` and `node itinerary-kit/conformance.mjs`. The latter checks both implementations against permutation enumeration and backwards scheduling.
