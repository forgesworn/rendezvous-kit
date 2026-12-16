# rendezvous-kit

**Nostr:** [`npub1mgvlrnf5hm9yf0n5mf9nqmvarhvxkc6remu5ec3vf8r0txqkuk7su0e7q2`](https://njump.me/npub1mgvlrnf5hm9yf0n5mf9nqmvarhvxkc6remu5ec3vf8r0txqkuk7su0e7q2)

**Find fair meeting points for N people — isochrone intersection, venue search, and fairness scoring.**

**Needs:** Node.js 18+ or a browser. Local estimates work offline. Road routing and public venue searches use external services that may require keys or payment.

[![npm](https://img.shields.io/npm/v/rendezvous-kit)](https://www.npmjs.com/package/rendezvous-kit)
[![licence](https://img.shields.io/npm/l/rendezvous-kit)](https://github.com/forgesworn/rendezvous-kit/blob/main/LICENSE)
![TypeScript](https://img.shields.io/badge/TypeScript-native-blue)
[![Nostr](https://img.shields.io/badge/Nostr-Zap%20me-purple)](https://primal.net/p/npub1mgvlrnf5hm9yf0n5mf9nqmvarhvxkc6remu5ec3vf8r0txqkuk7su0e7q2)
[![GitHub Sponsors](https://img.shields.io/github/sponsors/TheCryptoDonkey?logo=githubsponsors&color=ea4aaa&label=Sponsor)](https://github.com/sponsors/TheCryptoDonkey)

**[Plan a rendezvous →](https://forgesworn.github.io/rendezvous-kit)**

[![An illustrated map with three travellers meeting for coffee](https://raw.githubusercontent.com/forgesworn/rendezvous-kit/main/docs/preview.jpg)](https://forgesworn.github.io/rendezvous-kit/)

### How it works

```
  Alice (London)        Bob (Bristol)        Carol (Birmingham)
       ╲                     │                     ╱
    isochrone            isochrone            isochrone
       ╲                     │                     ╱
        ╲────────── intersection ──────────╱
                         │
                   venue search
                         │
                  fairness scoring
                         │
                 ranked suggestions
```

Geographic midpoint tools find the centre of a triangle. **rendezvous-kit finds where everyone can actually get to** — using real road networks, travel times, and venue availability.

## Why rendezvous-kit?

- **Full pipeline** — isochrone computation → polygon intersection → venue search → fairness scoring, all in one library
- **Engine-agnostic** — bring your own routing engine: Valhalla, OpenRouteService, GraphHopper, or OSRM
- **Fairness strategies** — `min_max` (minimise worst case), `min_total` (minimise sum), `min_variance` (equalise travel times)
- **Built on geohash-kit** — leverages our spatial primitives; only runtime dependency
- **Zero third-party dependencies** — uses geohash-kit for geometry and geodesy, with built-in routing adapters and Overpass venue search

## Use Cases

- **Social apps** — "Meet in the middle" features for groups of friends picking a pub, café, or restaurant
- **Ride-sharing** — optimal pickup points that minimise detour for all passengers
- **Event planning** — conference venues fair to attendees from multiple cities
- **Corporate** — office locations that balance commute times across a distributed team
- **Delivery logistics** — hub placement that minimises worst-case last-mile distances
- **Emergency services** — staging areas reachable by multiple response units within a time budget

## Compared to Alternatives

| Capability | Geographic midpoint libraries | Commercial APIs (Targomo, TravelTime) | rendezvous-kit |
|---|---|---|---|
| Travel-time aware | No — straight-line distance only | Yes | Yes |
| Multi-person intersection | No | Yes (API key + billing) | Yes (self-hosted, free) |
| Fairness weighting | No | No | Yes — 3 strategies |
| Venue search included | No | No | Yes — custom sources or Overpass |
| Engine-agnostic | N/A | No — vendor lock-in | Yes — 5 engines |
| Works offline/self-hosted | N/A | No | Yes (with local Valhalla/OSRM) |

rendezvous-kit is the only open-source library that combines isochrone intersection, venue discovery, and fairness scoring in a single pipeline.

## Install

```bash
npm install rendezvous-kit
```

The [GitHub releases](https://github.com/forgesworn/rendezvous-kit/releases) also carry versioned Rendezvous Kit and standalone Routing Kit archives. Check the version on npm before relying on newly released features.

## Plan locally

```typescript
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
```

The [offline example](examples/offline.ts) makes no network requests. `OfflineEngine` uses
great-circle distances and fixed speeds in km/h. The defaults are 5 walking, 15 cycling,
50 driving and 30 for transit. It ignores roads, barriers, timetables and waiting times.

A geohash shares an approximate start. Only its centre coordinates reach routing adapters.
The suggestion includes `travelTimeRanges` for those participants. The range adds and
subtracts the time to travel from the cell centre to its furthest corner at a nominal speed.
It estimates location uncertainty. Actual road times can fall outside it. Budget checks
and rankings use the centre estimate by default. Set `uncertainty: 'upper'` to use
the upper estimate for limits, scores and departures. An online engine can still learn the centre.

## Explain a shortlist

Use `assessVenues` with the same engine, venues and options as `rankVenues`. It includes
reachable places that need more time. Feasible venues come first. The rest are ordered
by the largest individual concession, then total extra minutes, then score. A missing
journey excludes the venue. If you already have the times, the comparison is synchronous.

```ts
import { compareJourneys } from 'rendezvous-kit'

const [choice] = compareJourneys(
  [{
    venue: { name: 'Kegworth', venueType: 'cafe', lat: 52.83, lon: -1.28 },
    travelTimes: { Alice: 47.6, Bob: 42.9, Carol: 66 },
  }],
  { Alice: 60, Bob: 60, Carol: 60 },
)
console.log(choice.requiredLimit, choice.extraMinutes) // 66, { Carol: 6 }
```

- Give each participant a positive `weight` (default 1). Maximum and total use weighted minutes. Spread uses weighted population standard deviation. Personal limits still use actual minutes.
- List required facilities in `participant.requires`. Only venues with all those entries in `facilities` qualify. Supply your own verified accessibility information.
- Set `arriveBy`, `opensAt` and `closesAt` in Unix minutes. Opening time is inclusive and closing time exclusive. Arrival enables the opening check and per-person `departures`.
- Provide `journeyDetails(context)` to supply a timetable duration, cost or carbon estimate per journey. It can return a promise. Returning `null` rules out a journey. Use `assessVenues` or `rankVenues` with a full shortlist if a timetable could put places outside the original search area within reach.
- `objectives: { cost: 2, carbonGrams: 0.01 }` adds two minutes per currency unit and one minute per 100 grams of CO₂ equivalent to the fairness score. Use a consistent currency. Every scored journey needs each requested metric. These data come from your callback.

## Plan with a routing service

```typescript
import { findRendezvous } from 'rendezvous-kit'
import { ValhallaEngine } from 'rendezvous-kit/engines/valhalla'

const engine = new ValhallaEngine({ baseUrl: 'http://localhost:8002' })

const suggestions = await findRendezvous(engine, {
  participants: [
    { lat: 51.5074, lon: -0.1278, label: 'Alice' },  // London
    { lat: 51.4545, lon: -2.5879, label: 'Bob' },    // Bristol
    { lat: 52.4862, lon: -1.8904, label: 'Carol' },  // Birmingham
  ],
  mode: 'drive',
  maxTimeMinutes: 90,
  venueTypes: ['cafe', 'restaurant'],
  fairness: 'min_max',
  limit: 5,
})

for (const s of suggestions) {
  console.log(`${s.venue.name} — score: ${s.fairnessScore.toFixed(1)} min`)
  console.log('  Travel times:', s.travelTimes)
}
```

## Controlling requests

- Pass `venueSearch: false` or omit `venueTypes` to skip venue requests. An empty type list also skips lookup. A routing engine can still make network requests.
- Set `venueTypes` and supply `venueSearch: async (region, types, signal) => venues` to use a local catalogue or your own service. The function receives a search polygon, which may enclose several disconnected areas. A search across the international date line makes one request on each side and merges duplicate candidates. The planner checks every returned point against all original areas and their holes.
- Set `overpassUrl` to use only that endpoint. Without a custom source or URL, online engines query public Overpass servers when types are requested. Offline engines skip that default.
- Pass an `AbortController`'s `signal` to cancel. Custom adapters should honour the signal. `matrixBatchSize` limits origin–destination pairs per request, default 1,000. Each mode is routed separately.
- Wrap an engine in `new CachedEngine(engine, { maxEntries: 32, ttlMs: 60000 })` for opt-in in-memory reuse. These defaults limit the number and age of reusable results. Call `clear()` to discard stored coordinates and results. Use separate instances for separate users.
- `rankVenues` accepts an existing shortlist and uses only the matrix. `computeFairnessScore(times, strategy)` works on minutes without any engine.

## Standalone routing

Import the routing engines and their types from `rendezvous-kit/routing` or install the
dependency-free `@forgesworn/routing-kit` archive attached to the [GitHub release](https://github.com/forgesworn/rendezvous-kit/releases).
Both builds use the same adapters. Run `npm run build && npm run pack:standalone` to
produce the archive in `artifacts/`. The shared [conformance vectors](https://github.com/forgesworn/geohash-kit/tree/main/conformance)
check offline journey times and weighted scores with `node scripts/conformance.mjs`.

### Alternative routes

Use `ValhallaEngine.computeRoutes(origin, destination, mode, signal?)` for one traveller. The same method is available in the standalone Routing Kit. One request returns the preferred route followed by up to two alternatives, in router order. Each has its own geometry, duration and turns. The router may find only one path. Duplicate shapes and malformed optional paths are skipped. Use `computeRoute` to request just the preferred path.

### Public transport timetables

[Transit Kit](./transit-kit) is a separate zero-dependency module for on-device bus and tram searches. It accepts a regional pack and returns up to three service combinations. See its search limits and data format before choosing a feed. The [reference compiler](./server/manchester.py) converts Greater Manchester GTFS into that format.

Use `timetableQuery(origin, destination, { latestArrival, geometry })` from either routing build. It returns a GraphQL POST body and a matching response reader. The caller chooses the server and controls consent, cancellation and transport.

```ts
import { timetableQuery } from 'rendezvous-kit/routing'

const { body, read } = timetableQuery(origin, destination, { latestArrival: meeting.getTime() })
const response = await fetch(myTimetableUrl, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
  redirect: 'error',
  credentials: 'omit',
  referrerPolicy: 'no-referrer',
  cache: 'no-store',
  signal,
})
if (!response.ok) throw new Error('Timetable unavailable')
const journey = read(await response.json())
```

Times are Unix milliseconds. Among the first three [OpenTripPlanner connections](https://docs.opentripplanner.org/api/dev-2.x/graphql-gtfs/queries/planConnection), the reader chooses the latest departure that arrives on time. Omit `latestArrival` for the earliest arrival. A journey needs a transit leg, valid timing through each connection and a complete response. The reader returns `null` if none qualify.

Use `durationMinutes` for travel including transfers and `requiredMinutes` for the time from departure until the meeting. Without a deadline these are equal. Pass `geometry: false` for smaller time comparisons. Each leg has its own array of longitude and latitude pairs. The array is empty for missing or unusable geometry.

### Guidance on the device

`GuidanceCues` works with a route matcher such as [Map Kit](./map-kit). It holds the current turn and timing state in memory and has no access to coordinates, speech or the network.

```ts
import { GuidanceCues } from 'rendezvous-kit/routing'

const cues = new GuidanceCues('walk')
cues.update({ state: 'following', step: 1, until: 120 }, 1000) // advance
cues.update({ state: 'following', step: 1, until: 20 }, 13000) // near
cues.update({ state: 'away', accuracy: 6 }, 16000)
const { deviation } = cues.update({ state: 'away', accuracy: 6 }, 21000)
```

Pass a sample time in milliseconds and distances in metres. The prompt is `advance`, `near`, `now`, `away`, `uncertain`, `arrived` or `null`. Lead distances depend on travel mode. The deviation flag fires once after four seconds of consecutive off-route readings with accuracy of 30 metres or better and no gap over 12 seconds. The caller decides whether to offer a new route. Call `reset()` when the journey changes. The optional `fetch` argument to `new ValhallaEngine({ baseUrl, fetch })` lets the caller set a transport policy across routes, matrices and isochrones. Preserve the request signal when supplying a wrapper.

## Engine Support

| Engine | Isochrone | Route Matrix | Route | Auth |
|--------|:---------:|:------------:|:-----:|------|
| Offline | Circle | Yes | Straight line | None |
| Valhalla | Yes | Yes | Yes | None (self-hosted) |
| OpenRouteService | Yes | Yes | No | API key |
| GraphHopper | Yes | Yes | No | API key (optional) |
| OSRM | No | Yes | No | None (self-hosted) |

Use OSRM with `rankVenues` or `strategy: 'hull'`. OSRM, GraphHopper and OpenRouteService map `public_transit` to driving. Use an engine with transit support for timetable-based journeys.

## Fairness Strategies

| Strategy | Optimises | Use when... |
|----------|-----------|-------------|
| `min_max` | Worst-case travel time | You want nobody to travel excessively |
| `min_total` | Sum of all travel times | You want minimum total travel for the group |
| `min_variance` | Population standard deviation in minutes | You want everyone to travel roughly equally |

## API Reference

### Core function

| Function | Description |
|----------|-------------|
| `rankVenues(engine, venues, options)` | Check budgets and rank a supplied shortlist |
| `computeFairnessScore(times, strategy)` | Score an array of travel times in minutes |
| `findRendezvous(engine, options)` | Run the full pipeline and return ranked suggestions |

### Geometry (`rendezvous-kit/geo`)

| Function | Description |
|----------|-------------|
| `intersectPolygons(polygons)` | Sutherland–Hodgman N-polygon intersection; returns largest component or `null` |
| `intersectPolygonsAll(polygons)` | N-polygon intersection preserving all disconnected components; returns `GeoJSONPolygon[]` |
| `boundingBox(polygon)` | Compute `BBox` (minLon, minLat, maxLon, maxLat) |
| `containsPoint(polygon, point)` | Include exterior edges and exclude hole edges |
| `interiorPoint(polygon)` | Find a point within a polygon, accounting for holes |
| `centroid(polygon)` | Geometric centre as `{ lat, lon }` |
| `polygonArea(polygon)` | Area in square metres |
| `circleToPolygon(centre, radiusMetres, segments?)` | Approximate a circle as a GeoJSON Polygon (default 64 segments) |
| `getDestinationPoint(start, distanceMetres, bearingDeg)` | Haversine destination point from `[lon, lat]`, distance, and bearing |

### Engines

| Class | Import path | Constructor |
|-------|-------------|-------------|
| `OfflineEngine` | `rendezvous-kit/engines/offline` | `{ speedsKmh? }` |
| `CachedEngine` | `rendezvous-kit/engines/cached` | `engine, { maxEntries?, ttlMs? }` |
| `ValhallaEngine` | `rendezvous-kit/engines/valhalla` | `{ baseUrl }` |
| `OpenRouteServiceEngine` | `rendezvous-kit/engines/openrouteservice` | `{ apiKey, baseUrl? }` |
| `GraphHopperEngine` | `rendezvous-kit/engines/graphhopper` | `{ baseUrl, apiKey? }` |
| `OsrmEngine` | `rendezvous-kit/engines/osrm` | `{ baseUrl }` |

### Venues (`rendezvous-kit/venues`)

| Function | Description |
|----------|-------------|
| `searchVenues(polygon, venueTypes, overpassUrl?, resultLimit?, signal?)` | Query a bounding box, then test named nodes and way or relation centres against the polygon |

### Types

| Type | Shape |
|------|-------|
| `LatLon` | `{ lat, lon, label? }` |
| `GeoJSONPolygon` | Standard GeoJSON polygon geometry |
| `TransportMode` | `'drive' \| 'cycle' \| 'walk' \| 'public_transit'` |
| `FairnessStrategy` | `'min_max' \| 'min_total' \| 'min_variance'` |
| `VenueType` | `'park' \| 'cafe' \| 'restaurant' \| 'service_station' \| 'library' \| 'pub' \| 'playground' \| 'community_centre' \| 'bar' \| 'fast_food' \| 'garden' \| 'theatre' \| 'arts_centre' \| 'fitness_centre' \| 'sports_centre' \| 'escape_game' \| 'swimming_pool' \| string` |
| `RoutingEngine` | Interface — `computeIsochrone` + `computeRouteMatrix` + `computeRoute` |
| `Isochrone` | `{ origin, mode, timeMinutes, polygon }` |
| `MatrixEntry` | `{ originIndex, destinationIndex, durationMinutes, distanceKm }` |
| `RouteMatrix` | `{ origins, destinations, entries }` |
| `Venue` | `{ name, lat, lon, venueType, osmId? }` |
| `Participant` | Coordinates or a geohash, plus optional `label`, `mode` and `maxTimeMinutes` |
| `PlanningOptions` | `{ participants, mode?, maxTimeMinutes?, venueTypes?, venueSearch?, overpassUrl?, signal?, matrixBatchSize?, fairness?, limit?, strategy? }` |
| `RendezvousOptions` | Shared-default form with required `LatLon[]`, `mode`, `maxTimeMinutes` and `venueTypes` |
| `RendezvousSuggestion` | `{ venue, travelTimes, travelTimeRanges?, fairnessScore, metadata? }` |
| `RouteGeometry` | `{ origin, destination, mode, durationMinutes, distanceKm, geometry, legs? }` |
| `RouteLeg` | `{ instruction, distanceKm, durationMinutes, type?, streetNames?, roundaboutExit?, sign?, ... }` |
| `RouteSign` | `{ exitNumbers?, branches?, towards?, names? }` with string arrays in router order |
| `GeoJSONLineString` | `{ type: 'LineString', coordinates: number[][] }` |
| `BBox` | `{ minLon, minLat, maxLon, maxLat }` |
| `Coordinate` | `{ lat, lon }` |

## Subpath Exports

```typescript
import { findRendezvous } from 'rendezvous-kit'                          // barrel
import { intersectPolygons, intersectPolygonsAll, centroid,
         circleToPolygon, getDestinationPoint } from 'rendezvous-kit/geo' // geometry
import { ValhallaEngine } from 'rendezvous-kit/engines/valhalla'
import { OpenRouteServiceEngine } from 'rendezvous-kit/engines/openrouteservice'
import { GraphHopperEngine } from 'rendezvous-kit/engines/graphhopper'
import { OsrmEngine } from 'rendezvous-kit/engines/osrm'
import { searchVenues } from 'rendezvous-kit/venues'
import { findRendezvous } from 'rendezvous-kit/rendezvous'               // same as barrel
```

## Pipeline

`findRendezvous` accepts 2–100 people. Each needs a mode and a positive time limit of
at most 1,440 minutes, individually or through the defaults. Individual values win.

1. With `auto`, use a buffered convex hull for nearby people with matching modes and time limits. Otherwise intersect individual reachability polygons. You can force either strategy.
2. Look up matching venues if requested. Keep candidates inside the search area. If none are found, try a point inside the largest intersecting piece. With no overlap, return an empty array.
3. Batch the route matrix by mode. Discard candidates with missing, unreachable or over-budget journeys. Zero-minute journeys remain valid.
4. Rank by fairness score and return up to `limit` suggestions (default 5, clamped to 1–50).

## Implementing a Custom Engine

```typescript
import type { RoutingEngine, LatLon, TransportMode, Isochrone, RouteMatrix, RouteGeometry } from 'rendezvous-kit'

class MyEngine implements RoutingEngine {
  readonly name = 'MyEngine'

  async computeIsochrone(origin: LatLon, mode: TransportMode, timeMinutes: number): Promise<Isochrone> {
    // call your API and return an Isochrone
  }

  async computeRouteMatrix(origins: LatLon[], destinations: LatLon[], mode: TransportMode): Promise<RouteMatrix> {
    // call your API and return a RouteMatrix
  }

  async computeRoute(origin: LatLon, destination: LatLon, mode: TransportMode): Promise<RouteGeometry> {
    // call your API and return a RouteGeometry with optional turn-by-turn legs
  }
}
```

## Examples

Runnable examples in [`examples/`](./examples/):

- **[basic-usage.ts](./examples/basic-usage.ts)** — find a fair meeting point for three people
- **[comparing-fairness-strategies.ts](./examples/comparing-fairness-strategies.ts)** — see how min_max, min_total, and min_variance rank differently
- **[custom-engine.ts](./examples/custom-engine.ts)** — implement the RoutingEngine interface with a mock engine

Run any example with `npx tsx examples/<name>.ts`.

## Get directions

Open **Directions** in the planner (see [Plan your own rendezvous](#plan-your-own-rendezvous)) for one trip. Choose two places by name, UK postcode, coordinates or map pin. Drag either pin or swap the endpoints. To narrow the local search, try `British Museum, London`. The comma limits matches to 25 km around the town. Check the distance when a name occurs in several towns. You can use St or Saint at the start of a town name. Squares and pedestrian areas can have a pin on their boundary. Search text stays on the device. Searching a postcode area or using your own address service requires a separate confirmation.

Try `Oxford Street, London`, `Tate Modern` or `Borough Market` in Directions or Your group. The place filters also cover galleries, markets, shopping centres, event venues, ferry terminals and stadiums. For stations, you can include “Station”, “Railway Station” or “Bus Station” even if the map lists only the place name. Check the type and town before selecting a result. Search checks small files for exact landmark names (0.73 MB) and streets near a named town centre (1.2 MB). Choose **More matches** to broaden the search. If there is no exact match, the planner automatically searches the full venue (5.4 MB) and street (10.6 MB) files as needed. The same files cover Britain and Ireland for everyone and are included in Save offline.

Search alternate and local-language names too. For example, `Brighton Palace Pier, Brighton` finds Brighton Pier and shows the matching name under it. Either name selects the same pin. New landmark pins include statues, castles and monuments. Check the approach, as a pin can be on a boundary or at the artwork itself.

For frequent local searches, choose **Maps & offline → Save a search area** and enter a town in Britain or Ireland. You can also choose the area option when you enter a numbered address. After confirmation, your service sees your IP and a broad region identifier. The town you typed, street and number stay on your device. Each download includes streets, house numbers and places. Only one region is kept. The browser can reopen it on subsequent visits if storage is available.

Type part of a street to get suggestions from your area. Add a town for a 25 km search around its centre. For a town outside the region, the planner uses the nationwide files. Choose **Search all of Britain and Ireland** to broaden an unqualified search. **Delete search area** removes the regional file. To load the planner without a connection, also use **Save offline**.

For `221B Baker Street, London` select **Check house number** to download a separate 20.9 MB file from your service. Both lookups run locally. The browser can reuse the number file until you select **Maps & offline → Delete house numbers and search area** or it evicts the data. A street result marks one road section. A mapped number uses an address point or building edge and may still be some distance from the door.

If a venue has mapped entrances, choose a numbered entrance or the original **Place pin**. **View** shows them on the map. A single mapped main entrance is selected automatically. Numbers identify points on the map and may differ from signs at the venue. Distances and compass directions are relative to the pin. Check access, opening hours and the final approach, especially for cycling or driving. The entrance list and any available outline come from the same local directory as the venue.

With routing from your service, choose **Drive → Driving options** to avoid tolls, motorways or ferries. Set them before comparing routes or use **Preview drive** to see the new route, distance and change in driving time. Walks, stays and traffic are excluded from the comparison. **Use this drive** replaces only the driving routes. Recheck any connecting walks. Close to keep the original trip.

**Road alerts & detours** compares the loaded drives on your device. Preview any alternative on the map, compare the driving time, distance and warnings, then choose **Use route** to switch. To avoid a stretch of road, mark up to three 150 m circles per leg. Preview a drive that clears them all or request a new detour from your service. **Use detour** keeps the marked areas. **Undo detour** restores the previous drive. **Remove** drops a restriction and leaves the current route in place.

Near Wales, **Check Welsh roads** optionally downloads a fixed [Traffic Wales](https://traffic.wales/rss) bulletin from your service. The leg selector shows nearby report counts for the selected drives. Preview an alternative to see which reports fall within 500 m of both drives and which are near only one. Check direction and timing. Coverage is partial and driving times exclude traffic. [Data, licence and privacy](https://forgesworn.github.io/rendezvous-kit/data.html#road-reports).

Each driving request includes the selected options, including when checking stops and rerouting. Stop order and detour estimates can still include avoided features. Only routes that pass the map flag checks are shown. Flags can be incomplete and the router may miss a suitable path. **Clear trip** resets the options. A drive saved offline keeps its options and the marked centres for rerouting.

A marked area applies to one driving leg. Changing driving options keeps those areas. **Route via** in the stop finder checks both replacement driving legs against the original leg’s circles. Editing endpoints or stops directly, reversing the trip or changing stop order clears the routes and marked areas. Time matrices ignore circles. The browser checks the full geometry of each proposed drive against every applicable circle, including after a missed turn.

Use **Add stop** for up to four intermediate places. Type a place, tap the map or move a numbered pin. Choose time at each stop, reorder the stops with the arrows or reverse the entire trip. Stops stay in Directions. Transit is available for trips without intermediate stops.

**Find stops along route** appears once you have a road route and space for another stop. Search the selected leg for cafés, food, parks, sights, stations and more. Choose a section, distance or name. The map and list show up to 40 options, four at a time in travel order. The first suggestions are spread along the route. Distances to the route are straight lines. Search runs on the device using the fixed Britain and Ireland venue file.

**Compare times** asks before sending the leg endpoints and up to four candidate points to your router. Estimates compare going via each place with a direct trip in the same mode. **Route via** asks separately to check both new legs for each available road mode. Preview the actual proposed route, add a stay and check the effect on your selected trip before choosing **Add stop**. The preview uses the suggested paths for the two new legs. Other legs keep their route choices and stops keep their stays. Check access, opening times and any walks on the replaced leg.

**Find faster order** asks before sending all points and one travel mode to the chosen router for travel times. [Itinerary Kit](./itinerary-kit) compares the possible orders locally and keeps A and B fixed. Review the proposed saving before choosing **Use this order**. Changing the stop order clears the previous routes. The estimate excludes live traffic and does not predict future conditions.

Compare straight-line estimates immediately. **Compare road routes** asks before sending each pair of consecutive coordinates to the selected router in three requests per leg, one per mode. Your service can return up to three paths per mode for each leg. Other configured routers use one path per mode. For two points, choose a numbered route on the map, tap its line or use the list. With stops, choose a path for each leg in the itinerary. Each leg shows its own start and end times when you set **Arrive by**. Times include stays and round each leg up to a whole minute. Switching routes or modes reuses the replies and remembers your choice for each mode. **Suggested** follows the router’s preference. **Fastest** and **Shortest** compare the displayed times and distances for that mode. Times exclude live traffic. Open a leg to preview its turns. Use the leg selector to continue at a stop. Following your location needs a fresh choice on each leg. **Save offline** keeps the selected legs, stays and any loaded route map together. It replaces the last saved journey.

**Arrive by** uses your device’s local time. Dotted ends mark gaps over 15 metres. The straight-line distance to each pin is shown separately and travel times exclude these gaps. Location tracking stops at the road endpoint. Check entrances and ferry times. **Open journey** previews the turns and offers offline saving. Returning to the group clears the personal trip. **Use this destination for my group** transfers only the chosen destination.

**Open journey → All steps** lists the current stage, including the distance and estimated time from its start. Search for a street, place or exit, or choose **Signs & exits** to see signposted turns, exits and roundabouts. Select a step to frame the approach and departure on the map. The list and search work offline. They are available before following and after stopping location. Saved routes from earlier versions keep their original written instructions.

The Valhalla adapter exposes the one-based exit count as `RouteLeg.roundaboutExit`. A junction identifier such as 6A belongs to `RouteLeg.sign.exitNumbers`. The other optional sign fields contain branch roads, destinations and named exits. The adapter keeps up to eight distinct labels per field from the first 16 entries and skips empty labels and labels over 120 characters. Signs depend on the router and map data. Turn symbols are separate from lane diagrams.

**Open journey → All steps → Lanes** shows available driving diagrams in travel order. Select one to preview its position, even between written turns. Count from the left. Light green marks the router’s preferred lanes, an outline marks other options and a dash means no arrow was supplied. Check road signs and markings. The map can be incomplete or outdated. Lane diagrams show the planned route and do not detect your lane.

Your service checks lane markings on the same routing host during the approved driving request. Browsing and following use the response on this device. Following shows the next mapped approach within 400 m on the current stretch of road and hides the diagram on uncertain or off-route readings or when the last location is five seconds old. **Save offline** includes the diagrams.

The optional `RouteGeometry.laneGuidance` field in both routing packages holds an ordered list of `LaneJunction` values. Each `index` identifies a point in `geometry.coordinates`. Each `RouteLane` has the marked `directions`, an optional `selected` arrow for the route, and an `active` flag for a preferred lane. `isLaneGuidance(value, pointCount)` checks the saved structure and index bounds. The adapter reads the [gateway extension](./server/README.md#services) on drives. A plain Valhalla response works without it.

**Check first walk** and **Check final walk** are available in **Open journey** for gaps over 15 metres at either end of a drive or cycle with your service's router selected. Each check asks before sending the two planned points to your service for one walking route. The planner checks both ends match within 15 metres and rejects ferry connections. Each confirmed walk counts towards the departure time and can be saved with the road route. Route comparisons and group rankings still use the original times. Check parking and access. Location tracking stops after each stage. Select the next stage when ready.

Tap a named landmark on the local planning map to use its mapped point for a traveller, meeting point or end of a trip. Search by name to pick a mapped entrance instead. The overview includes road numbers. Street names and landmarks appear where the map has detail. Labels use the files already on your device.

**Route map** is available in the journey preview and while following the planned route. It asks to download a fixed map for all legs and checked walks. Short trips already have street detail along the route. When the journey is longer, choose a level of detail before confirming.

- **Compact** is the default. It uses up to 80 tiles and prioritises route ends, turns and lane junctions. Long drives may show only the overview between junctions.
- **Full route** uses up to 2,048 street tiles in a strip along the entire route. The planner narrows the strip on longer drives. If even the narrowest strip exceeds the tile limit, the choice is unavailable. To upgrade a compact map, select **More detail** in the preview.

Both maps have a 24 MiB unpacked limit. If a download exceeds this limit or a tile is unavailable, the planner keeps your current map and directions. The prompt shows how many tiles are missing. Your service receives your IP and the tile addresses, which can reveal the route. Panning, zooming and following request no more tiles.

After a reroute, **New route map** asks separately before fetching missing tiles for the replacement. The tile addresses can reveal where you rerouted. The planner reuses matching tiles from your planned route map. The temporary map goes away on the next reroute or when you stop following. Cancel a download without stopping guidance. With a local archive open or a custom street service selected, these service map downloads are unavailable.

Choose **Stop location** before saving. **Save offline** keeps the planned map and directions together. Use **Maps & offline → Open journey** to return to them and **Delete journey** to remove both. Changing a checked walk clears the planned route map.

**Turn map** on an intermediate preview step asks before loading up to nine street tiles around that planned turn from your service. Whoever runs it sees your IP and the tile addresses, which can identify the junction. A new turn map replaces the last one. These neighbourhoods are discarded when the journey closes. Use **Route map** for an offline map.

**Start map** on the first walk and **Arrival map** on the other stages each ask separately before requesting up to nine street tiles around the planned start or end. The map comes from your service. It stays in memory until you close the journey. Movement and zooming trigger no further downloads. A local map archive can also provide street detail offline.

## Plan your own rendezvous

The planner runs on your own service, and contacts no service run by its makers. Set one up with the bundle in [`server/own`](./server/own) and its [guide](./navigation/docs/own-service.md): the service serves the planner at `/planner/` on its own address, and you connect it under **Your service** with the pairing link its setup prints. The [Pages copy](https://forgesworn.github.io/rendezvous-kit/#planner) is published software only: it contacts no service, and town search, estimates, examples and saved maps work there without one. You can also run `npm run demo` and visit http://127.0.0.1:48162/ (that preview has no service either). No account is needed. Choose **Your group**, enter towns, add a device location or pin two to five starts. Set a mode, minutes and weight for each person. Drag the suggested centre, find places nearby and compare the shortlist. **Examples** keeps all twelve trips separate.

Town search, the overview, venue filtering, direct-line estimates and saved maps work locally. Try a country code after a comma to narrow down a town name. The **Streets**, **Look up postcode**, **Find places** and **Compare road routes** actions explain any network requests. Roads, postcodes, street tiles and timetables come from your service. Full postcodes are matched on the device from the selected area file.

- **Starts** lets you change transport and set limits. A change of start or mode restores estimates.
- **Places** searches a 2, 10 or 25 km radius on the device. The planner uses your saved search area when it covers the centre. Elsewhere, the first radius search loads the same 5.4 MB directory of named places in Britain and Ireland for everyone. Type part of a name to filter all matches. Browse the results five at a time. The map, votes and invitations use the five on the current page. Pan and choose **Search this area** to move the centre. A loaded archive starts in local map mode. Choose **Nearby map tiles** for more street detail, or **Venue service** if you configured Overpass. Hours and access information may be missing.
- **Choose an entrance** appears on supported places in the on-device shortlist. Preview the group’s estimated times to each gate before committing. **Cancel** keeps the original choice and its road times. **Use this meeting point** updates the entire shortlist with straight-line estimates if the point changed. Check road routes again for the new coordinates. Encrypted invitations include only the chosen point for each venue.
- **Compare road routes** asks before sending starts and candidate coordinates. Your service compares the five on screen plus up to 20 alternatives from different streets among the top estimates. This is a sample of the search results. If Valhalla rejects the wider set as unroutable, the planner tries the visible places alone. Custom routers and transit plans use up to five. The planner requests a contour for each road traveller on road-only plans and directions to the winner. Changing priority or weight reuses the checked times for that shortlist. Changing limits uses estimated reach until checked again. Previously unseen candidates need a fresh road check. Travel estimates do not include live traffic. Groups with transit see **Compare journeys** instead.
- **Transit** in Directions and groups offers scheduled buses and Metrolink in Greater Manchester. After consent the browser downloads a single regional file from your service, if it offers one, and plans on device with [Transit Kit](./transit-kit/README.md). Keep **Route walks on this device** selected for a fixed walking map from the same service. [Footpath Kit](./footpath-kit) uses street distances for boarding, changing and reaching the destination. Untick for straight-line estimates. Check for barriers and service changes. See [data, attribution and download](./docs/data.html#timetable). For groups, a custom OpenTripPlanner GTFS GraphQL endpoint under **Maps & offline → Map and routing services** takes precedence and receives your timetable queries after consent. Elsewhere without one, only rough travel estimates are available. Set a meeting time before comparing to include any wait at the destination in rankings and time limits. **Get directions** shows local departure and arrival times, services, changes and walks. Select a stage with a mapped path to see it. Playback pauses at transfers. Changing the meeting time clears the previous timetable and requires a fresh check.
- **Journeys** shows departure times for a shared arrival. Times use the browser’s time zone and round journey durations up to whole minutes. Select a written direction to highlight its section of the route, or fit the whole journey. Playback follows available roads at an average speed and staggers starts when a meeting time is set. Dashed lines are direct estimates.
- **Open journey** in a traveller’s road directions opens just their route, with turn previews, road labels and an independent local map. **Follow my location** asks before using the device position. The planner estimates distance to the next step and minutes left. Up to three close turns appear together. The planner uses reported accuracy to distinguish nearby sections of the same route. A sudden jump on a bend may need a second reading before the instruction changes. On a short final leg, two endpoint readings can confirm arrival even with one uncertain reading between them on that leg. It pauses on poor readings or a substantial deviation and stops on arrival, when hidden or closed, or when you choose **Stop location**. Use **Save offline** here to save one journey, then **Maps & offline → Open journey** to use it without a connection. See [privacy and limitations](./docs/data.html).
- **Route up** puts more of the planned road ahead of the blue dot. The red end of the compass points north. Tap the compass for **North up**. The planner uses the direction of the route, so it cannot tell which way you are facing. The grey section shows estimated progress along the plan. The map zooms closer to junctions. Drag or zoom to explore, then choose **Re-centre** to follow again. Whole route, poor fixes and off-route guidance use north up.
- **Finish** shows your estimated arrival while you follow the route. Tap it to see local arrival and departure times for each remaining stop. The planner counts checked walks and planned stays, excludes live traffic and hides the early or late estimate when access time is unknown. Estimates pause off route, on poor readings and while a ferry crossing is ahead.
- At a stop, tracking ends and a local timer shows when to leave. If the route ends short, choose **I'm at the stop** only when you reach it. **Next leg** previews the next route. Choose to follow again when ready. Saved journeys include stay lengths and exclude the arrival target, timer and live progress.
- **Voice** reads previews and upcoming turns with a local English voice if the browser offers one. Choose it again to mute. The planner never selects an online voice.
- **Off route** shows the nearest route point, its compass direction and straight-line distance on the device. **New route** asks before sending one precise position, the destination, travel mode, driving options and the current leg’s marked centres to your service's router. When the reported position and its accuracy overlap a marked area, the planner waits before requesting a replacement. **Auto reroute** requires separate permission for the current session. It makes at most one automatic request per 30 seconds after sustained deviations. Both options require your service's router. Any replacement route is temporary and leaves the original group and saved route intact.

**Copy invitation** creates a fresh encrypted session. Share its link or QR in a private chat. Each friend adds themselves, chooses a vote and sends an encrypted reply code. Paste each code under **Collect replies** in the original tab. Send an updated invitation after everyone has replied. Choose a destination and a local time to create a calendar event and a destination-only link. A recipient can plan their own trip to that destination without sending their start to the organiser. The QR and link carry the key. Anyone who has them can participate. See [what gets shared](https://forgesworn.github.io/rendezvous-kit/data.html).

### Optional private relay

The client has no default relay. For a local test run `ORIGIN=http://127.0.0.1:48162 node examples/room.mjs`. Both participants can enter `http://127.0.0.1:48168` under **Sync through your own relay** after creating or opening the same invitation. Leave both tabs open. Copying a reply also sends it to the organiser. Confirmation sends the destination and time back. The relay retains ciphertext in memory for up to one hour from the first packet, with 32 packets per room and 128 rooms. No durable delivery or identity verification is provided. A relay can drop or replay packets. The client rejects repeated response tokens within a session. A holder of the shared secret can write to the group.

For private hosting use the planner origin without a path, keep the relay bound to loopback and put TLS, admission control and rate limits at your own ingress. CORS alone does not control access. Invitees must choose to connect. Keep using manual codes if you have no independent operator.

### Maps and development

[Map Kit](./map-kit) supplies a zero-dependency ESM core, indexed road progress and distance lookups, Rust/Wasm projections and label placement, Swift and Kotlin bindings, optional local storage and day/night styles. [Map Kit 0.9.0](https://github.com/forgesworn/rendezvous-kit/releases/tag/map-kit-v0.9.0) includes indexed road matching with location accuracy and bounded route tile selection in JavaScript and Rust. [Mobile bindings 0.6.0](https://github.com/forgesworn/rendezvous-kit/releases/tag/map-kit-v0.6.0) are unchanged. The planner loads MapLibre and PMTiles only for detailed maps. Open **Maps & offline** and load Harrogate or your own Protomaps vector archive. Select **Save offline**. Reopen the site offline and choose **Open saved**. One archive is stored per browser origin. Use **Delete saved** to remove it. A Flock-compatible extractor accepts a POST of `{bbox:[west,south,east,north],maxzoom:15}` and returns a PMTiles body. Split date-line areas before extraction.

The town list combines GeoNames cities15000 with GB and IE settlements. Coastlines are Natural Earth 110m. The same 1.6 MB overview is served to all visitors. It covers major roads and water across Great Britain and Ireland, with additional detail around London, Manchester, Bristol, Edinburgh, Birmingham, Leeds, Glasgow, Dublin, Cardiff, Belfast and Harrogate. Run `node scripts/overview.mjs` to regenerate it from the tiles of a service you run. Rebuild with `python3 scripts/cities.py cities15000.zip ne_110m_land.geojson GB.zip IE.zip`. The credited Harrogate archive was extracted for bounds -1.62,53.94,-1.46,54.04 and zooms 0–15. See [credits](./docs/credits.txt). See [hosting](./server/README.md) for the regional map, postcode packs and bounded Valhalla service. The regional map covers Great Britain and Ireland. Road coverage depends on the installed graph. Other regions retain the worldwide local planner. Configure optional Photon, Valhalla, OpenMapTiles, Overpass and timetable servers in Maps & offline. Keep map tiles on the same origin as their TileJSON.

Run `npm ci`, `npm run build:demo`, `npm test`, `npm run typecheck` and `npm run check:map`. Set `PLAYWRIGHT_MODULE` to a Playwright ESM entry point with Chromium installed and run `npm run check:browser`. The automated checks use local fixtures. `node scripts/check-live.mjs` is a manual network smoke test with public landmarks. Run `node scripts/check-guidance.mjs` to request 12 public UK routes from your own service (set `SERVICE_URL`, ending in a slash, and `SERVICE_KEY`) and replay them locally at one fix per second. Add `--alternatives` for walking, cycling and driving options between public landmarks. Each route has its own deterministic error sequence so that an earlier arrival cannot change later trials. The table counts arrivals, arrivals more than 16 m plus the reported accuracy before the end, steps missing from the displayed directions and previews, returns to previously announced steps and off-route readings. Noise is the maximum simulated error in metres. This measures behaviour on synthetic tracks. Field accuracy still needs testing on real journeys. The offline cache revision is generated from local assets by `node scripts/offline.mjs` after changes. Run `npm run pack:standalone` for the independent routing, map, transit, footpath and itinerary packages.

## Guides

- **[Choosing a Fairness Strategy](./docs/choosing-a-fairness-strategy.md)** — when to use min_max vs min_total vs min_variance
- **[Self-Hosting a Routing Engine](./docs/self-hosting-a-routing-engine.md)** — run Valhalla, OSRM, or GraphHopper locally with Docker

## Companion Library

**geohash-kit** — spatial primitives (pointInPolygon, GeoJSON types, distance utilities) used internally by rendezvous-kit.

- npm: [`geohash-kit`](https://www.npmjs.com/package/geohash-kit)
- GitHub: [`forgesworn/geohash-kit`](https://github.com/forgesworn/geohash-kit)

## For AI Assistants

See [llms.txt](./llms.txt) for a concise API summary, or [llms-full.txt](./llms-full.txt) for the complete reference with examples.

## How the Pipeline Works

### Step 1: Parallel isochrone computation

`findRendezvous` computes a reachability polygon for each participant in parallel.
Every participant gets their own isochrone — a polygon representing everywhere they
can reach within `maxTimeMinutes` using the specified transport mode:

```typescript
// Internally, all N isochrones are fetched concurrently:
const isochrones = await Promise.all(
  participants.map(p => engine.computeIsochrone(p, mode, maxTimeMinutes))
)
```

This works identically for 2, 5, or 20 participants — each gets their own polygon.
The engine does the heavy lifting; rendezvous-kit just orchestrates the parallel calls.

### Step 2: N-polygon intersection

All isochrone polygons are intersected left-to-right using Sutherland–Hodgman clipping.
The result is the geographic area reachable by **every** participant within the time budget:

```typescript
import { intersectPolygonsAll } from 'rendezvous-kit/geo'

// Folds left-to-right: clip polygon 2 against 1, then clip 3 against that result, etc.
// Preserves disconnected components (e.g. two separate road corridors)
const components = intersectPolygonsAll(isochrones.map(iso => iso.polygon))
```

If the intersection is empty (participants too far apart), `findRendezvous` returns `[]`.

### Step 3: Venue search and scoring

Venues are searched within the intersection zone via Overpass API, then each venue is
scored using the chosen fairness strategy:

```typescript
const suggestions = await findRendezvous(engine, {
  participants: [alice, bob, carol],
  mode: 'drive',
  maxTimeMinutes: 90,
  venueTypes: ['cafe', 'restaurant'],
  fairness: 'min_max',   // minimise the worst individual travel time
  limit: 5,
})
// Each suggestion has: venue, travelTimes (per participant), fairnessScore
```

### When isochrones don't overlap

If the isochrones don't intersect, `findRendezvous` returns an empty array. Options:

1. **Increase `maxTimeMinutes`** — expand the reachability polygons
2. **Switch transport mode** — `'drive'` covers more ground than `'walk'`
3. **Use the `hull` strategy** — for nearby participants, the library automatically uses
   a convex hull of participant positions as the search region instead of isochrones.
   The final matrix must still satisfy every time limit.

If the intersection exists but contains no matching venues, the library falls back to
a synthetic "Meeting point" inside the largest intersecting piece.

## Switching Routing Engines

OSRM does not support isochrone computation. If you're using OSRM and need the full
pipeline, swap to an isochrone-capable engine:

```typescript
// Before: OSRM (route matrix only — no isochrones)
import { OsrmEngine } from 'rendezvous-kit/engines/osrm'
const engine = new OsrmEngine({ baseUrl: 'http://localhost:5000' })

// After: Valhalla (self-hosted, free, full isochrone support)
import { ValhallaEngine } from 'rendezvous-kit/engines/valhalla'
const engine = new ValhallaEngine({ baseUrl: 'http://localhost:8002' })

// Or: OpenRouteService (hosted API, requires free API key)
import { OpenRouteServiceEngine } from 'rendezvous-kit/engines/openrouteservice'
const engine = new OpenRouteServiceEngine({
  apiKey: process.env.ORS_API_KEY!,
  baseUrl: 'https://api.openrouteservice.org', // default
})

// Or: GraphHopper (self-hosted or hosted, API key optional for self-hosted)
import { GraphHopperEngine } from 'rendezvous-kit/engines/graphhopper'
const engine = new GraphHopperEngine({
  baseUrl: 'http://localhost:8989',
  apiKey: process.env.GRAPHHOPPER_KEY, // optional for self-hosted
})

// All engines implement the same RoutingEngine interface.
// The rest of your code stays identical:
const suggestions = await findRendezvous(engine, { participants, mode, ... })
```

For self-hosting guides (Docker one-liners for Valhalla, OSRM, GraphHopper), see
[Self-Hosting a Routing Engine](./docs/self-hosting-a-routing-engine.md).

## Architecture

rendezvous-kit's pipeline combines two kinds of spatial operations:

Routing engines supply isochrones, matrices and optional route geometry. Online adapters call the chosen HTTP API. The offline adapter calculates local estimates.

**Local geometry operations** (pure TypeScript, no dependencies): polygon intersection
(Sutherland–Hodgman), area calculation (shoelace), centroid computation, bounding boxes,
and convex hull (via `geohash-kit/coverage`). These run entirely in-process with no
network calls.

The only external dependency is `geohash-kit`, which provides the `convexHull` function
used by the hull-strategy fast path for nearby participants. All other polygon operations
(intersection, clipping, triangulation, area) are implemented in `rendezvous-kit/geo`.

```
Participants ──→ Engine.computeIsochrone() ──→ Polygon[]
                                                  │
                                    intersectPolygonsAll()  ← local geometry
                                                  │
                                          Intersection zone
                                                  │
                                    searchVenues() via Overpass API
                                                  │
                              Engine.computeRouteMatrix() ──→ travel times
                                                  │
                                         scoreVenues()  ← local fairness calc
                                                  │
                                        Ranked suggestions
```

## Troubleshooting

**`findRendezvous` returns an empty array**
There may be no overlap, or every candidate may have an unreachable or over-budget journey. Try increasing the time budget or switching to a faster transport mode.

**No venues found**
The chosen venue source returned no places in the shared area. This can happen in rural areas. The library returns a synthetic "Meeting point" within the shared area as a fallback. Try broader `venueTypes` or a larger `maxTimeMinutes`.

**`RangeError: findRendezvous requires at least 2 participants`**
You must pass at least 2 participants. Single-origin use cases don't need a meeting-point library — query the routing engine directly.

**Engine HTTP errors (e.g., `Valhalla isochrone error: 400`)**
Check that your engine base URL is correct and the service is running. For ORS, verify your API key is valid. For Valhalla/OSRM, ensure the server has routing tiles loaded for the region you're querying.

**OSRM: `Error: OSRM does not support isochrone computation`**
OSRM cannot generate isochrones. Use Valhalla, OpenRouteService, or GraphHopper instead. OSRM is supported only for route matrix computation.

## Part of the ForgeSworn Toolkit

[ForgeSworn](https://forgesworn.dev) builds open-source cryptographic identity, payments, and coordination tools for Nostr.

| Library | What it does |
|---------|-------------|
| [nsec-tree](https://github.com/forgesworn/nsec-tree) | Deterministic sub-identity derivation |
| [ring-sig](https://github.com/forgesworn/ring-sig) | SAG/LSAG ring signatures on secp256k1 |
| [range-proof](https://github.com/forgesworn/range-proof) | Pedersen commitment range proofs |
| [canary-kit](https://github.com/forgesworn/canary-kit) | Coercion-resistant spoken verification |
| [spoken-token](https://github.com/forgesworn/spoken-token) | Human-speakable verification tokens |
| [toll-booth](https://github.com/forgesworn/toll-booth) | L402 payment middleware |
| [geohash-kit](https://github.com/forgesworn/geohash-kit) | Geohash toolkit with polygon coverage |
| [nostr-attestations](https://github.com/forgesworn/nostr-attestations) | NIP-VA verifiable attestations |
| [dominion](https://github.com/forgesworn/dominion) | Epoch-based encrypted access control |
| [nostr-veil](https://github.com/forgesworn/nostr-veil) | Privacy-preserving Web of Trust |

## Licence

[MIT](https://github.com/forgesworn/rendezvous-kit/blob/main/LICENSE)

## Support

For issues and feature requests, see [GitHub Issues](https://github.com/forgesworn/rendezvous-kit/issues).

If you find rendezvous-kit useful, consider sending a tip:

- **Lightning:** `profusemeat89@walletofsatoshi.com`
- **Nostr zaps:** `npub1mgvlrnf5hm9yf0n5mf9nqmvarhvxkc6remu5ec3vf8r0txqkuk7su0e7q2`
