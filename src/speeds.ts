import type { TransportMode } from './types.js'
/** Approximate average speeds by transport mode (km/h). */
export const SPEED_KMH: Record<TransportMode, number> = {
  drive: 50,
  cycle: 15,
  walk: 5,
  public_transit: 30,
}
