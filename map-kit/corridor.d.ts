/** Sorted unique XYZ [x,y] tiles along a latitude-first route, or null if over budget. */
export declare function routeTiles(
  path: readonly (readonly [number, number])[],
  zoom: number,
  margin?: 0 | 1,
  limit?: number,
): [number, number][] | null
