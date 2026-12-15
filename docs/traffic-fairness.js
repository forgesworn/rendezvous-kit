import { compareJourneys } from './lib/planner.js'

/**
 * Compare candidate meeting places on baseline and traffic-aware journey
 * times, judged at one moment so every candidate shares a time basis.
 *
 * Traffic Kit decides which delays count: only verified, official delays to
 * drives that are current at `now`. Walks, cycles and public transport keep
 * their times. The fairness strategy, weights and time limits are the same
 * for both rankings. Only journeys a delay names are sent to the kit; every
 * other time is used as given, so unreachable journeys are skipped exactly
 * as `compareJourneys` skips them.
 *
 * @param kit Traffic Kit, from `createTraffic` or `loadTraffic`.
 * @param plan.records `[{ venue, travelTimes }]`, as for `compareJourneys`.
 * @param plan.budgets Minutes each person may travel, by name.
 * @param plan.modes Each named person's mode: 'drive', 'walk', 'cycle' or 'transit'.
 * @param plan.delays `[{ venue, person, minutes, source, verified, from, until, reason }]`,
 *   where `venue` is an index into `records`.
 * @param now When the journeys take place, in milliseconds: the current time
 *   for a meeting now, or about when people set off for a later one.
 * @returns `{ at, baseline, live, winner, changes, nextChange }`. `winner`
 *   gives the first feasible place in each ranking, its index in `records`
 *   and whether it changed. `changes` lists each journey a delay lengthens.
 *   Recalculate at `nextChange`; until then the result stands.
 */
export function fairerWithTraffic(kit, { records, budgets, modes, strategy = 'min_max', weights, delays = [] }, now) {
  const people = Object.keys(budgets)
  const id = (venue, person) => venue + '/' + people.indexOf(person)
  const named = new Map()
  for (const { venue, person } of delays) {
    if (!people.includes(person) || !Number.isInteger(venue) || !records[venue]) throw RangeError('A delay names an unknown journey')
    const minutes = Object.hasOwn(records[venue].travelTimes, person) ? records[venue].travelTimes[person] : NaN
    if (!Number.isFinite(minutes) || minutes < 0) throw RangeError('A delay names a journey without a time')
    if (!Object.hasOwn(modes, person)) throw RangeError('Every delayed person needs a mode')
    named.set(id(venue, person), { id: id(venue, person), minutes, mode: modes[person] })
  }
  const adjusted = kit.adjust(
    {
      journeys: [...named.values()],
      delays: delays.map(({ venue, person, minutes, source, verified, from, until, reason }) => ({
        journey: id(venue, person),
        minutes,
        source,
        verified,
        from,
        until,
        reason,
      })),
    },
    now,
  )
  const byId = new Map(adjusted.journeys.map((j) => [j.id, j]))
  const live = records.map(({ venue, travelTimes }, v) => ({
    venue,
    travelTimes: Object.fromEntries(
      Object.keys(travelTimes).map((person) => [person, byId.get(id(v, person))?.minutes ?? travelTimes[person]]),
    ),
  }))
  const changes = records.flatMap(({ venue, travelTimes }, v) =>
    Object.keys(travelTimes).flatMap((person) => {
      const j = byId.get(id(v, person))
      return j?.live ? [{ venue, person, baseline: j.baseline, minutes: j.minutes, delay: j.delay, reason: j.reason }] : []
    }),
  )
  // Both rankings use fresh copies, so each assessment's travelTimes object
  // identifies its record even when callers share one venue or times object.
  const base = records.map(({ venue, travelTimes }) => ({ venue, travelTimes: { ...travelTimes } }))
  const baseline = compareJourneys(base, budgets, strategy, weights)
  const ranked = compareJourneys(live, budgets, strategy, weights)
  const index = (list, from) => {
    const first = list.find((r) => r.feasible)
    return first ? from.findIndex((r) => r.travelTimes === first.travelTimes) : -1
  }
  const [was, is] = [index(baseline, base), index(ranked, live)]
  const winner = { baseline: records[was]?.venue ?? null, live: records[is]?.venue ?? null, baselineIndex: was, liveIndex: is, changed: was !== is }
  return { at: adjusted.at, baseline, live: ranked, winner, changes, nextChange: adjusted.nextChange ?? null }
}
