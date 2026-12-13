// geohash-kit/coverage — polygon-to-geohash coverage, GeoJSON, convex hull
import { bounds as geohashBounds, children as geohashChildren } from './core.js';
import { regions } from './regions.js';
import { subdivide } from './subdivision.js';
import { validateGeohash } from './base32.js';
import { pointInPolygon, convexHull } from './planar.js';
export { pointInPolygon, convexHull } from './planar.js';
/**
 * Test whether all four corners of bounds lie inside the polygon.
 */
export function boundsFullyInsidePolygon(bounds, polygon) {
    const corners = [
        [bounds.minLon, bounds.minLat],
        [bounds.maxLon, bounds.minLat],
        [bounds.maxLon, bounds.maxLat],
        [bounds.minLon, bounds.maxLat],
    ];
    if (!corners.every((c) => pointInPolygon(c, polygon)))
        return false;
    // For concave polygons, all corners can be inside while the polygon edge
    // cuts through the cell. If any polygon edge intersects a cell edge, the
    // cell is not fully inside.
    const boundsEdges = [
        [corners[0], corners[1]],
        [corners[1], corners[2]],
        [corners[2], corners[3]],
        [corners[3], corners[0]],
    ];
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        for (const be of boundsEdges) {
            if (segmentsIntersect(be[0], be[1], polygon[j], polygon[i]))
                return false;
        }
    }
    return true;
}
/**
 * Test whether a bounds rectangle overlaps a polygon at all.
 * Checks: (1) any bounds corner inside polygon, (2) any polygon vertex inside bounds,
 * (3) any edge intersection.
 */
export function boundsOverlapsPolygon(bounds, polygon) {
    const corners = [
        [bounds.minLon, bounds.minLat],
        [bounds.maxLon, bounds.minLat],
        [bounds.maxLon, bounds.maxLat],
        [bounds.minLon, bounds.maxLat],
    ];
    // Any bounds corner inside polygon?
    if (corners.some((c) => pointInPolygon(c, polygon)))
        return true;
    // Any polygon vertex inside bounds?
    for (const [px, py] of polygon) {
        if (px >= bounds.minLon && px <= bounds.maxLon && py >= bounds.minLat && py <= bounds.maxLat) {
            return true;
        }
    }
    // Check edge intersections between bounds edges and polygon edges
    const boundsEdges = [
        [corners[0], corners[1]],
        [corners[1], corners[2]],
        [corners[2], corners[3]],
        [corners[3], corners[0]],
    ];
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const polyEdge = [polygon[j], polygon[i]];
        for (const boundsEdge of boundsEdges) {
            if (segmentsIntersect(boundsEdge[0], boundsEdge[1], polyEdge[0], polyEdge[1])) {
                return true;
            }
        }
    }
    return false;
}
/** Test whether two line segments (a1->a2) and (b1->b2) intersect. */
function segmentsIntersect(a1, a2, b1, b2) {
    const d1 = cross(b1, b2, a1);
    const d2 = cross(b1, b2, a2);
    const d3 = cross(a1, a2, b1);
    const d4 = cross(a1, a2, b2);
    if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) &&
        ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
        return true;
    }
    if (d1 === 0 && onSegment(b1, b2, a1))
        return true;
    if (d2 === 0 && onSegment(b1, b2, a2))
        return true;
    if (d3 === 0 && onSegment(a1, a2, b1))
        return true;
    if (d4 === 0 && onSegment(a1, a2, b2))
        return true;
    return false;
}
function cross(a, b, c) {
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}
function onSegment(a, b, p) {
    return Math.min(a[0], b[0]) <= p[0] && p[0] <= Math.max(a[0], b[0]) &&
        Math.min(a[1], b[1]) <= p[1] && p[1] <= Math.max(a[1], b[1]);
}
// --- polygonToGeohashes — recursive subdivision ---
export { coverRadius } from './radius.js';
function classify(cell, polygons) {
    let result = 'outside';
    for (const { outer, holes, box } of polygons) {
        if (cell.maxLon < box.minLon || cell.minLon > box.maxLon ||
            cell.maxLat < box.minLat || cell.minLat > box.maxLat)
            continue;
        if (!boundsOverlapsPolygon(cell, outer) || holes.some(h => boundsFullyInsidePolygon(cell, h)))
            continue;
        if (boundsFullyInsidePolygon(cell, outer) && !holes.some(h => boundsOverlapsPolygon(cell, h)))
            return 'inside';
        result = 'uncertain';
    }
    return result;
}
/** Conservatively classify the entire cell. Boundary contact or partial overlap is uncertain. */
export function classifyContainment(hash, polygon, options = {}) {
    if (!hash.length)
        throw new RangeError('A non-empty geohash is required');
    return classify(geohashBounds(hash), regions(polygon, options));
}
/** Compact a polygon or union of polygons under a global cell budget, preserving holes.
 * Set antimeridian to 'wrap' to interpret long edges as dateline crossings.
 */
