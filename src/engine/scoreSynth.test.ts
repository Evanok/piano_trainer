import { describe, expect, it } from 'vitest'
import { DEFAULT_PLAYBACK_VOLUME, playbackGain } from './scoreSynth'

describe('playbackGain', () => {
  it('keeps the original level at the default position', () => {
    expect(playbackGain(DEFAULT_PLAYBACK_VOLUME)).toBe(1)
  })

  it('is silent at 0 and louder than the default at the top', () => {
    expect(playbackGain(0)).toBe(0)
    expect(playbackGain(100)).toBeGreaterThan(2)
  })

  it('rises monotonically and clamps out-of-range values', () => {
    expect(playbackGain(25)).toBeLessThan(playbackGain(50))
    expect(playbackGain(75)).toBeGreaterThan(playbackGain(50))
    expect(playbackGain(150)).toBe(playbackGain(100))
    expect(playbackGain(-10)).toBe(0)
  })
})
