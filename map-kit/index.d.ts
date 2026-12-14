export interface Point {
  lat: number
  lon: number
}
export type Tile = [number, number]
export interface Bounds {
  west: number
  south: number
  east: number
  north: number
}
export function tileAt(lat: number, lon: number, z: number): Tile
export function createMapper(
  bytes: BufferSource,
): Promise<{ tileAt: typeof tileAt; projectFraction: typeof projectFraction }>
export function areaBounds(points: readonly Point[], metres?: number): Bounds
export function clipBox(bounds: Bounds): [number, number, number, number][]
export function near(a: Point, b: Point, metres: number): boolean
export function matchCities(
  rows: [string, string, number, number][],
  query: string,
): (Point & { name: string })[]
export function routeAt(path: [number, number][], t: number): [number, number]
/** Snapshot a latitude-first track with unwrapped longitude for repeated seeks. */
export function prepareRoute(path: readonly (readonly [number, number])[]): (t: number) => [number, number]
export function mapStyle(
  source: 'archive' | 'web',
  theme?: 'day' | 'night',
  glyphs?: string,
  url?: string,
): {
  version: 8
  glyphs: string
  sources: { base: { type: 'vector'; url: string } }
  layers: Record<string, unknown>[]
}
/** Closest point as a fraction of the segment from A to B. */
export function projectFraction(
  lat: number,
  lon: number,
  fromLat: number,
  fromLon: number,
  toLat: number,
  toLon: number,
): number
/** A local approximation on a short-segment road shape. */
export interface TrackPosition {
  index: number
  point: [number, number]
  metres: number
  remainingMetres: number
  offsetMetres: number
}
/** Snapshot and index latitude-first road coordinates with wrapped longitude. */
export function prepareTrack(path: readonly (readonly [number, number])[]): {
  readonly lengthMetres: number
  distanceAt(index: number): number
  /** Latitude and longitude at a distance in metres, clamped to the track. */
  pointAt(metres: number): [number, number]
  /** Optional progress and reported accuracy in metres help resolve ambiguous fixes. */
  locate(lat: number, lon: number, previousMetres?: number, accuracy?: number): TrackPosition
}
