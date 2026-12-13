import { describe, it, expect, vi, afterEach } from 'vitest'
import { GuidanceCues, ValhallaEngine } from './routing.js'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('GuidanceCues', () => {
  const follow = (step: number, until: number) => ({ state: 'following' as const, step, until })
  const away = { state: 'away' as const, accuracy: 8 }
  it('issues progressively closer prompts once and handles jitter and a new trip', () => {
    const cues = new GuidanceCues('walk')
    const speak = (step: number, until: number) => cues.update(follow(step, until)).prompt
    expect(speak(0, 0)).toBe('now')
    expect(speak(1, 120)).toBe('advance')
    expect(speak(1, 100)).toBeNull()
    expect(speak(1, 24)).toBe('near')
    expect(speak(1, 42)).toBeNull()
    expect(speak(1, 23)).toBeNull()
    expect(speak(1, 4)).toBe('now')
    expect(speak(1, 4)).toBeNull()
    expect(speak(2, 2)).toBe('now')
    expect(cues.update({ state: 'uncertain' }).prompt).toBe('uncertain')
    expect(cues.update({ state: 'uncertain' }).prompt).toBeNull()
    expect(speak(2, 2)).toBe('now')
    expect(cues.update({ state: 'arrived' }).prompt).toBe('arrived')
    expect(cues.update({ state: 'arrived' }).prompt).toBeNull()
    cues.reset()
    expect(speak(2, 2)).toBe('now')
  })
  it('adapts warning distances by mode and rejects impossible inputs', () => {
    expect(new GuidanceCues('drive').update(follow(3, 140)).prompt).toBe('near')
    expect(new GuidanceCues('cycle').update(follow(3, 60)).prompt).toBe('near')
    expect(new GuidanceCues('cycle').update(follow(3, 11)).prompt).toBe('now')
    expect(() => new GuidanceCues('drive').update(follow(0, -1))).toThrow()
    expect(() => new GuidanceCues('walk').update({ ...away, accuracy: NaN })).toThrow()
  })
  it('requires sustained accurate off-route fixes and signals once per deviation', () => {
    const cues = new GuidanceCues('walk')
    expect(cues.update(away, 0)).toEqual({ prompt: 'away', deviation: false })
    expect(cues.update(away, 3999).deviation).toBe(false)
    expect(cues.update(away, 4000)).toEqual({ prompt: null, deviation: true })
    expect(cues.update(away, 9000).deviation).toBe(false)
    cues.update(follow(1, 20), 10000)
    expect(cues.update(away, 11000).deviation).toBe(false)
    expect(cues.update(away, 16000).deviation).toBe(true)
  })
  it('ignores poor fixes, stale samples and backwards clocks', () => {
    const cues = new GuidanceCues('drive')
    cues.update(away, 1000)
    cues.update({ ...away, accuracy: 31 }, 3000)
    expect(cues.update(away, 5200).deviation).toBe(false)
    expect(cues.update(away, 30000).deviation).toBe(false)
    expect(cues.update(away, 20000).deviation).toBe(false)
    cues.update({ state: 'uncertain' }, 24000)
    expect(cues.update(away, 25000).deviation).toBe(false)
    expect(cues.update(away, 29000).deviation).toBe(true)
  })
  it('uses an injected fetch for all Valhalla requests', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('unexpected default transport')))
    const transport = vi.fn().mockRejectedValue(new Error('direct'))
    const client = new ValhallaEngine({ baseUrl: 'https://example.test', fetch: transport })
    const p = { lat: 1, lon: 1 }
    await expect(client.computeRoute(p, p, 'walk')).rejects.toThrow('direct')
    await expect(client.computeRouteMatrix([p], [p], 'walk')).rejects.toThrow('direct')
    await expect(client.computeIsochrone(p, 'walk', 10)).rejects.toThrow('direct')
    expect(transport).toHaveBeenCalledTimes(3)
  })
})
