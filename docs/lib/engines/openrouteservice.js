import { requestSignal, normaliseMetric, validateHttpUrl, validateTimeout, safeJson, truncateBody } from '../validate.js';
const ORS_BASE = 'https://api.openrouteservice.org';
const MODE_MAP = {
    drive: 'driving-car',
    cycle: 'cycling-regular',
    walk: 'foot-walking',
    public_transit: 'driving-car', // ORS doesn't support public transit; fallback to driving
};
/**
 * OpenRouteService routing engine adapter.
 *
 * Requires an API key from https://openrouteservice.org/dev.
 * Supports isochrone computation and route matrices.
 * Note: ORS does not support `public_transit` mode — falls back to driving.
 *
 * @example
 * ```typescript
 * const engine = new OpenRouteServiceEngine({ apiKey: 'your-key' })
 * ```
 */
export class OpenRouteServiceEngine {
    name = 'OpenRouteService';
    apiKey;
    baseUrl;
    timeoutMs;
    constructor(options) {
        this.apiKey = options.apiKey;
        this.baseUrl = options.baseUrl
            ? validateHttpUrl(options.baseUrl, 'OpenRouteServiceEngine baseUrl')
            : ORS_BASE;
        this.timeoutMs = validateTimeout(options.timeoutMs, 'OpenRouteServiceEngine');
    }
    async computeIsochrone(origin, mode, timeMinutes, signal) {
        const profile = MODE_MAP[mode];
        const body = {
            locations: [[origin.lon, origin.lat]],
            range: [timeMinutes * 60],
            range_type: 'time',
        };
        const response = await fetch(`${this.baseUrl}/v2/isochrones/${profile}`, {
            method: 'POST',
            headers: {
                'Authorization': this.apiKey,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(body),
            signal: requestSignal(this.timeoutMs, signal),
        });
        if (!response.ok) {
            const text = await response.text().catch(() => '');
            throw new Error(`ORS isochrone API error ${response.status}: ${truncateBody(text)}`);
        }
        const data = await safeJson(response, 'ORS isochrone');
        if (!data.features?.length) {
            throw new Error('ORS returned no isochrone features');
        }
        return {
            origin,
            mode,
            timeMinutes,
            polygon: data.features[0].geometry,
        };
    }
    async computeRouteMatrix(origins, destinations, mode, signal) {
        const profile = MODE_MAP[mode];
        const allLocations = [...origins, ...destinations];
        const body = {
            locations: allLocations.map(p => [p.lon, p.lat]),
            sources: origins.map((_, i) => i),
            destinations: destinations.map((_, i) => i + origins.length),
            metrics: ['duration', 'distance'],
        };
        const response = await fetch(`${this.baseUrl}/v2/matrix/${profile}`, {
            method: 'POST',
            headers: {
                'Authorization': this.apiKey,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(body),
            signal: requestSignal(this.timeoutMs, signal),
        });
        if (!response.ok) {
            const text = await response.text().catch(() => '');
            throw new Error(`ORS matrix API error ${response.status}: ${truncateBody(text)}`);
        }
        const data = await safeJson(response, 'ORS matrix');
        const entries = [];
        for (let oi = 0; oi < origins.length; oi++) {
            for (let di = 0; di < destinations.length; di++) {
                const dur = data.durations?.[oi]?.[di];
                const dist = data.distances?.[oi]?.[di];
                entries.push({
                    originIndex: oi,
                    destinationIndex: di,
                    durationMinutes: normaliseMetric(dur, 60),
                    distanceKm: normaliseMetric(dist, 1000),
                });
            }
        }
        return { origins, destinations, entries };
    }
    async computeRoute(_origin, _destination, _mode, _signal) {
        throw new Error('computeRoute is not yet implemented for OpenRouteService');
    }
}
