/** Exact matches precede name prefixes, then word prefixes. Rank breaks ties. */
export interface NameSearchOptions<T> {
  /** 1 to 100, default 6. */
  limit?: number
  /** Lower ranks win. Non-finite ranks exclude a row. */
  rank?: (row: T, index: number) => number
}
/** A match in one original row, including the particular spelling that matched. */
export interface NameMatch {
  readonly index: number
  readonly name: string
  readonly exact: boolean
}
/** Search one directory by primary and alternative names. */
export interface NameSearch<T> {
  (query: string, options?: NameSearchOptions<T>): number[]
  /** As above, with the matched name and whether its folded text equals the query. */
  matches(query: string, options?: NameSearchOptions<T>): NameMatch[]
}
/** Keep the source list immutable. Results are original zero-based row indices. */
export declare function createNameIndex<T>(
  rows: readonly T[],
  nameOf: (row: T) => string,
  aliasesOf?: (row: T) => readonly string[] | undefined | null,
): NameSearch<T>

/** Fold a place name for case, accents, apostrophes and punctuation. */
export declare function foldName(text: string): string
