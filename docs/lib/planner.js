import { decode, distanceFromCoords } from './geohash/core.js';
import { SPEED_KMH } from './hull.js';
export function prepare(options) {
    const { participants, matrixBatchSize = 1000 } = options;
    options.signal?.throwIfAborted();
    if (participants.length < 2)
        throw new RangeError('findRendezvous requires at least 2 participants');
    if (participants.length > 100)
        throw new RangeError('findRendezvous supports at most 100 participants');
    if (!Number.isSafeInteger(matrixBatchSize) || matrixBatchSize < 1)
        throw new RangeError('Invalid matrixBatchSize');
    if (options.limit !== undefined && !Number.isFinite(options.limit))
        throw new RangeError('Invalid limit');
    if (options.strategy !== undefined && !['hull', 'isochrone', 'auto'].includes(options.strategy))
        throw new RangeError('Invalid strategy');
    if (options.fairness !== undefined && !['min_max', 'min_total', 'min_variance'].includes(options.fairness))
        throw new RangeError('Invalid fairness strategy');
    if (options.uncertainty !== undefined && !['centre', 'upper'].includes(options.uncertainty))
        throw new RangeError('Invalid uncertainty policy');
    if (options.arriveBy !== undefined && !Number.isFinite(options.arriveBy))
        throw new RangeError('Invalid arrival');
    for (const multiplier of Object.values(options.objectives ?? {})) {
        if (!Number.isFinite(multiplier) || multiplier < 0)
            throw new RangeError('Invalid objective');
    }
    const used = new Set();
    return participants.map((p, i) => {
        if (p.weight !== undefined && (!Number.isFinite(p.weight) || p.weight <= 0))
            throw new RangeError('Invalid participant weight');
        const mode = p.mode ?? options.mode;
        const minutes = p.maxTimeMinutes ?? options.maxTimeMinutes;
        if (!mode || !Object.hasOwn(SPEED_KMH, mode))
            throw new RangeError('Invalid transport mode');
        if (minutes === undefined || !Number.isFinite(minutes) || minutes <= 0)
            throw new RangeError('Invalid maxTimeMinutes');
        if (minutes > 1440)
            throw new RangeError('maxTimeMinutes exceeds 24-hour cap');
        const base = p.label ?? `participant_${i}`;
        let label = base;
        for (let n = 2; used.has(label); n++)
            label = base + ' (' + n + ')';
        used.add(label);
        let point, radiusKm = 0;
        if ('geohash' in p) {
            if (!p.geohash || p.geohash.length > 12)
                throw new RangeError('Invalid participant geohash');
            const { lat, lon, error } = decode(p.geohash);
            point = { lat, lon };
            radiusKm =
                Math.max(...[-1, 1].map((side) => distanceFromCoords(lat, lon, lat + side * error.lat, lon + error.lon))) / 1000;
        }
        else
            point = { lat: p.lat, lon: p.lon };
        if (!Number.isFinite(point.lat) || Math.abs(point.lat) > 90)
            throw new RangeError(`Invalid latitude for participant ${i}`);
        if (!Number.isFinite(point.lon) || Math.abs(point.lon) > 180)
            throw new RangeError(`Invalid longitude for participant ${i}`);
        return { point, mode, minutes, label, radiusKm };
    });
}
/** Weighted maximum, total or population standard deviation in minutes. */
export function computeFairnessScore(times, strategy, weights) {
    if (!times.length || times.some((t) => !Number.isFinite(t) || t < 0))
        throw new RangeError('Invalid travel times');
    if (weights && (weights.length !== times.length || weights.some((w) => !Number.isFinite(w) || w <= 0)))
        throw new RangeError('Invalid weights');
    let total = 0, sum = 0, longest = 0;
    for (let i = 0; i < times.length; i++) {
        const w = weights?.[i] ?? 1;
        total += times[i] * w;
        sum += w;
        longest = Math.max(longest, times[i] * w);
    }
    if (!Number.isFinite(total) || !Number.isFinite(sum))
        throw new RangeError('Fairness score overflow');
    switch (strategy) {
        case 'min_max':
            return longest;
        case 'min_total':
            return total;
        case 'min_variance': {
            const mean = total / sum;
            const deviation = Math.sqrt(times.reduce((n, t, i) => n + (weights?.[i] ?? 1) * (t - mean) ** 2, 0) / sum);
            if (!Number.isFinite(deviation))
                throw new RangeError('Fairness score overflow');
            return deviation;
        }
        default:
            throw new RangeError('Invalid fairness strategy');
    }
}
async function travelTimes(engine, people, venues, options) {
    const { matrixBatchSize: size = 1000, signal } = options;
    const groups = new Map();
    people.forEach(({ mode }, i) => {
        if (!groups.has(mode))
            groups.set(mode, []);
        groups.get(mode).push(i);
    });
    const durations = venues.map(() => Array(people.length).fill(-1));
    const distances = options.journeyDetails ? venues.map(() => Array(people.length).fill(NaN)) : null;
    for (const [mode, indices] of groups) {
        for (let start = 0; start < indices.length; start += size) {
            const rows = indices.slice(start, start + size);
            const origins = rows.map((i) => people[i].point);
            const width = Math.floor(size / rows.length);
            for (let j = 0; j < venues.length; j += width) {
                signal?.throwIfAborted();
                const targets = venues.slice(j, j + width).map(({ lat, lon }) => ({ lat, lon }));
                const matrix = await engine.computeRouteMatrix(origins, targets, mode, signal);
                signal?.throwIfAborted();
                for (const { originIndex: row, destinationIndex: col, durationMinutes, distanceKm, } of matrix.entries) {
                    if (Number.isInteger(row) && rows[row] !== undefined && Number.isInteger(col) && targets[col]) {
                        durations[j + col][rows[row]] = durationMinutes;
                        if (distances)
                            distances[j + col][rows[row]] = distanceKm;
                    }
                }
            }
        }
    }
    return { durations, distances };
}
/** Rank caller-supplied candidates without any venue lookup or isochrone request. */
export async function rankVenues(engine, venues, options) {
    return score(engine, venues, options, prepare(options));
}
export async function score(engine, venues, options, people) {
    const choices = await assess(engine, venues, options, people, true);
    return choices.slice(0, Math.max(1, Math.min(50, Math.round(options.limit ?? 5)))).map((a) => {
        const result = {
            venue: a.venue,
            travelTimes: a.travelTimes,
            fairnessScore: a.fairnessScore,
        };
        if (a.travelTimeRanges)
            result.travelTimeRanges = a.travelTimeRanges;
        if (a.departures)
            result.departures = a.departures;
        if (options.objectives)
            result.score = a.score;
        return result;
    });
}
function summary(names, times, limits) {
    const extra = [];
    let longest = 0, total = 0;
    for (let i = 0; i < names.length; i++) {
        const delta = times[i] - limits[i];
        if (delta > 0)
            extra.push([names[i], Math.ceil(delta)]);
        longest = Math.max(longest, times[i]);
        total += times[i];
    }
    return {
        longest,
        total,
        requiredLimit: Math.ceil(longest),
        extraMinutes: Object.fromEntries(extra),
        feasible: !extra.length,
    };
}
function compare(a, b) {
    // Infeasible venues follow feasible ones. Minimise the group's largest
    // concession first, then the sum of extra minutes, then the selected objective.
    if (!a.feasible || !b.feasible) {
        const x = Object.values(a.extraMinutes), y = Object.values(b.extraMinutes);
        const diff = Math.max(0, ...x) - Math.max(0, ...y) || x.reduce((n, t) => n + t, 0) - y.reduce((n, t) => n + t, 0);
        if (diff)
            return diff;
    }
    return a.score - b.score;
}
/** Explain a recorded matrix without further routing requests. Missing journeys are excluded. */
export function compareJourneys(records, budgets, strategy = 'min_max', weights) {
    const names = Object.keys(budgets);
    const limits = Object.values(budgets);
    if (!names.length || limits.some((n) => !Number.isFinite(n) || n <= 0))
        throw new RangeError('Invalid time limits');
    return records
        .flatMap(({ venue, travelTimes }) => {
        const times = names.map((name) => (Object.hasOwn(travelTimes, name) ? travelTimes[name] : NaN));
        if (times.some((t) => !Number.isFinite(t) || t < 0))
            return [];
        const score = computeFairnessScore(times, strategy, weights && names.map((n) => (Object.hasOwn(weights, n) ? weights[n] : 1)));
        return [{ venue, travelTimes, score, fairnessScore: score, ...summary(names, times, limits) }];
    })
        .sort(compare);
}
/** Explain all reachable shortlisted venues, including those that need more minutes. */
export async function assessVenues(engine, venues, options) {
    return assess(engine, venues, options, prepare(options));
}
async function assess(engine, all, options, people, feasibleOnly = false) {
    const { arriveBy, objectives, signal } = options;
    const venues = all.filter(({ lat, lon, opensAt, closesAt, facilities }) => {
        if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lon) || Math.abs(lon) > 180)
            throw new RangeError('Invalid venue coordinates');
        if (arriveBy !== undefined) {
            if ((opensAt !== undefined && !Number.isFinite(opensAt)) ||
                (closesAt !== undefined && !Number.isFinite(closesAt)) ||
                (opensAt ?? -Infinity) >= (closesAt ?? Infinity))
                throw new RangeError('Invalid opening interval');
            if (arriveBy < (opensAt ?? -Infinity) || arriveBy >= (closesAt ?? Infinity))
                return false;
        }
        return options.participants.every((p) => !p.requires || p.requires.every((f) => facilities?.includes(f)));
    });
    const { durations, distances } = await travelTimes(engine, people, venues, options);
    const speeds = engine.speedsKmh ?? SPEED_KMH;
    const names = people.map((p) => p.label);
    const limits = people.map((p) => p.minutes);
    const weights = options.participants.map((p) => p.weight ?? 1);
    const margins = people.map((p) => (p.radiusKm * 60) / speeds[p.mode]);
    const assessments = [];
    candidates: for (const [index, times] of durations.entries()) {
        if (times.some((t) => !Number.isFinite(t) || t < 0))
            continue;
        // Most callers only want feasible venues. Skip long journeys before
        // allocating ranges and totals unless a timetable can shorten them.
        if (feasibleOnly && !options.journeyDetails && times.some((t, i) => t > limits[i]))
            continue;
        const venue = venues[index];
        let cost = 0, carbonGrams = 0;
        const ranges = [];
        const scores = [];
        for (const [i, { mode, label }] of people.entries()) {
            signal?.throwIfAborted();
            const detail = options.journeyDetails
                ? await options.journeyDetails({
                    participant: i,
                    venue,
                    mode,
                    durationMinutes: times[i],
                    distanceKm: distances[index][i],
                    arriveBy,
                    signal,
                })
                : undefined;
            signal?.throwIfAborted();
            if (detail === null)
                continue candidates;
            for (const metric of [detail?.durationMinutes, detail?.cost, detail?.carbonGrams])
                if (metric !== undefined && (!Number.isFinite(metric) || metric < 0))
                    throw new RangeError('Invalid journey metric');
            times[i] = detail?.durationMinutes ?? times[i];
            cost = detail?.cost === undefined || cost === undefined ? undefined : cost + detail.cost;
            carbonGrams =
                detail?.carbonGrams === undefined || carbonGrams === undefined
                    ? undefined
                    : carbonGrams + detail.carbonGrams;
            let time = times[i];
            if (margins[i]) {
                const range = {
                    minMinutes: Math.max(0, Math.floor((time - margins[i]) * 10) / 10),
                    maxMinutes: Math.ceil((time + margins[i]) * 10) / 10,
                };
                ranges.push([label, range]);
                if (options.uncertainty === 'upper')
                    time = range.maxMinutes;
            }
            scores.push(time);
        }
        if ((objectives?.cost && cost === undefined) || (objectives?.carbonGrams && carbonGrams === undefined))
            throw new RangeError('Missing journey metric for objective');
        if (feasibleOnly && scores.some((t, i) => t > limits[i]))
            continue;
        const fairnessScore = computeFairnessScore(scores, options.fairness ?? 'min_max', weights);
        const score = fairnessScore +
            (cost ?? 0) * (objectives?.cost ?? 0) +
            (carbonGrams ?? 0) * (objectives?.carbonGrams ?? 0);
        if (!Number.isFinite(score))
            throw new RangeError('Combined score overflow');
        assessments.push({
            venue,
            travelTimes: Object.fromEntries(names.map((n, i) => [n, Math.round(times[i] * 10) / 10])),
            ...(ranges.length ? { travelTimeRanges: Object.fromEntries(ranges) } : {}),
            ...(arriveBy !== undefined
                ? { departures: Object.fromEntries(names.map((n, i) => [n, arriveBy - scores[i]])) }
                : {}),
            ...summary(names, scores, limits),
            score,
            fairnessScore,
            cost,
            carbonGrams,
        });
    }
    return assessments.sort(compare);
}
