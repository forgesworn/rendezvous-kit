import { compareJourneys } from './lib/planner.js'

/**
 * Compare candidate meeting places on baseline and traffic-aware journey
 * times, judged at one moment so every candidate shares a time basis.
 *
 * Traffic Kit decides which delays count: only verified, official delays to
 * drives that are current at `now`. Walks, cycles and public transport keep
 * their times. The fairness strategy, weights and time limits are the same
 * for both rankings.
 *
 * @param kit Traffic Kit, from `createTraffic` or `loadTraffic`.
 * @param plan.records `[{ venue, travelTimes }]`, as for `compareJourneys`.
 * @param plan.budgets Minutes each person may travel, by name.
 * @param plan.modes Each person's mode: 'drive', 'walk', 'cycle' or 'transit'.
 * @param plan.delays `[{ venue, person, minutes, source, verified, from, until, reason }]`,
 *   where `venue` is an index into `records`.
 * @returns `{ at, baseline, live, winner, changes, nextChange }`. `changes` lists
 *   each journey a delay lengthens. Recalculate at `nextChange`; until then
 *   the result stands.
 */
export function fairerWithTraffic(kit, { records, budgets, modes, strategy = 'min_max', weights, delays = [] }, now) {
  const people = Object.keys(budgets)
  const id = (venue, person) => venue + '/' + people.indexOf(person)
  const journeys = records.flatMap(({ travelTimes }, venue) =>
    people
      .filter((person) => Object.hasOwn(travelTimes, person))
      .map((person) => {
        if (!Object.hasOwn(modes, person)) throw RangeError('Every person needs a mode')
        return { id: id(venue, person), minutes: travelTimes[person], mode: modes[person] }
      }),
  )
  const input = {
    journeys,
    delays: delays.map(({ venue, person, ...delay }) => {
      if (!people.includes(person) || !Number.isInteger(venue) || !records[venue]) throw RangeError('A delay names an unknown journey')
      return { journey: id(venue, person), ...delay }
    }),
  }
  const adjusted = kit.adjust(input, now)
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
  const baseline = compareJourneys(records, budgets, strategy, weights)
  const ranked = compareJourneys(live, budgets, strategy, weights)
  const first = (list) => list.find((r) => r.feasible)?.venue ?? null
  const winner = { baseline: first(baseline), live: first(ranked) }
  winner.changed = winner.baseline !== winner.live
  return { at: adjusted.at, baseline, live: ranked, winner, changes, nextChange: adjusted.nextChange ?? null }
}
