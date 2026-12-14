function check(ok) {
  if (!ok) throw new RangeError('Invalid itinerary')
}
const amount = (n) => Number.isInteger(n) && n >= 0 && n <= 0xffffffff

/** Cheapest route through every intermediate stop, keeping endpoints fixed.
 * Use null for a missing leg. Ties favour the earliest input index at each choice.
 */
export function visitOrder(matrix) {
  const n = matrix.length,
    last = n - 1
  check(n >= 2 && n <= 16)
  for (const row of matrix) {
    check(row.length === n)
    for (const value of row) check(value === null || amount(value))
  }
  // Each state is the cost from one point to the destination via a subset
  // of the stops. Removing a stop always references an earlier subset.
  const full = (1 << (n - 2)) - 1
  const cost = new Float64Array((full + 1) * last).fill(Infinity)
  const next = new Uint8Array(cost.length)
  for (let i = 0; i < last; i++) cost[i] = matrix[i][last] ?? Infinity
  for (let mask = 1; mask <= full; mask++) {
    for (let from = 0; from < last; from++) {
      if (from && mask & (1 << (from - 1))) continue
      const index = mask * last + from
      for (let bits = mask; bits; bits &= bits - 1) {
        const bit = bits & -bits,
          to = 32 - Math.clz32(bit)
        const edge = matrix[from][to]
        if (edge === null) continue
        const total = edge + cost[(mask ^ bit) * last + to]
        if (total < cost[index]) {
          cost[index] = total
          next[index] = to
        }
      }
    }
  }
  const best = cost[full * last]
  if (!Number.isFinite(best)) return null
  const order = [0]
  for (let mask = full; mask;) {
    const to = next[mask * last + order.at(-1)]
    order.push(to)
    mask ^= 1 << (to - 1)
  }
  order.push(last)
  return { order, cost: best }
}

/** Compute [departure, arrival] for each leg. Use one integer time unit throughout.
 * Omit arriveBy to start at zero. A stay follows each leg except the last.
 */
export function schedule(travel, stays, arriveBy) {
  check(travel.length >= 1 && travel.length <= 15 && stays.length === travel.length - 1)
  let duration = 0
  for (const values of [travel, stays])
    for (const value of values) {
      check(amount(value))
      duration += value
    }
  const end = arriveBy === undefined ? duration : arriveBy,
    start = end - duration
  check(Number.isSafeInteger(end) && Number.isSafeInteger(start))
  const legs = []
  let t = start
  for (let i = 0; i < travel.length; i++) {
    legs.push([t, t + travel[i]])
    t += travel[i] + (stays[i] ?? 0)
  }
  return { start, end, duration, legs }
}
