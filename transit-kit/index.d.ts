/** Coordinates in decimal degrees. */
export interface Pin {
  lat: number
  lon: number
}
/** Version 1 regional timetable. See README for the flat integer fields. */
export interface Timetable {
  version: 1
  days: readonly number[]
  stops: ReadonlyArray<readonly [number, number, string]>
  paths: ReadonlyArray<readonly [readonly number[], readonly number[]]>
  runs: ReadonlyArray<readonly [number, 'BUS' | 'TRAM', string, string, readonly number[], readonly number[]]>
}
/** Exactly one epoch time in milliseconds. */
export type Search = ({ leaveAt: number; arriveBy?: never } | { arriveBy: number; leaveAt?: never }) & {
  geometry?: boolean
}
/** Coordinates run from the boarding to the alighting stop, or between the estimated walk endpoints. */
export interface Stage {
  mode: 'WALK' | 'BUS' | 'TRAM'
  from: string
  to: string
  service?: string
  headsign?: string
  departure: number
  arrival: number
  coordinates: [number, number][]
  walk?: WalkDetails
}
/** Epoch millisecond times, with any early arrival included in requiredMinutes. */
export interface Journey {
  regional: true
  mappedWalks?: true
  departure: number
  arrival: number
  durationMinutes: number
  requiredMinutes: number
  legs: Stage[]
}
/** Network path including gaps at either end of a walk in metres. */
export interface WalkDetails {
  metres: number
  steps: boolean
  via: string[]
  gaps: [number, number]
}
/** Optional provider for distances and routes. Null excludes an unreachable link. */
export interface Footpaths {
  routes(
    pin: Pin,
    others: readonly Pin[],
    options: { limit: number; reverse: boolean; geometry: false },
  ): ({ metres: number } | null)[]
  routes(
    pin: Pin,
    others: readonly Pin[],
    options: { limit: number },
  ): ((WalkDetails & { coordinates: [number, number][] }) | null)[]
}
/** Build an in-memory search index over an immutable pack. */
export declare function createTimetable(
  data: Timetable,
  options?: { footpaths?: Footpaths },
): {
  /** Return up to three distinct service combinations ordered by arrival or departure. */
  journeys(from: Pin, to: Pin, options: Search): Journey[]
}
