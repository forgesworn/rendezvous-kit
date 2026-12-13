/** Radius used by geohash distance and coverage functions. */
export const EARTH_RADIUS_M = 6_371_000; // Earth mean radius in metres
/** Haversine distance in metres between two coordinate pairs. */
export function distanceFromCoords(lat1, lon1, lat2, lon2) {
    if (!Number.isFinite(lat1) || !Number.isFinite(lon1) || !Number.isFinite(lat2) || !Number.isFinite(lon2)) {
        throw new RangeError('All coordinate arguments must be finite numbers');
    }
    const toRad = (deg) => (deg * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return EARTH_RADIUS_M * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}
/** Geographic midpoint between two coordinate pairs (spherical interpolation). */
export function midpointFromCoords(lat1, lon1, lat2, lon2) {
    if (!Number.isFinite(lat1) || !Number.isFinite(lon1) || !Number.isFinite(lat2) || !Number.isFinite(lon2)) {
        throw new RangeError('All coordinate arguments must be finite numbers');
    }
    const toRad = (deg) => (deg * Math.PI) / 180;
    const toDeg = (rad) => (rad * 180) / Math.PI;
    const φ1 = toRad(lat1);
    const λ1 = toRad(lon1);
    const φ2 = toRad(lat2);
    const λ2 = toRad(lon2);
    // Convert to Cartesian, average, convert back
    const x1 = Math.cos(φ1) * Math.cos(λ1);
    const y1 = Math.cos(φ1) * Math.sin(λ1);
    const z1 = Math.sin(φ1);
    const x2 = Math.cos(φ2) * Math.cos(λ2);
    const y2 = Math.cos(φ2) * Math.sin(λ2);
    const z2 = Math.sin(φ2);
    const x = (x1 + x2) / 2;
    const y = (y1 + y2) / 2;
    const z = (z1 + z2) / 2;
    const lon = toDeg(Math.atan2(y, x));
    const hyp = Math.sqrt(x * x + y * y);
    const lat = toDeg(Math.atan2(z, hyp));
    return { lat, lon };
}
/** Geographic centroid of N coordinate pairs (spherical vector mean). */
export function midpointFromCoordsMulti(points) {
    if (points.length === 0)
        throw new RangeError('Points array must not be empty');
    const toRad = (deg) => (deg * Math.PI) / 180;
    const toDeg = (rad) => (rad * 180) / Math.PI;
    let x = 0, y = 0, z = 0;
    for (const p of points) {
        if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon)) {
            throw new RangeError('All coordinate values must be finite numbers');
        }
        const φ = toRad(p.lat);
        const λ = toRad(p.lon);
        x += Math.cos(φ) * Math.cos(λ);
        y += Math.cos(φ) * Math.sin(λ);
        z += Math.sin(φ);
    }
    x /= points.length;
    y /= points.length;
    z /= points.length;
    const lon = toDeg(Math.atan2(y, x));
    const hyp = Math.sqrt(x * x + y * y);
    const lat = toDeg(Math.atan2(z, hyp));
    return { lat, lon };
}
// --- Geodesic utilities ---
const EARTH_RADIUS_METRES = 6_371_008.8;
/**
 * Compute the destination point given a start [lon, lat], distance in metres,
 * and bearing in degrees (0 = north, 90 = east). Uses the Haversine formula.
 */
