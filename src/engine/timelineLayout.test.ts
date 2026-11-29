import { describe, expect, it } from 'vitest'
import { NOTE_PADDING_PX, computeTimelineLayout, type NaturalMeasure } from './timelineLayout'

// One 4/4 measure: note area 200px, the next note start 230px further
// (barline and padding), every note 12px of ink right of its tick.
function measure(noteStartX: number, times: number[], ink = { left: 0, right: 12 }): NaturalMeasure {
  return {
    duration: 1,
    noteStartX,
    noteAreaWidth: 200,
    noteEndX: 200,
    onsets: times.map((time, i) => ({ time, x: 10 + i * 40, ...ink })),
  }
}

function piece(count: number, times: number[]): NaturalMeasure[] {
  return Array.from({ length: count }, (_, i) => measure(i * 230, times))
}

describe('computeTimelineLayout', () => {
  it('gives each onset its ink plus the padding before the next one', () => {
    const layout = computeTimelineLayout(piece(3, [0, 0.25, 0.5, 0.75]))!
    for (const speed of layout.pixelsPerWhole) {
      expect(speed * 0.25).toBeGreaterThanOrEqual(12 + NOTE_PADDING_PX)
    }
  })

  it('takes the ink of an accidental in front of the next note into account', () => {
    const plain = computeTimelineLayout(piece(3, [0, 0.25, 0.5, 0.75]))!
    const withAccidentals = computeTimelineLayout(
      Array.from({ length: 3 }, (_, i) => measure(i * 230, [0, 0.25, 0.5, 0.75], { left: -10, right: 12 })),
    )!
    expect(withAccidentals.basePixelsPerWhole).toBeGreaterThan(plain.basePixelsPerWhole)
    // Downbeats leave room for the accidental after the note start.
    expect(withAccidentals.downbeatX).toBeGreaterThanOrEqual(10 + NOTE_PADDING_PX)
  })

  it('lets one dense measure go faster instead of stretching the whole piece', () => {
    const measures = piece(10, [0, 0.25, 0.5, 0.75])
    // One measure of 32nds.
    measures[4] = measure(4 * 230, Array.from({ length: 32 }, (_, i) => i / 32))
    const layout = computeTimelineLayout(measures)!
    expect(layout.pixelsPerWhole[4]).toBeGreaterThan(layout.basePixelsPerWhole * 3)
    for (const [index, speed] of layout.pixelsPerWhole.entries()) {
      if (index !== 4) {
        expect(speed).toBe(layout.basePixelsPerWhole)
      }
    }
  })

  it('keeps the last note of a measure clear of the barline and what opens the next one', () => {
    // A note on beat 3, then a key change: the next note start is 60px past the note end.
    const layout = computeTimelineLayout([measure(0, [0, 0.5]), measure(260, [0])])!
    const opening = 260 - 200
    expect(layout.pixelsPerWhole[0] * 0.5).toBeGreaterThanOrEqual(layout.downbeatX + 12 + NOTE_PADDING_PX + opening)
  })

  it('asks each measure to span its duration at its own speed, minus the overhead after its note area', () => {
    const measures = piece(3, [0, 0.5])
    const layout = computeTimelineLayout(measures)!
    const overhead = 230 - 200
    for (let i = 0; i < 2; i += 1) {
      expect(layout.noteAreaWidths[i] + overhead).toBeCloseTo(measures[i].duration * layout.pixelsPerWhole[i])
    }
  })

  it('gives up on nothing to measure', () => {
    expect(computeTimelineLayout([])).toBeNull()
  })
})
