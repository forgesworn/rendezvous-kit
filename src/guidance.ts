/** A route match or location state. Distances and reported accuracy are in metres. */
export type GuidanceFix =
  | { state: 'following'; step: number; until: number }
  | { state: 'away'; accuracy: number }
  | { state: 'uncertain' | 'arrived' }

/** A one-shot prompt and a separate sustained off-route signal. Neither authorises network use. */
export interface GuidanceCue {
  prompt: 'advance' | 'near' | 'now' | 'away' | 'uncertain' | 'arrived' | null
  deviation: boolean
}

const thresholds = {
  walk: [30, 5],
  cycle: [80, 12],
  drive: [200, 30],
} as const

/**
 * Turn timing and deviation detection for one road journey. Contains no coordinates,
 * timers, audio or network calls. Create a fresh instance when changing routes.
 */
export class GuidanceCues {
  private readonly distances: readonly [number, number]
  private state?: GuidanceFix['state']
  private step = -1
  private phase = -1
  private firstAway?: number
  private latestAway = 0
  private reported = false

  constructor(mode: 'walk' | 'cycle' | 'drive') {
    if (!Object.hasOwn(thresholds, mode)) throw new RangeError('Unknown travel mode')
    this.distances = thresholds[mode]
  }

  /** Clear the current turn and any pending deviation. */
  reset(): void {
    this.state = undefined
    this.step = this.phase = -1
    this.firstAway = undefined
    this.reported = false
  }

  /** Consume one fix. Use consistent sample times in milliseconds, including during replays. */
  update(fix: GuidanceFix, timeMs = Date.now()): GuidanceCue {
    if (!Number.isFinite(timeMs)) throw new RangeError('Invalid sample time')
    if (fix.state === 'following') {
      if (!Number.isSafeInteger(fix.step) || fix.step < 0 || !Number.isFinite(fix.until) || fix.until < 0)
        throw new RangeError('Invalid manoeuvre')
    } else if (fix.state === 'away') {
      if (!Number.isFinite(fix.accuracy) || fix.accuracy < 0) throw new RangeError('Invalid accuracy')
    } else if (fix.state !== 'uncertain' && fix.state !== 'arrived') {
      throw new RangeError('Unknown guidance state')
    }

    const cue: GuidanceCue = { prompt: null, deviation: false }
    if (fix.state !== 'away') this.firstAway = undefined
    if (fix.state === 'following') {
      this.reported = false
      const [near, now] = this.distances
      const phase = fix.until <= now ? 2 : fix.until <= near ? 1 : 0
      if (this.state !== 'following' || this.step !== fix.step || phase > this.phase) {
        this.phase = phase
        this.step = fix.step
        cue.prompt = phase === 2 ? 'now' : phase === 1 ? 'near' : 'advance'
      }
    } else {
      if (this.state !== fix.state) cue.prompt = fix.state
      if (fix.state === 'away') {
        if (fix.accuracy > 30) this.firstAway = undefined
        else {
          if (this.firstAway === undefined || timeMs < this.latestAway || timeMs - this.latestAway > 12000)
            this.firstAway = timeMs
          this.latestAway = timeMs
          if (!this.reported && timeMs - this.firstAway >= 4000) {
            this.reported = true
            cue.deviation = true
          }
        }
      }
    }
    this.state = fix.state
    return cue
  }
}