export function getDestinationPoint(start, distanceMetres, bearingDeg) {
    if (!Number.isFinite(start[0]) || !Number.isFinite(start[1])) {
        throw new RangeError(`Invalid start coordinate: [${start[0]}, ${start[1]}]`);
    }
    if (!Number.isFinite(distanceMetres) || distanceMetres < 0) {
        throw new RangeError(`Invalid distance: ${distanceMetres}`);
    }
    if (!Number.isFinite(bearingDeg)) {
        throw new RangeError(`Invalid bearing: ${bearingDeg}`);
    }
    const toRad = (deg) => (deg * Math.PI) / 180;
    const toDeg = (rad) => (rad * 180) / Math.PI;
    const lat1 = toRad(start[1]);
    const lon1 = toRad(start[0]);
    const bearing = toRad(bearingDeg);
    const angularDist = distanceMetres / EARTH_RADIUS_METRES;
    const lat2 = Math.asin(Math.sin(lat1) * Math.cos(angularDist) + Math.cos(lat1) * Math.sin(angularDist) * Math.cos(bearing));
    const lon2 = lon1 +
        Math.atan2(Math.sin(bearing) * Math.sin(angularDist) * Math.cos(lat1), Math.cos(angularDist) - Math.sin(lat1) * Math.sin(lat2));
    return [toDeg(lon2), toDeg(lat2)];
}
/**
 * Approximate a circle on the Earth's surface as a GeoJSON Polygon.
 *
 * Uses the Haversine destination-point formula to project `segments` evenly
 * spaced points around the centre at the given radius. Returns a closed
 * GeoJSON Polygon (first coordinate === last coordinate per RFC 7946).
 *
 * @param centre  [lon, lat] of circle centre
 * @param radiusMetres  radius in metres
 * @param segments  number of polygon vertices (default 64)
 * @returns GeoJSON Polygon geometry
 */
export function circleToPolygon(centre, radiusMetres, segments = 64) {
    if (!Number.isFinite(centre[0]) || !Number.isFinite(centre[1])) {
        throw new RangeError(`Invalid centre coordinate: [${centre[0]}, ${centre[1]}]`);
    }
    if (!Number.isFinite(radiusMetres) || radiusMetres <= 0) {
        throw new RangeError(`Invalid radius: ${radiusMetres}`);
    }
    if (!Number.isFinite(segments) || segments < 3) {
        throw new RangeError(`Invalid segments: ${segments} (minimum 3)`);
    }
    const coords = [];
    for (let i = 0; i < segments; i++) {
        const bearingDeg = (360 * i) / segments;
        coords.push(getDestinationPoint(centre, radiusMetres, bearingDeg));
    }
    // Close the ring per RFC 7946
    coords.push(coords[0]);
    return { type: 'Polygon', coordinates: [coords] };
}
const rad = Math.PI / 180;
/** Choose the copy of a longitude closest to the reference meridian. */
export function unwrapLongitude(lon, reference = 0) {
    if (!Number.isFinite(lon) || !Number.isFinite(reference))
        throw new RangeError('Invalid longitude');
    if (Math.abs(lon - reference) <= 180)
        return lon;
    return lon + 360 * Math.round((reference - lon) / 360);
}
function check([x, y]) {
    if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(y) > 90)
        throw new RangeError('Invalid coordinate');
}
/** Initial great circle bearing in degrees clockwise from north. Points use [lon,lat]. */
export function initialBearing(from, to) {
    check(from);
    check(to);
    const lat = from[1] * rad, end = to[1] * rad, dx = (to[0] - from[0]) * rad;
    const angle = Math.atan2(Math.sin(dx) * Math.cos(end), Math.cos(lat) * Math.sin(end) - Math.sin(lat) * Math.cos(end) * Math.cos(dx));
    return (angle / rad + 360) % 360;
}
function eastScale(origin) {
    check(origin);
    if (Math.abs(origin[1]) === 90)
        throw new RangeError('Local projection is undefined at the poles');
    return rad * EARTH_RADIUS_M * Math.cos(origin[1] * rad);
}
/** Local equirectangular projection in metres east and north. Intended for small regions. */
export function project(origin, point) {
    check(point);
    return [
        (unwrapLongitude(point[0], origin[0]) - origin[0]) * eastScale(origin),
        (point[1] - origin[1]) * rad * EARTH_RADIUS_M,
    ];
}
/** Invert a local projection and canonicalise longitude to [-180,180]. */
export function unproject(origin, metres) {
    const point = [
        unwrapLongitude(origin[0] + metres[0] / eastScale(origin)),
        origin[1] + metres[1] / (rad * EARTH_RADIUS_M),
    ];
    check(point);
    return point;
}
