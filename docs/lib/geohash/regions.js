function readRing(input, wrap, hole) {
    const last = input.length - 1;
    const closed = last > 0 && input[0][0] === input[last][0] && input[0][1] === input[last][1];
    const n = input.length - Number(closed);
    if (!hole && n < 3)
        throw new RangeError('Polygon must have at least 3 vertices');
    const ring = [];
    for (let i = 0; i < n; i++) {
        const [lon, lat] = input[i];
        if (!Number.isFinite(lat) || Math.abs(lat) > 90)
            throw new RangeError('Invalid latitude in polygon');
        if (!Number.isFinite(lon) || Math.abs(lon) > 180)
            throw new RangeError('Invalid longitude in polygon');
        if (!wrap && Math.abs(lon - input[(i + 1) % n][0]) > 180) {
            throw new RangeError('Polygon crosses the antimeridian. Set antimeridian to wrap.');
        }
        const offset = wrap && i ? 360 * Math.round((ring[i - 1][0] - lon) / 360) : 0;
        ring.push([lon + offset, lat]);
    }
    if (wrap && n && Math.abs(ring[0][0] - ring[n - 1][0]) > 180) {
        throw new RangeError('Rings winding around a pole require an explicit split');
    }
    return ring;
}
function shift(ring, delta) {
    return delta === 0 ? ring : ring.map(([x, y]) => [x + delta, y]);
}
function region(rings, wrap) {
    if (!rings[0]?.length)
        throw new RangeError('GeoJSON Polygon has no outer ring');
    const outer = readRing(rings[0], wrap, false);
    let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
    for (const [x, y] of outer) {
        minLon = Math.min(minLon, x);
        minLat = Math.min(minLat, y);
        maxLon = Math.max(maxLon, x);
        maxLat = Math.max(maxLat, y);
    }
    const centre = (minLon + maxLon) / 2;
    const holes = rings
        .slice(1)
        .map((r) => readRing(r, wrap, true))
        .filter((h) => h.length >= 3)
        .map((h) => shift(h, wrap ? 360 * Math.round((centre - h[0][0]) / 360) : 0));
    // Test translated copies against ordinary cells. No artificial edges through a hole.
    const offsets = minLon < -180 ? [0, 360] : maxLon > 180 ? [-360, 0] : [0];
    return offsets.map((dx) => ({
        outer: shift(outer, dx),
        holes: holes.map((h) => shift(h, dx)),
        box: { minLat, maxLat, minLon: minLon + dx, maxLon: maxLon + dx },
    }));
}
export function regions(input, options) {
    const wrap = options.antimeridian === 'wrap';
    if (Array.isArray(input)) {
        if (input.length < 3)
            throw new RangeError('Polygon must have at least 3 vertices');
        return region([input], wrap);
    }
    if (input.type === 'Polygon')
        return region(input.coordinates, wrap);
    if (input.type === 'MultiPolygon')
        return input.coordinates.flatMap((r) => region(r, wrap));
    throw new RangeError('Unsupported input type');
}
