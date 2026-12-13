/** Exact matches precede name prefixes, then word prefixes. Rank breaks ties. */
export interface NameSearchOptions<T> {
  /** 1 to 100, default 6. */
  limit?: number
  /** Lower ranks win. Non-finite ranks exclude a row. */
  rank?: (row: T, index: number) => number
}
/** Keep the source list immutable. Results are original zero-based row indices. */
export declare function createNameIndex<T>(
  rows: readonly T[],
  nameOf: (row: T) => string,
): (query: string, options?: NameSearchOptions<T>) => number[]

/** Fold a place name for case, accents, apostrophes and punctuation. */
export declare function foldName(text: string): string
