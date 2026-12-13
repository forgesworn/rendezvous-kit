/** Fold a street label and expand common suffixes. */
export declare function streetKey(text: string): string
/** Numeric key for one house number with an optional single letter. */
export declare function houseCode(value: string): number | null
export interface StreetPin {
  name: string
  lat: number
  lon: number
  number?: string
}
export interface StreetOptions {
  /** Require an exact street and house number match. */
  number?: string
  /** Lower ranks win. Non-finite ranks exclude a pin. */
  rank?: (lat: number, lon: number) => number
  /** 1 to 100, default 6. */
  limit?: number
}
/** Search an uncompressed RVS1 pack. Keep its bytes immutable. */
export declare function streetSearch(
  bytes: Uint8Array,
): (text: string, options?: StreetOptions) => StreetPin[]
