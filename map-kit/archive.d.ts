/** A caller-owned PMTiles implementation is required to open vector files. */
export interface Header {
  tileType: number
  maxZoom: number
  minLon: number
  maxLon: number
  minLat: number
  maxLat: number
}
export function openArea<T extends { getHeader(): Promise<Header> }, S>(
  file: Blob,
  tools: { PMTiles: new (source: S) => T; FileSource: new (file: File) => S },
): Promise<{ archive: T; header: Header }>
export function savedArea(): Promise<File | null>
export function saveArea(file: Blob): Promise<void>
export function forgetArea(): Promise<void>
