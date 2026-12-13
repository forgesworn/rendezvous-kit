/** Opt-in, per-instance LRU cache for successful requests. Nothing is persisted. */
export class CachedEngine {
    engine;
    entries = new Map();
    generation = 0;
    max;
    ttl;
    get name() {
        return this.engine.name;
    }
    get offline() {
        return this.engine.offline;
    }
    get speedsKmh() {
        return this.engine.speedsKmh;
    }
    constructor(engine, options = {}) {
        this.engine = engine;
        this.max = options.maxEntries ?? 32;
        this.ttl = options.ttlMs ?? 60000;
        if (!Number.isSafeInteger(this.max) || this.max < 1 || !Number.isFinite(this.ttl) || this.ttl <= 0) {
            throw new RangeError('Invalid cache size or lifetime');
        }
    }
    /** Discard cached coordinates and results. */
    clear() {
        this.generation++;
        this.entries.clear();
    }
    async cached(operation, args, signal, run) {
        signal?.throwIfAborted();
        const key = JSON.stringify([operation, ...args]);
        const hit = this.entries.get(key);
        this.entries.delete(key);
        if (hit && hit.expires > Date.now()) {
            this.entries.set(key, hit);
            return structuredClone(hit.value);
        }
        const generation = this.generation;
        const result = await run();
        signal?.throwIfAborted();
        if (generation !== this.generation)
            return result;
        this.entries.set(key, { expires: Date.now() + this.ttl, value: structuredClone(result) });
        if (this.entries.size > this.max)
            this.entries.delete(this.entries.keys().next().value);
        return result;
    }
    /** Reuse a recent isochrone. */
    computeIsochrone(...args) {
        return this.cached('area', args.slice(0, 3), args[3], () => this.engine.computeIsochrone(...args));
    }
    /** Reuse a recent matrix with the same point order. */
    computeRouteMatrix(...args) {
        return this.cached('matrix', args.slice(0, 3), args[3], () => this.engine.computeRouteMatrix(...args));
    }
    /** Reuse a recent route. */
    computeRoute(...args) {
        return this.cached('route', args.slice(0, 3), args[3], () => this.engine.computeRoute(...args));
    }
}
