/** Transport mode for routing calculations. */
export type TransportMode = 'drive' | 'cycle' | 'walk' | 'public_transit'

/** Fairness strategy for rendezvous scoring. */
export type FairnessStrategy = 'min_max' | 'min_total' | 'min_variance'

/** A point with coordinates and optional label. */
export interface LatLon {
  lat: number
  lon: number
  label?: string
}

/** GeoJSON Polygon geometry. */
export interface GeoJSONPolygon {
  type: 'Polygon'
  coordinates: number[][][]
}

/** GeoJSON LineString geometry. */
export interface GeoJSONLineString {
  type: 'LineString'
  coordinates: number[][]
}

/** Result of an isochrone computation. */
export interface Isochrone {
  origin: LatLon
  mode: TransportMode
  timeMinutes: number
  polygon: GeoJSONPolygon
}

/** A single cell in a route matrix. */
export interface MatrixEntry {
  originIndex: number
  destinationIndex: number
  durationMinutes: number
  distanceKm: number
}

/** Result of a route matrix computation. */
export interface RouteMatrix {
  origins: LatLon[]
  destinations: LatLon[]
  entries: MatrixEntry[]
}

/** Venue type for filtering. */
export type VenueType =
  | 'park'
  | 'cafe'
  | 'restaurant'
  | 'service_station'
  | 'library'
  | 'pub'
  | 'playground'
  | 'community_centre'
  | 'bar'
  | 'fast_food'
  | 'garden'
  | 'theatre'
  | 'arts_centre'
  | 'fitness_centre'
  | 'sports_centre'
  | 'escape_game'
  | 'swimming_pool'
  | string

/** A venue found within the rendezvous zone. */
export interface Venue {
  name: string
  lat: number
  lon: number
  venueType: VenueType
  osmId?: string
  /** Inclusive opening and exclusive closing time, in Unix minutes. */
  opensAt?: number
  closesAt?: number
  /** Capabilities confirmed by the venue data source. */
  facilities?: readonly string[]
}

/**
 * Common Valhalla manoeuvre type values.
 * See https://valhalla.github.io/valhalla/api/turn-by-turn/api-reference/
 */
export const ManoeuvreType = {
  kNone: 0,
  kStart: 1,
  kStartRight: 2,
  kStartLeft: 3,
  kDestination: 4,
  kDestinationRight: 5,
  kDestinationLeft: 6,
  kStraight: 8,
  kSlightRight: 9,
  kRight: 10,
  kSharpRight: 11,
  kUturnRight: 12,
  kUturnLeft: 13,
  kSharpLeft: 14,
  kLeft: 15,
  kSlightLeft: 16,
  kRampStraight: 17,
  kRampRight: 18,
  kRampLeft: 19,
  kExitRight: 20,
  kExitLeft: 21,
  kStayStraight: 22,
  kStayRight: 23,
  kStayLeft: 24,
  kMerge: 25,
  kRoundaboutEnter: 26,
  kRoundaboutExit: 27,
  kFerryEnter: 28,
  kFerryExit: 29,
  kTransit: 30,
  kTransitTransfer: 31,
  kTransitRemainOn: 32,
  kTransitConnectionStart: 33,
  kTransitConnectionTransfer: 34,
  kTransitConnectionDestination: 35,
  kPostTransitConnectionDestination: 36,
  kMergeRight: 37,
  kMergeLeft: 38,
} as const

/** Signposted text at a junction, in router order. */
export interface RouteSign {
  /** Identifiers on exit signs, such as 6A. */
  exitNumbers?: string[]
  /** Roads reached by taking this branch. */
  branches?: string[]
  /** Destinations shown on the signs. */
  towards?: string[]
  /** Names of exits or junctions. */
  names?: string[]
}

/** A single manoeuvre in a route. */
export interface RouteLeg {
  instruction: string
  distanceKm: number
  durationMinutes: number
  /** Valhalla manoeuvre type (0-38). See ManoeuvreType const. */
  type?: number
  /** One-based count of the exit to take at a roundabout. */
  roundaboutExit?: number
  /** Signposted roads, destinations and junction identifiers where available. */
  sign?: RouteSign
  /** Street names along this manoeuvre. */
  streetNames?: string[]
  /** Street names at the transition point (if different from streetNames). */
  beginStreetNames?: string[]
  /** Natural-language verbal instruction (more detailed than instruction). */
  verbalInstruction?: string
  /** Road is a toll road. */
  toll?: boolean
  /** Road is a motorway/highway. */
  highway?: boolean
  /** Manoeuvre involves a ferry. */
  ferry?: boolean
  /** Road surface is unpaved/rough. */
  rough?: boolean
  /** Manoeuvre passes through a gate. */
  gate?: boolean
  /** Compass bearing (degrees) entering the manoeuvre. */
  bearingBefore?: number
  /** Compass bearing (degrees) leaving the manoeuvre. */
  bearingAfter?: number
  /** Index into RouteGeometry.geometry.coordinates where this manoeuvre starts. */
  beginShapeIndex?: number
  /** Index into RouteGeometry.geometry.coordinates where this manoeuvre ends. */
  endShapeIndex?: number
}

/** Direction marked on a lane, viewed in the direction of travel. */
export type LaneDirection = 'sharp left' | 'left' | 'slight left' | 'straight'
  | 'slight right' | 'right' | 'sharp right' | 'uturn'

/** All known arrows on one lane, including other permitted movements. */
export interface RouteLane {
  /** Empty when the router supplies no arrow for a lane outside the route. */
  directions: LaneDirection[]
  /** Direction to follow here. Absent for lanes outside the route. */
  selected?: LaneDirection
  /** The router prefers this lane for the route ahead. */
  active: boolean
}

