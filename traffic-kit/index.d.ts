/** A source with its own snapshot contract and freshness policy. */
export type TrafficSource = 'wales' | 'scotland'
/** A report matched to the route. Coordinates are WGS84 degrees. */
export interface TrafficAlert {
  /** Metres along the route to the nearest point. */
  metres: number
  /** Metres between the report and the route. */
  offset: number
  source: TrafficSource
  /** 'event' or 'works' for Wales; 'closure' or 'works' for Scotland. */
  kind: string
  title: string
  /** The publisher's times as text (Wales); empty for Scotland. */
  times: string
  /** Where on the street (Scotland). */
  detail?: string
  /** 'active' or 'planned' (Scotland). */
  status?: string
  /** When the restriction applies, in milliseconds (Scotland). */
  start?: number
  end?: number
  /** The report's centre. */
  lat: number
  lon: number
  /** The report's point nearest the route, [lat, lon]: its centre, or the nearest point on its own geometry. Pin it here. */
  at: [number, number]
  /** The works' own points, lines or rings (Scotland), when matched by them. */
  geometry?: [number, number][][]
}
/** A current report. Fields a source does not carry are absent. */
export interface TrafficReport {
  lat: number
  lon: number
  kind: string
  title: string
  /** The publisher's times as text (Wales only). */
  times?: string
  detail?: string
  status?: string
  start?: number
  end?: number
  /** Up to 16 parts and 128 points: each part a point, line or ring. */
  geometry?: [number, number][][]
}
export interface TrafficBulletin {
  source: TrafficSource
  asOf: number
  credit: string
  expires: number
  nextChange?: number
  /** A report without geometry is matched within this many metres of a route. */
  near: number
  /** A report's own geometry is matched within this many metres. */
  nearGeometry: number
  reports: TrafficReport[]
}
export interface TrafficMatch {
  source: TrafficSource
  asOf: number
  credit: string
  /** When the snapshot stops being usable. */
  expires: number
  /** The next start or end within the snapshot's life, if any. */
  nextChange?: number
  /** Reports current at the given time. */
  reports: number
  /** Matched reports in order along the route. Advisory only. */
  alerts: TrafficAlert[]
  /** Share of the route's length, 0 to 1, in the area the source covers. */
  coverage: number
}
export type TravelMode = 'drive' | 'walk' | 'cycle' | 'transit'
/** A baseline journey time. Ids are 1 to 64 UTF-16 units and unique. */
export interface Journey {
  id: string
  minutes: number
  mode: TravelMode
}
/** A reported delay to one journey, from `from` until `until` (milliseconds). */
export interface Delay {
  journey: string
  /** More than 0 and at most 600. */
  minutes: number
  source: 'official' | 'community'
  verified: boolean
  from: number
  until: number
  /** Up to 200 UTF-16 units, shown beside the adjusted time. */
  reason: string
}
export interface AdjustedJourney {
  id: string
  minutes: number
  baseline: number
  delay: number
  /** Whether a current delay applies; label the time as live. */
  live: boolean
  reason?: string
}
export interface AdjustedJourneys {
  /** The moment every time was judged at. */
  at: number
  /** In input order. */
  journeys: AdjustedJourney[]
  /** When a delay next starts or ends; recalculate then. */
  nextChange?: number
}
export interface Traffic {
  read(source: TrafficSource, snapshot: string | Uint8Array | object, now: number): TrafficBulletin
  /**
   * Journey times at `now`. Only verified, official, current delays to drives
   * apply; overlapping delays are not added, the largest applies.
   */
  adjust(input: { journeys: Journey[]; delays?: Delay[] } | string | Uint8Array, now: number): AdjustedJourneys
  match(
    source: TrafficSource,
    snapshot: string | Uint8Array | object,
    route: ReadonlyArray<readonly [number, number]>,
    now: number,
  ): TrafficMatch
}
/** Load the kit from the bytes of traffic.wasm. */
export declare function createTraffic(wasmBytes: BufferSource): Promise<Traffic>
