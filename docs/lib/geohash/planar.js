// --- Point-in-polygon (ray-casting) ---
/**
 * Ray-casting algorithm: test whether a point [x, y] lies inside a polygon.
 * Polygon is an array of [x, y] vertices (closed automatically).
 */
export function pointInPolygon(point, polygon) {
    const [px, py] = point;
    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const [xi, yi] = polygon[i];
        const [xj, yj] = polygon[j];
        if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
            inside = !inside;
        }
    }
    return inside;
}
/** 2D cross product of vectors OA and OB where O is the origin. */
export function cross2D(o, a, b) {
    return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}
/**
 * Compute the convex hull of a set of `[x, y]` points using Andrew's
 * monotone chain algorithm. O(n log n).
 *
 * Returns the hull vertices in counter-clockwise winding order.
 * Handles edge cases: empty input, single point, two points, collinear
 * points, and duplicates (automatically deduplicated).
 */
export function convexHull(input) {
    // Deduplicate
    const seen = new Set();
    const points = [];
    for (const p of input) {
        const key = `${p[0]},${p[1]}`;
        if (!seen.has(key)) {
            seen.add(key);
            points.push(p);
        }
    }
    if (points.length <= 2)
        return points;
    // Sort by x then y
    points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    // Andrew's monotone chain — lower hull
    const lower = [];
    for (const p of points) {
        while (lower.length >= 2 && cross2D(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
            lower.pop();
        }
        lower.push(p);
    }
    // Upper hull
    const upper = [];
    for (let i = points.length - 1; i >= 0; i--) {
        const p = points[i];
        while (upper.length >= 2 && cross2D(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
            upper.pop();
        }
        upper.push(p);
    }
    // Remove last point of each half because it's repeated
    lower.pop();
    upper.pop();
    return [...lower, ...upper];
}