export function polygonToGeohashes(input, options = {}) {
    // Parse and validate options upfront (shared by single and multi paths)
    const { minPrecision: rawMin = 1, maxPrecision: rawMax = 9, maxCells = 500, mergeThreshold: rawThreshold = 1.0 } = options;
    if (!Number.isFinite(rawMin))
        throw new RangeError(`Invalid minPrecision: ${rawMin}`);
    if (!Number.isFinite(rawMax))
        throw new RangeError(`Invalid maxPrecision: ${rawMax}`);
    if (!Number.isFinite(maxCells) || maxCells < 1)
        throw new RangeError(`Invalid maxCells: ${maxCells}`);
    if (!Number.isFinite(rawThreshold))
        throw new RangeError(`Invalid mergeThreshold: ${rawThreshold}`);
    const minPrecision = Math.max(1, Math.min(9, Math.round(rawMin)));
    const maxPrecision = Math.max(minPrecision, Math.min(9, Math.round(rawMax)));
    const threshold = Math.max(0, Math.min(1, rawThreshold));
    const polygons = regions(input, options);
    return subdivide(cell => classify(cell, polygons), minPrecision, maxPrecision, Math.floor(maxCells), Math.round(24 + threshold * 8));
}
/**
 * Post-processing merge: bottom-up consolidation of sibling sets.
 * When at least `minSiblings` of 32 children of a parent are present,
 * replace them with the parent. With `minSiblings < 32` this trades a
 * tiny boundary overshoot for a significantly smaller result array.
 * Iterates from finest to coarsest so merges can cascade.
 */
function mergeCompleteSiblings(hashes, minPrecision, minSiblings = 30) {
    const set = new Set(hashes);
    let maxP = 0;
    for (const h of set) {
        if (h.length > maxP)
            maxP = h.length;
    }
    for (let p = maxP; p > minPrecision; p--) {
        const parentCounts = new Map();
        for (const h of set) {
            if (h.length === p) {
                const parent = h.slice(0, -1);
                parentCounts.set(parent, (parentCounts.get(parent) ?? 0) + 1);
            }
        }
        for (const [parent, count] of parentCounts) {
            if (count >= minSiblings) {
                // Near-complete or complete — replace children with parent
                for (const ch of geohashChildren(parent)) {
                    set.delete(ch);
                }
                set.add(parent);
            }
        }
    }
    return Array.from(set);
}
// --- geohashesToConvexHull — reconstruct editable polygon ---
/**
 * Compute a convex hull polygon from an array of geohash strings.
 * Collects all unique cell corners, then builds the hull using
 * Andrew's monotone chain algorithm.
 * Returns `[lon, lat][]`.
 *
 * **Antimeridian:** throws by default if the input hashes straddle ±180° longitude.
 * Set antimeridian to 'wrap' here and in polygonToGeohashes for dateline-crossing hulls.
 * Planar pointInPolygon still requires unwrapped longitudes.
 */
export function geohashesToConvexHull(hashes, options = {}) {
    if (hashes.length === 0)
        return [];
    // Collect unique corners from all geohash bounding boxes
    const seen = new Set();
    const points = [];
    for (const hash of hashes) {
        const b = geohashBounds(hash);
        const corners = [
            [b.minLon, b.minLat],
            [b.maxLon, b.minLat],
            [b.maxLon, b.maxLat],
            [b.minLon, b.maxLat],
        ];
        for (const c of corners) {
            const key = `${c[0]},${c[1]}`;
            if (!seen.has(key)) {
                seen.add(key);
                points.push(c);
            }
        }
    }
    if (points.length < 3)
        return points;
    // Guard: antimeridian-straddling hashes produce hulls that break planar geometry
    let min = Infinity, max = -Infinity;
    for (const [x] of points) {
        min = Math.min(min, x);
        max = Math.max(max, x);
    }
    if (max - min > 180) {
        if (options.antimeridian === 'wrap') {
            const shifted = points.map(([x, y]) => [x < 0 ? x + 360 : x, y]);
            const hull = convexHull(shifted);
            if (hull.some(([x]) => x - hull[0][0] > 180))
                throw new RangeError('Hull is wider than a hemisphere');
            return hull.map(([x, y]) => [x > 180 ? x - 360 : x, y]);
        }
        throw new Error('Geohashes straddle the antimeridian (±180° longitude). ' +
            'Split into separate sets and compute hulls independently.');
    }
    return convexHull(points);
}
/**
 * Remove redundant geohashes and merge sibling groups.
 * 1. Remove any geohash whose ancestor (shorter prefix) is already in the set.
 * 2. Merge sibling sets bottom-up — exact (all 32) by default, or
 *    near-complete (≥30/32) when `lossy: true`.
 */
export function deduplicateGeohashes(hashes, options = {}) {
    // Validate all input hashes
    for (const h of hashes)
        validateGeohash(h);
    // Step 1: remove children when ancestor is present
    const set = new Set(hashes);
    const filtered = Array.from(set).filter((h) => {
        for (let len = 1; len < h.length; len++) {
            if (set.has(h.slice(0, len)))
                return false;
        }
        return true;
    });
    // Step 2: merge sibling groups bottom-up
    const minSiblings = options.lossy ? 30 : 32;
    return mergeCompleteSiblings(filtered, 1, minSiblings).sort();
}
/**
 * Convert an array of geohash strings to a GeoJSON FeatureCollection
 * of polygon rectangles, suitable for rendering on a MapLibre map.
 */
export function geohashesToGeoJSON(hashes) {
    return {
        type: 'FeatureCollection',
        features: hashes.map((hash) => {
            const b = geohashBounds(hash);
            return {
                type: 'Feature',
                geometry: {
                    type: 'Polygon',
                    coordinates: [[
                            [b.minLon, b.minLat],
                            [b.maxLon, b.minLat],
                            [b.maxLon, b.maxLat],
                            [b.minLon, b.maxLat],
                            [b.minLon, b.minLat],
                        ]],
                },
                properties: { geohash: hash, precision: hash.length },
            };
        }),
    };
}
