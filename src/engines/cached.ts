import type { Isochrone, RouteGeometry, RouteMatrix, RoutingEngine } from '../types.js'

/** Opt-in, per-instance LRU cache for successful requests. Nothing is persisted. */
export class CachedEngine implements RoutingEngine {
  private readonly entries = new Map<string, { expires: number; value: unknown }>()
  private generation = 0
  private readonly max: number
  private readonly ttl: number
  get name() {
    return this.engine.name
  }
  get offline() {
    return this.engine.offline
  }
  get speedsKmh() {
    return this.engine.speedsKmh
  }

  constructor(
    private readonly engine: RoutingEngine,
    options: { maxEntries?: number; ttlMs?: number } = {},
  ) {
    this.max = options.maxEntries ?? 32
    this.ttl = options.ttlMs ?? 60000
    if (!Number.isSafeInteger(this.max) || this.max < 1 || !Number.isFinite(this.ttl) || this.ttl <= 0) {
      throw new RangeError('Invalid cache size or lifetime')
    }
  }

  /** Discard cached coordinates and results. */
  clear(): void {
    this.generation++
    this.entries.clear()
  }

  private async cached<T>(
    operation: string,
    args: unknown[],
    signal: AbortSignal | undefined,
    run: () => Promise<T>,
  ): Promise<T> {
    signal?.throwIfAborted()
    const key = JSON.stringify([operation, ...args])
    const hit = this.entries.get(key)
    this.entries.delete(key)
    if (hit && hit.expires > Date.now()) {
      this.entries.set(key, hit)
      return structuredClone(hit.value) as T
    }
    const generation = this.generation
    const result = await run()
    signal?.throwIfAborted()
    if (generation !== this.generation) return result
    this.entries.set(key, { expires: Date.now() + this.ttl, value: structuredClone(result) })
    if (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value!)
    return result
  }

  /** Reuse a recent isochrone. */
  computeIsochrone(...args: Parameters<RoutingEngine['computeIsochrone']>): Promise<Isochrone> {
    return this.cached('area', args.slice(0, 3), args[3], () => this.engine.computeIsochrone(...args))
  }

  /** Reuse a recent matrix with the same point order. */
  computeRouteMatrix(...args: Parameters<RoutingEngine['computeRouteMatrix']>): Promise<RouteMatrix> {
    return this.cached('matrix', args.slice(0, 3), args[3], () => this.engine.computeRouteMatrix(...args))
  }

  /** Reuse a recent route. */
  computeRoute(...args: Parameters<RoutingEngine['computeRoute']>): Promise<RouteGeometry> {
    return this.cached('route', args.slice(0, 3), args[3], () => this.engine.computeRoute(...args))
  }
}
