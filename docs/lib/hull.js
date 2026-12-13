import { convexHull } from './geohash/geometry.js';
import { unwrapLongitude } from './geohash/geodesy.js';
import { circleToPolygon, polygonArea } from './geo.js';
import { SPEED_KMH } from './speeds.js';
export { SPEED_KMH } from './speeds.js';
const EARTH_RADIUS_KM = 6371.0088;
const DEG_TO_RAD = Math.PI / 180;
/**
 * Expand a convex hull outward by a distance in kilometres.
 * Each vertex is pushed radially away from the centroid.
 */
export function bufferHull(hull, distanceKm) {
    if (hull.length === 0 || distanceKm === 0)
        return hull.map((p) => [...p]);
    // Compute centroid
    let cx = 0, cy = 0;
    for (const [x, y] of hull) {
        cx += x;
        cy += y;
    }
    cx /= hull.length;
    cy /= hull.length;
    return hull.map(([x, y]) => {
        const dx = x - cx;
        const dy = y - cy;
        const dist = Math.hypot(dx, dy);
        if (dist === 0)
            return [x, y];
        // Convert km offset to approximate degrees
        const latRad = cy * DEG_TO_RAD;
        const kmPerDegLon = (Math.PI / 180) * EARTH_RADIUS_KM * Math.cos(latRad);
        const kmPerDegLat = (Math.PI / 180) * EARTH_RADIUS_KM;
        const bearing = Math.atan2(dx * kmPerDegLon, dy * kmPerDegLat);
        const offsetLon = (distanceKm * Math.sin(bearing)) / kmPerDegLon;
        const offsetLat = (distanceKm * Math.cos(bearing)) / kmPerDegLat;
        return [x + offsetLon, y + offsetLat];
    });
}
/** Compute the maximum pairwise distance in km between [lon, lat] points. */
function maxPairwiseDistanceKm(points) {
    let maxDist = 0;
    for (let i = 0; i < points.length; i++) {
        for (let j = i + 1; j < points.length; j++) {
            const dLon = (points[j][0] - points[i][0]) * DEG_TO_RAD;
            const dLat = (points[j][1] - points[i][1]) * DEG_TO_RAD;
            const lat1 = points[i][1] * DEG_TO_RAD;
            const lat2 = points[j][1] * DEG_TO_RAD;
            const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
            const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
            const dist = EARTH_RADIUS_KM * c;
            if (dist > maxDist)
                maxDist = dist;
        }
    }
    return maxDist;
}
/**
 * Decide whether to use hull or isochrone strategy based on
 * participant spread relative to travel budget.
 */
export function chooseStrategy(participants, mode, maxTimeMinutes, speedsKmh = SPEED_KMH) {
    const points = participants.map((p) => [
        unwrapLongitude(p.lon, participants[0].lon),
        p.lat,
    ]);
    const hull = convexHull(points);
    // Max theoretical travel radius
    const speedKmH = speedsKmh[mode];
    const radiusKm = speedKmH * (maxTimeMinutes / 60);
    // For degenerate hulls (< 3 points), compare max pairwise distance to travel radius
    if (hull.length < 3) {
        const maxDistKm = maxPairwiseDistanceKm(hull);
        return maxDistKm < radiusKm ? 'hull' : 'isochrone';
    }
    // Hull area in m² (polygonArea uses Shoelace with flat-Earth projection)
    const hullPoly = {
        type: 'Polygon',
        coordinates: [[...hull, hull[0]]],
    };
    const hullAreaM2 = polygonArea(hullPoly);
    const maxAreaM2 = Math.PI * (radiusKm * 1000) ** 2;
    // If hull area is less than 50% of max theoretical area, hull path is efficient
    const threshold = 0.5;
    return hullAreaM2 < maxAreaM2 * threshold ? 'hull' : 'isochrone';
}
/**
 * Compute a buffered convex hull from participant locations.
 * Buffer distance derived from transport mode and time budget.
 */
export function computeSearchHull(participants, mode, maxTimeMinutes, speedsKmh = SPEED_KMH) {
    const points = participants.map((p) => [
        unwrapLongitude(p.lon, participants[0].lon),
        p.lat,
    ]);
    const hull = convexHull(points);
    // Buffer should be a small margin beyond the hull, not the full travel radius.
    // The meeting point is inside the hull; the buffer catches nearby venues just outside.
    const hullDiameterKm = maxPairwiseDistanceKm(hull.length >= 2 ? hull : points);
    const travelRadiusKm = speedsKmh[mode] * (maxTimeMinutes / 60);
    // Radially extending two endpoints makes a longer line. Take the hull
    // of small discs so coincident and collinear positions have area too.
    const bufferKm = Math.min(hullDiameterKm || travelRadiusKm, travelRadiusKm) * 0.3;
    const outline = hull.flatMap((point) => circleToPolygon(point, bufferKm * 1000, 32).coordinates[0].slice(0, -1));
    return convexHull(outline);
}
