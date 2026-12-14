/** Minimum cost and point indices including start and end. */
export interface Order {
  order: number[]
  cost: number
}
/** Times in the supplied units. Each pair is a departure and arrival. */
export interface Schedule {
  start: number
  end: number
  duration: number
  legs: [number, number][]
}
/** Solve an asymmetric matrix with fixed endpoints. Null legs cannot be used. */
export declare function visitOrder(matrix: ReadonlyArray<readonly (number | null)[]>): Order | null
/** Assign stop times to a sequence of legs, optionally counting back from a deadline. */
export declare function schedule(
  travel: readonly number[],
  stays: readonly number[],
  arriveBy?: number,
): Schedule
