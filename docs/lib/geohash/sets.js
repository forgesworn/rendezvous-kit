import { isValidGeohash } from './base32.js';
import { children, bounds } from './core.js';
import { deduplicateGeohashes } from './coverage.js';
import { EARTH_RADIUS_M } from './geodesy.js';
function valid(hash) {
    if (!isValidGeohash(hash) || hash.length > 12)
        throw new RangeError('Expected a 1–12 character geohash');
}
/** Surface area of a cell on the same sphere as coverRadius, in square metres. */
export function cellArea(hash) {
    valid(hash);
    const b = bounds(hash), rad = Math.PI / 180;
    return (EARTH_RADIUS_M ** 2 *
        (b.maxLon - b.minLon) *
        rad *
        2 *
        Math.cos(((b.maxLat + b.minLat) * rad) / 2) *
        Math.sin(((b.maxLat - b.minLat) * rad) / 2));
}
/** Exact union of prefix covers. A complete sibling set collapses to its parent. */
export function unionCells(a, b) {
    const all = [...a, ...b];
    all.forEach(valid);
    return deduplicateGeohashes(all);
}
/** Exact intersection by a linear sweep over two canonical prefix covers. */
export function intersectCells(a, b) {
    const left = unionCells(a, []), right = unionCells(b, []), result = [];
    let i = 0, j = 0;
    while (i < left.length && j < right.length) {
        const x = left[i], y = right[j];
        if (x.startsWith(y)) {
            result.push(x);
            i++;
        }
        else if (y.startsWith(x)) {
            result.push(y);
            j++;
        }
        else if (x < y)
            i++;
        else
            j++;
    }
    return result;
}
/** Exact difference A minus B. Only branches containing excluded descendants split. */
export function subtractCells(a, b) {
    const left = unionCells(a, []), right = unionCells(b, []), result = [];
    let j = 0;
    function visit(hash) {
        while (j < right.length && right[j] < hash && !hash.startsWith(right[j]))
            j++;
        if (j === right.length || (!hash.startsWith(right[j]) && !right[j].startsWith(hash)))
            result.push(hash);
        else if (!hash.startsWith(right[j]))
            children(hash).forEach(visit);
    }
    left.forEach(visit);
    return result;
}