/** One approach to a junction. Lane order is always left to right. */
export interface LaneJunction {
  /** Zero-based index of the junction on the full route geometry. */
  index: number
  /** Lanes immediately before the junction. */
  lanes: RouteLane[]
}

/** Result of a single route computation. */
export interface RouteGeometry {
  origin: LatLon
  destination: LatLon
  mode: TransportMode
  durationMinutes: number
  distanceKm: number
  geometry: GeoJSONLineString
  legs?: RouteLeg[]
  /** Mapped approaches in travel order, including junctions between turns. */
  laneGuidance?: LaneJunction[]
}

/** Location disclosed for planning, with optional individual travel constraints. */
export type Participant = (LatLon | { geohash: string; label?: string }) & {
  mode?: TransportMode
  maxTimeMinutes?: number
  /** Positive relative travel weight. Defaults to one. */
  weight?: number
  /** Required facilities, such as step-free access. */
  requires?: readonly string[]
}

/** A caller-owned venue source. Results are checked against the actual search area. */
export type VenueSearch = (
  region: GeoJSONPolygon,
  types: VenueType[],
  signal?: AbortSignal,
) => Promise<Venue[]>

/** Estimated range from uncertainty in a disclosed geohash, in minutes. */
export interface TravelTimeRange {
  minMinutes: number
  maxMinutes: number
}

/** Optional timetable and impact data for one matrix entry. Null means unreachable. */
export type JourneyDetails = { durationMinutes?: number; cost?: number; carbonGrams?: number }

/** A caller-supplied schedule, fare or emissions lookup. Times are in minutes. */
export interface JourneyContext {
  participant: number
  venue: Venue
  mode: TransportMode
  durationMinutes: number
  distanceKm: number
  arriveBy?: number
  signal?: AbortSignal
}

/** Search and ranking options for individual or shared travel constraints. */
export interface PlanningOptions {
  participants: Participant[]
  mode?: TransportMode
  maxTimeMinutes?: number
  venueTypes?: VenueType[]
  /** Disable venue requests or supply a custom source. */
  venueSearch?: false | VenueSearch
  /** Use only this Overpass endpoint. */
  overpassUrl?: string
  /** Maximum origin–destination pairs per matrix request. */
  matrixBatchSize?: number
  signal?: AbortSignal
  fairness?: FairnessStrategy
  /** Use the upper end of the estimated geohash range for limits and scoring. */
  uncertainty?: 'centre' | 'upper'
  /** Target arrival time, in Unix minutes. */
  arriveBy?: number
  /** Additional minutes charged per currency unit or gram of CO2 equivalent. */
  objectives?: { cost?: number; carbonGrams?: number }
  /** Pass a local timetable or custom lookup. Null rules out this journey. */
  journeyDetails?: (context: JourneyContext) => JourneyDetails | null | Promise<JourneyDetails | null>
  limit?: number
  /** Pipeline strategy. 'auto' picks hull or isochrone based on participant spread. */
  strategy?: 'auto' | 'hull' | 'isochrone'
}

/**
 * Shared defaults and exact starts. Retains the original required fields
 * for callers that read them. Use PlanningOptions for more flexible inputs.
 */
export interface RendezvousOptions extends PlanningOptions {
  participants: LatLon[]
  mode: TransportMode
  maxTimeMinutes: number
  venueTypes: VenueType[]
}

/** A ranked rendezvous suggestion. */
export interface RendezvousSuggestion {
  venue: Venue
  travelTimes: Record<string, number>
  fairnessScore: number
  /** Combined objective when cost or emissions are requested. */
  score?: number
  /** Latest departure estimates for the requested arrival time, in Unix minutes. */
  departures?: Record<string, number>
  /** Straight-line estimates for participants who supplied a geohash. */
  travelTimeRanges?: Record<string, TravelTimeRange>
  /** Which pipeline strategy was used. */
  metadata?: { strategy: 'hull' | 'isochrone' }
}

/**
 * Engine-agnostic routing interface.
 * Implementations wrap specific routing APIs (Valhalla, OpenRouteService, etc.).
 */
export interface RoutingEngine {
  /** Human-readable engine name (e.g., "OpenRouteService", "Valhalla"). */
  readonly name: string
  /** Offline engines disable public venue lookup by default. */
  readonly offline?: boolean
  /** Nominal speeds used to estimate travel time uncertainty. */
  readonly speedsKmh?: Readonly<Record<TransportMode, number>>

  /** Compute an isochrone polygon from an origin. */
  computeIsochrone(
    origin: LatLon,
    mode: TransportMode,
    timeMinutes: number,
    signal?: AbortSignal,
  ): Promise<Isochrone>

  /** Compute a travel time/distance matrix between origins and destinations. */
  computeRouteMatrix(
    origins: LatLon[],
    destinations: LatLon[],
    mode: TransportMode,
    signal?: AbortSignal,
  ): Promise<RouteMatrix>

  /** Compute a route between two points, returning the polyline and optional turn-by-turn legs. */
  computeRoute(
    origin: LatLon,
    destination: LatLon,
    mode: TransportMode,
    signal?: AbortSignal,
  ): Promise<RouteGeometry>
}

/** Comparison of a routable, open venue against each participant's budget. */
export interface VenueAssessment extends RendezvousSuggestion {
  feasible: boolean
  longest: number
  total: number
  cost?: number
  carbonGrams?: number
  score: number
  /** Smallest whole-minute common budget for this candidate. */
  requiredLimit: number
  /** Extra whole minutes for just the participants whose limits are exceeded. */
  extraMinutes: Record<string, number>
}
