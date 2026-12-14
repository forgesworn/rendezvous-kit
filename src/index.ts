// Types
export type {
  LatLon,
  Participant,
  VenueSearch,
  TravelTimeRange,
  GeoJSONPolygon,
  GeoJSONLineString,
  TransportMode,
  FairnessStrategy,
  VenueType,
  RoutingEngine,
  Isochrone,
  MatrixEntry,
  RouteMatrix,
  RouteLeg,
  RouteSign,
  LaneDirection,
  RouteLane,
  LaneJunction,
  RouteGeometry,
  Venue,
  PlanningOptions,
  RendezvousOptions,
  RendezvousSuggestion,
} from './types.js'

// Values
export { ManoeuvreType } from './types.js'

// Geometry
export {
  intersectPolygons,
  intersectPolygonsAll,
  boundingBox,
  containsPoint,
  interiorPoint,
  centroid,
  polygonArea,
  circleToPolygon,
  getDestinationPoint,
} from './geo.js'
export type { BBox, Coordinate } from './geo.js'

// Hull
export { SPEED_KMH, chooseStrategy, computeSearchHull, bufferHull } from './hull.js'

// Engines
export { OpenRouteServiceEngine } from './engines/openrouteservice.js'
export { ValhallaEngine, ValhallaError } from './engines/valhalla.js'
export { GraphHopperEngine } from './engines/graphhopper.js'
export { OsrmEngine } from './engines/osrm.js'

// Venues
export { searchVenues } from './venues.js'

// Rendezvous
export { findRendezvous, rankVenues, computeFairnessScore } from './rendezvous.js'
export { OfflineEngine } from './engines/offline.js'
export { CachedEngine } from './engines/cached.js'
export { assessVenues, compareJourneys } from './planner.js'
export type { VenueAssessment, JourneyDetails, JourneyContext } from './types.js'
export { GuidanceCues } from './guidance.js'
export type { GuidanceCue, GuidanceFix } from './guidance.js'
export { timetableQuery } from './engines/timetable.js'
export type { TimetableLeg, TimetableJourney } from './engines/timetable.js'
export { isLaneGuidance } from './lanes.js'
