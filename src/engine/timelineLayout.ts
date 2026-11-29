/**
 * Time-proportional layout for the auto-scroll: the score is laid out so that
 * distance on the page is time. A fixed line sits on the screen, the score
 * slides under it, and every note crosses the line exactly when it is due.
 *
 * Engraving does not space notes that way (a half note takes barely more room
 * than an eighth), so the layout is computed here from what the notes
 * actually take: each onset's ink (noteheads, accidentals, dots, flags) plus
 * a small padding must fit before the next one. That gives each measure the
 * slowest speed (pixels per whole note) at which nothing in it collides.
 *
 * One speed for the whole piece would let its densest measure (one run of
 * 32nds) stretch every other measure by as much, which made ordinary
 * passages a screen wide. So the piece has a base speed, the one most of its
 * measures need (BASE_SPEED_PERCENTILE), and only a measure that needs more
 * goes faster. The scroll follows each measure from one downbeat to the
 * next, so notes are still on the line on time everywhere; the speed only
 * changes at the barlines of the denser measures.
 *
 * Pure: it only sees numbers measured off a first, ordinary layout
 * (`NaturalMeasure`), in VexFlow pixels (10 per OSMD unit, zoom excluded).
 */

export interface NaturalOnset {
  /** Whole notes from the start of the measure. */
  time: number
  /** The onset's tick context x, from the measure's note start. */
  x: number
  /** How far the onset's drawn notes reach left of `x` (zero or negative). */
  left: number
  /** How far they reach right of `x`. */
  right: number
}

export interface NaturalMeasure {
  /** Length of the measure in whole notes. */
  duration: number
  /** The measure's note start, absolute on the staffline. */
  noteStartX: number
  /** Width of the note area OSMD gave the measure (its minimum staff entries width). */
  noteAreaWidth: number
  /** Where the note area ends, from the note start. */
  noteEndX: number
  /** Onsets in time order, at least one. */
  onsets: NaturalOnset[]
}

export interface TimelineLayout {
  /** Pixels per whole note, per measure, same order as the input. */
  pixelsPerWhole: number[]
  /** The speed most measures use. */
  basePixelsPerWhole: number
  /** Where every downbeat sits, from its measure's note start. */
  downbeatX: number
  /** The note area width to give each measure, in pixels, same order as the input. */
  noteAreaWidths: number[]
}

/** Room kept between one onset's ink and the next one's, in VexFlow pixels. */
export const NOTE_PADDING_PX = 6
/** The share of measures that fit at the base speed. */
export const BASE_SPEED_PERCENTILE = 0.8

/** The slowest speed at which measure `index` fits, in pixels per whole note. */
function measureNeed(measures: readonly NaturalMeasure[], index: number, downbeatX: number): number {
  const measure = measures[index]
  const { onsets } = measure
  let speed = 0
  const need = (distance: number, time: number) => {
    if (time > 0 && distance > 0) {
      speed = Math.max(speed, distance / time)
    }
  }
  for (let i = 1; i < onsets.length; i += 1) {
    need(onsets[i - 1].right - onsets[i].left + NOTE_PADDING_PX, onsets[i].time - onsets[i - 1].time)
  }
  // The last note's ink has to stop short of the barline, which sits before
  // the next note start by whatever opens that measure (barline, a clef or
  // key change), while the next downbeat lands `duration` after this one.
  const last = onsets[onsets.length - 1]
  const next = measures[index + 1]
  const opening = next ? Math.max(0, next.noteStartX - (measure.noteStartX + measure.noteEndX)) : 0
  need(downbeatX + last.right + NOTE_PADDING_PX + opening, measure.duration - last.time)
  return speed
}

/**
 * Lays the measures out so that each downbeat is `duration * pixelsPerWhole`
 * after the previous one and every onset `time * pixelsPerWhole` after its
 * downbeat, with the measure's own speed. `null` when nothing can be measured.
 */
export function computeTimelineLayout(measures: readonly NaturalMeasure[]): TimelineLayout | null {
  if (measures.length === 0 || measures.some((measure) => measure.onsets.length === 0)) {
    return null
  }
  // Every downbeat sits at the same distance from its note start: just far
  // enough for the widest thing any downbeat carries in front of it (an
  // accidental, a grace note).
  const downbeatX = Math.max(NOTE_PADDING_PX, ...measures.map((measure) => -measure.onsets[0].left + NOTE_PADDING_PX))
  const needs = measures.map((_, index) => measureNeed(measures, index, downbeatX))
  const sorted = needs.filter((value) => value > 0).sort((a, b) => a - b)
  if (sorted.length === 0) {
    return null
  }
  const basePixelsPerWhole = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * BASE_SPEED_PERCENTILE))]
  const pixelsPerWhole = needs.map((value) => Math.max(basePixelsPerWhole, value))

  // What lies between one measure's note area and the next one's note start
  // (end padding, barline, any clef or key the next one opens with) is read
  // off the natural layout and taken out of the span the measure must cover.
  // OSMD does not apply the width exactly anyway (see renderTimeline), so
  // this is only the first guess.
  const noteAreaWidths = measures.map((measure, index) => {
    const span = measure.duration * pixelsPerWhole[index]
    const next = measures[index + 1]
    if (!next) {
      return Math.max(measure.noteAreaWidth, downbeatX + span)
    }
    const overhead = next.noteStartX - measure.noteStartX - measure.noteAreaWidth
    return Math.max(1, span - overhead)
  })
  return { pixelsPerWhole, basePixelsPerWhole, downbeatX, noteAreaWidths }
}
