import { cellDimensions, children, bounds, distanceFromCoords, encode } from './core.js';
import { subdivide } from './subdivision.js';
// At a fixed longitude the spherical dot product is A sin(lat) + B cos(lat).
// Check its maximum on the meridian segment, including both endpoints.
function nearest(lat, lon, b) {
    const mid = (b.minLon + b.maxLon) / 2;
    const x = lon + 360 * Math.round((mid - lon) / 360);
    const delta = Math.max(b.minLon - x, 0, x - b.maxLon);
    if (!delta && lat >= b.minLat && lat <= b.maxLat)
        return 0;
    const rad = Math.PI / 180;
    const phi = Math.atan2(Math.sin(lat * rad), Math.cos(lat * rad) * Math.cos(delta * rad)) / rad;
    const distance = (y) => distanceFromCoords(lat, 0, y, delta);
    if (phi >= b.minLat && phi <= b.maxLat)
        return distance(phi);
    return Math.min(distance(b.minLat), distance(b.maxLat));
}
/** Cover a spherical disc, including the poles and dateline. Throws if the budget is infeasible. */
export function coverRadius(lat, lon, radiusMetres, options = {}) {
    const { minPrecision: min = 1, maxPrecision: max = 9, maxCells = 32, mode = 'cover' } = options;
    if (![min, max, maxCells].every(Number.isSafeInteger) || min < 1 || max > 12 || min > max || maxCells < 1) {
        throw new RangeError('Invalid radius coverage budget or precision');
    }
    if (!Number.isFinite(radiusMetres) || radiusMetres < 0 || mode !== 'cover')
        throw new RangeError('Invalid radius or mode');
    const centre = encode(lat, lon, max);
    if (radiusMetres === 0)
        return [centre];
    const halfEarth = Math.PI * 6371000;
    const opposite = lon < 0 ? lon + 180 : lon - 180;
    const classify = (b) => {
        if (nearest(lat, lon, b) > radiusMetres + 1e-6)
            return 'outside';
        // Distance to the farthest point follows from distance to the antipode.
        return halfEarth - nearest(-lat, opposite, b) <= radiusMetres ? 'inside' : 'uncertain';
    };
    const cover = new Set(subdivide(classify, min, max, maxCells, 32));
    // The next complete precision might exceed the budget. Refine individual
    // boundary cells by excess area saved per additional prefix, largest first.
    let pending = [...cover];
    while (pending.length) {
        const refinements = [];
        for (const hash of pending) {
            if (hash.length >= max || classify(bounds(hash)) !== 'uncertain')
                continue;
            const keep = children(hash).filter((h) => classify(bounds(h)) !== 'outside');
            if (!keep.length || keep.length === 32 || cover.size + keep.length - 1 > maxCells)
                continue;
            const { widthMetres, heightMetres } = cellDimensions(hash);
            const benefit = keep.length === 1 ? Infinity : ((32 - keep.length) * widthMetres * heightMetres) / (keep.length - 1);
            refinements.push({ hash, keep, benefit });
        }
        pending = [];
        for (const { hash, keep } of refinements.sort((a, b) => b.benefit - a.benefit)) {
            if (cover.size + keep.length - 1 > maxCells)
                continue;
            cover.delete(hash);
            for (const child of keep)
                cover.add(child);
            pending.push(...keep);
        }
    }
    return [...cover].sort();
}
