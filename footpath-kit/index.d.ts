/** Geographic coordinate in decimal degrees. */
export interface Pin {
  lat: number
  lon: number
}
/** Distance rounds up to the next metre and includes both access gaps. */
export interface Length {
  metres: number
}
/** Geometry in travel order, including the two off-network ends. */
export interface Path extends Length {
  coordinates: [number, number][]
  steps: boolean
  via: string[]
  gaps: [number, number]
}
/** Limit searches to 0–5000 metres. Reverse searches end at the shared pin. */
export interface Options {
  limit?: number
  reverse?: boolean
  geometry?: boolean
}
/** A path for each other pin, or null where no link could be established. */
export interface Footpaths {
  vertices: number
  arcs: number
  source: string
  /** Groups of longitude, latitude, longitude, latitude in 1e-5 degrees and a local name index. */
  nearby(coordinates: ReadonlyArray<readonly [number, number]>): { segments: Int32Array; names: string[] }
  routes(pin: Pin, others: readonly Pin[], options?: Options & { geometry?: true }): (Path | null)[]
  routes(pin: Pin, others: readonly Pin[], options: Options): (Length | null)[]
}
/** Open a decompressed FPK1 network. No network access or storage. */
export declare function openFootpaths(bytes: Uint8Array): Footpaths
