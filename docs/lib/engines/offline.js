import { distanceFromCoords } from '../geohash/core.js';
import { circleToPolygon } from '../geo.js';
import { SPEED_KMH } from '../hull.js';
/** Local straight-line estimates. Does not account for roads, barriers or timetables. */
export class OfflineEngine {
    name = 'Offline';
    offline = true;
    speedsKmh;
    constructor(options = {}) {
        this.speedsKmh = Object.freeze({ ...SPEED_KMH, ...options.speedsKmh });
        if (Object.values(this.speedsKmh).some((s) => !Number.isFinite(s) || s <= 0)) {
            throw new RangeError('Speeds must be positive and finite');
        }
    }
    measure(a, b, mode) {
        const distanceKm = distanceFromCoords(a.lat, a.lon, b.lat, b.lon) / 1000;
        return { distanceKm, durationMinutes: (distanceKm * 60) / this.speedsKmh[mode] };
    }
    /** Approximate the travel budget with a geodesic circle. */
    async computeIsochrone(origin, mode, timeMinutes, signal) {
        signal?.throwIfAborted();
        const metres = (this.speedsKmh[mode] * 1000 * timeMinutes) / 60;
        return { origin, mode, timeMinutes, polygon: circleToPolygon([origin.lon, origin.lat], metres) };
    }
    /** Estimate all travel times locally. */
    async computeRouteMatrix(origins, destinations, mode, signal) {
        signal?.throwIfAborted();
        const entries = origins.flatMap((a, originIndex) => destinations.map((b, destinationIndex) => ({
            originIndex,
            destinationIndex,
            ...this.measure(a, b, mode),
        })));
        return { origins, destinations, entries };
    }
    /** Return a direct line for visualisation, without navigation instructions. */
    async computeRoute(origin, destination, mode, signal) {
        signal?.throwIfAborted();
        return {
            origin,
            destination,
            mode,
            ...this.measure(origin, destination, mode),
            geometry: {
                type: 'LineString',
                coordinates: [
                    [origin.lon, origin.lat],
                    [destination.lon, destination.lat],
                ],
            },
        };
    }
}
