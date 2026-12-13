import { CachedEngine, OfflineEngine, findRendezvous, rankVenues } from 'rendezvous-kit'
import type { PlanningOptions } from 'rendezvous-kit'

const engine = new CachedEngine(new OfflineEngine({ speedsKmh: { walk: 4 } }))
const options: PlanningOptions = {
  participants: [
    { label: 'Ali', geohash: 'gcpvj0', mode: 'walk', maxTimeMinutes: 25 },
    { label: 'Bo', lat: 51.5, lon: -0.11, mode: 'cycle', maxTimeMinutes: 15 },
  ],
  venueSearch: false,
}

const centres = await findRendezvous(engine, options)
console.log(centres[0]?.venue, centres[0]?.travelTimeRanges)

const venues = [{ name: 'Coffee', venueType: 'cafe', lat: 51.505, lon: -0.12 }]
const ranked = await rankVenues(engine, venues, options)
console.log(ranked[0]?.venue, ranked[0]?.travelTimes)
engine.clear()
