import { searchVenues } from './venues.js';
import { intersectPolygonsAll, polygonArea, boundingBox, containsPoint, interiorPoint } from './geo.js';
import { chooseStrategy, computeSearchHull, SPEED_KMH } from './hull.js';
import { prepare, score } from './planner.js';
export { rankVenues, computeFairnessScore } from './planner.js';
/** Find, route and rank meeting points. An offline engine never selects public venue services by default. */
export async function findRendezvous(engine, options) {
    const people = prepare(options);
    const { signal, venueSearch, overpassUrl, venueTypes = [] } = options;
    const points = people.map((p) => p.point);
    const speeds = engine.speedsKmh ?? SPEED_KMH;
    // In an explicitly requested mixed hull, use the shortest reach as
    // the buffer constraint, regardless of the order of participants.
    const { mode, minutes } = people.reduce((a, b) => speeds[a.mode] * a.minutes <= speeds[b.mode] * b.minutes ? a : b);
    const mixed = people.some((p) => p.mode !== mode || p.minutes !== minutes);
    const strategy = options.strategy && options.strategy !== 'auto'
        ? options.strategy
        : mixed
            ? 'isochrone'
            : chooseStrategy(points, mode, minutes, speeds);
    let components;
    let areas;
    if (strategy === 'hull') {
        const hull = computeSearchHull(points, mode, minutes, speeds);
        components = [{ type: 'Polygon', coordinates: [[...hull, hull[0]]] }];
        areas = components;
    }
    else {
        const isochrones = await Promise.all(people.map((p) => engine.computeIsochrone(p.point, p.mode, p.minutes, signal)));
        signal?.throwIfAborted();
        areas = isochrones.map((iso) => iso.polygon);
        components = intersectPolygonsAll(areas);
        if (!components.length)
            return [];
    }
    const region = components.length === 1 ? components[0] : envelopePolygon(components);
    let venues = [];
    if (venueSearch !== false && venueTypes.length) {
        if (venueSearch)
            venues = await venueSearch(region, venueTypes, signal);
        else if (!engine.offline || overpassUrl !== undefined) {
            venues = await searchVenues(region, venueTypes, overpassUrl, 200, signal);
        }
    }
    signal?.throwIfAborted();
    // The bounding box is only a query envelope. Check original holes and gaps too.
    venues = venues.filter((v) => areas.every((area) => containsPoint(area, v)));
    if (!venues.length) {
        const largest = components.reduce((a, b) => (polygonArea(b) > polygonArea(a) ? b : a));
        const centre = interiorPoint(largest);
        if (!areas.every((area) => containsPoint(area, centre)))
            return [];
        venues = [{ name: 'Meeting point', ...centre, venueType: 'centroid' }];
    }
    const ranked = await score(engine, venues, options, people);
    return ranked.map((s) => ({ ...s, metadata: { strategy } }));
}
function envelopePolygon(polygons) {
    let minLon = Infinity, minLat = Infinity;
    let maxLon = -Infinity, maxLat = -Infinity;
    for (const p of polygons) {
        const bb = boundingBox(p);
        if (bb.minLon < minLon)
            minLon = bb.minLon;
        if (bb.minLat < minLat)
            minLat = bb.minLat;
        if (bb.maxLon > maxLon)
            maxLon = bb.maxLon;
        if (bb.maxLat > maxLat)
            maxLat = bb.maxLat;
    }
    return {
        type: 'Polygon',
        coordinates: [
            [
                [minLon, minLat],
                [maxLon, minLat],
                [maxLon, maxLat],
                [minLon, maxLat],
                [minLon, minLat],
            ],
        ],
    };
}
