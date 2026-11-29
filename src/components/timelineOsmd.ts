/**
 * Puts `computeTimelineLayout` into OSMD: the auto-scroll's time-proportional
 * layout (see engine/timelineLayout.ts for why).
 *
 * Two hooks, both on OSMD's layout pass rather than its drawing, so that
 * everything OSMD places from the notes afterwards (slurs, lyrics, dynamics,
 * fingerings, the skyline) is computed from the moved notes and follows them:
 * - `calculateXLayout` gives each measure its note area width,
 * - `VexFlowMeasure.format` moves every onset's tick context to its time.
 *
 * They are installed once on the prototypes and do nothing unless the OSMD
 * instance's rules have a layout registered here, so an ordinary render is
 * untouched. OSMD builds a new calculator on every updateGraphic(), which is
 * why the instance cannot carry the patch itself.
 */
import { VexFlowMeasure, VexFlowMusicSheetCalculator } from 'opensheetmusicdisplay'
import type { EngravingRules, OpenSheetMusicDisplay } from 'opensheetmusicdisplay'
import { computeTimelineLayout, type NaturalMeasure, type NaturalOnset } from '../engine/timelineLayout'

/** VexFlow pixels per OSMD unit (OSMD's unitInPixels). */
const UNIT_IN_PIXELS = 10
/** What a note whose drawing cannot be measured is assumed to take: a notehead and a dot. */
const UNREADABLE_NOTE_WIDTH_PX = 20

/** The layout of one piece, by source measure index. */
export interface TimelineOsmdLayout {
  /** Each measure's speed, in VexFlow pixels per whole note. */
  pixelsPerWholeBySource: Map<number, number>
  basePixelsPerWhole: number
  downbeatX: number
  noteAreaWidthBySource: Map<number, number>
}

interface TickContextLike {
  getX(): number
  setX(x: number): void
}
interface VoiceEntryLike {
  parentVoiceEntry?: { IsGrace?: boolean }
  vfStaveNote?: {
    getTickContext?(): TickContextLike | undefined
    getAttribute?(name: string): unknown
    isCenterAligned?(): boolean
  }
}
interface StaffEntryLike {
  relInMeasureTimestamp?: { RealValue: number }
  graphicalVoiceEntries: VoiceEntryLike[]
}
interface MeasureLike {
  rules?: EngravingRules
  minimumStaffEntriesWidth: number
  staffEntries: StaffEntryLike[]
  parentSourceMeasure: { measureListIndex: number; Duration: { RealValue: number }; VerticalMeasureList: Array<MeasureLike | undefined> }
  isVisible?(): boolean
  getVFStave?(): { getNoteStartX(): number; getNoteEndX(): number } | undefined
}
interface CalculatorLike {
  rules: EngravingRules
  graphicalMusicSheet: { MeasureList: Array<Array<MeasureLike | undefined>> }
}

const layouts = new WeakMap<EngravingRules, TimelineOsmdLayout>()
let installed = false

function tickContextOf(voiceEntry: VoiceEntryLike): TickContextLike | undefined {
  // A grace note's tick context is the grace group's own, not the measure's.
  if (voiceEntry.parentVoiceEntry?.IsGrace) {
    return undefined
  }
  return voiceEntry.vfStaveNote?.getTickContext?.()
}

function installPatches() {
  if (installed) {
    return
  }
  installed = true
  const calculatorProto = VexFlowMusicSheetCalculator.prototype as unknown as {
    calculateXLayout(this: CalculatorLike, ...args: unknown[]): void
  }
  const originalXLayout = calculatorProto.calculateXLayout
  calculatorProto.calculateXLayout = function (this: CalculatorLike, ...args: unknown[]) {
    originalXLayout.apply(this, args)
    const layout = layouts.get(this.rules)
    if (!layout) {
      return
    }
    for (const verticalMeasure of this.graphicalMusicSheet.MeasureList) {
      const source = verticalMeasure.find(Boolean)?.parentSourceMeasure
      const width = source && layout.noteAreaWidthBySource.get(source.measureListIndex)
      if (width === undefined) {
        continue
      }
      for (const measure of verticalMeasure) {
        if (measure) {
          measure.minimumStaffEntriesWidth = width / UNIT_IN_PIXELS
        }
      }
    }
  }

  const measureProto = VexFlowMeasure.prototype as unknown as { format(this: MeasureLike, ...args: unknown[]): void }
  const originalFormat = measureProto.format
  measureProto.format = function (this: MeasureLike, ...args: unknown[]) {
    originalFormat.apply(this, args)
    const layout = this.rules && layouts.get(this.rules)
    if (!layout) {
      return
    }
    // The tick contexts are shared by every staff of the vertical measure
    // (one formatter for all of them), so moving them once moves them all.
    const speed = layout.pixelsPerWholeBySource.get(this.parentSourceMeasure.measureListIndex)
    if (speed === undefined) {
      return
    }
    for (const measure of this.parentSourceMeasure.VerticalMeasureList) {
      for (const staffEntry of measure?.staffEntries ?? []) {
        const time = staffEntry.relInMeasureTimestamp?.RealValue
        if (time === undefined) {
          continue
        }
        for (const voiceEntry of staffEntry.graphicalVoiceEntries) {
          tickContextOf(voiceEntry)?.setX(layout.downbeatX + time * speed)
        }
      }
    }
  }
}

/**
 * Reads the onsets' positions off the current (ordinary, uncropped) layout.
 * Must run after a render, since VexFlow places the staves while drawing.
 * Null when some measure cannot be read.
 */
export function measureNaturalLayout(osmd: OpenSheetMusicDisplay): Map<number, NaturalMeasure> | null {
  const result = new Map<number, NaturalMeasure>()
  const measureList = osmd.GraphicSheet?.MeasureList as unknown as Array<Array<MeasureLike | undefined>> | undefined
  for (const verticalMeasure of measureList ?? []) {
    const first = verticalMeasure.find((measure) => measure && (measure.isVisible?.() ?? true))
    const stave = first?.getVFStave?.()
    if (!first || !stave) {
      return null
    }
    const noteStartX = stave.getNoteStartX()
    // Per onset: its tick x, and how far its drawn notes reach either side
    // (the note's SVG group holds its accidentals, dots, flag and grace notes).
    const byTime = new Map<number, NaturalOnset>()
    for (const measure of verticalMeasure) {
      for (const staffEntry of measure?.staffEntries ?? []) {
        const time = staffEntry.relInMeasureTimestamp?.RealValue
        if (time === undefined) {
          continue
        }
        for (const voiceEntry of staffEntry.graphicalVoiceEntries) {
          const tick = tickContextOf(voiceEntry)
          if (!tick) {
            continue
          }
          const x = tick.getX()
          const onset = byTime.get(time) ?? { time, x, left: 0, right: 0 }
          onset.x = Math.max(onset.x, x)
          // A whole-measure rest is drawn centred in its measure, nowhere near
          // its tick: it takes no room at the tick.
          if (voiceEntry.vfStaveNote?.isCenterAligned?.()) {
            byTime.set(time, onset)
            continue
          }
          const element = voiceEntry.vfStaveNote?.getAttribute?.('el') as SVGGraphicsElement | undefined
          const box = element?.getBBox?.()
          if (box && box.width > 0) {
            const tickAbs = noteStartX + x
            onset.left = Math.min(onset.left, box.x - tickAbs)
            onset.right = Math.max(onset.right, box.x + box.width - tickAbs)
          } else {
            onset.right = Math.max(onset.right, UNREADABLE_NOTE_WIDTH_PX)
          }
          byTime.set(time, onset)
        }
      }
    }
    const onsets: NaturalOnset[] = [...byTime.values()].sort((a, b) => a.time - b.time)
    result.set(first.parentSourceMeasure.measureListIndex, {
      duration: first.parentSourceMeasure.Duration.RealValue,
      noteStartX,
      noteEndX: stave.getNoteEndX() - noteStartX,
      noteAreaWidth: first.minimumStaffEntriesWidth * UNIT_IN_PIXELS,
      // A measure with nothing to place (a multi-measure rest) still has a downbeat.
      onsets: onsets.length > 0 ? onsets : [{ time: 0, x: 0, left: 0, right: 0 }],
    })
  }
  return result.size > 0 ? result : null
}

/** The layout for a piece measured by measureNaturalLayout, before calibration. */
export function timelineLayoutFor(natural: Map<number, NaturalMeasure>): TimelineOsmdLayout | null {
  const indices = [...natural.keys()].sort((a, b) => a - b)
  const layout = computeTimelineLayout(indices.map((index) => natural.get(index)!))
  if (!layout) {
    return null
  }
  return {
    pixelsPerWholeBySource: new Map(indices.map((index, i) => [index, layout.pixelsPerWhole[i]])),
    basePixelsPerWhole: layout.basePixelsPerWhole,
    downbeatX: layout.downbeatX,
    noteAreaWidthBySource: new Map(indices.map((index, i) => [index, layout.noteAreaWidths[i]])),
  }
}

/**
 * Where each drawn measure's downbeat is on the timeline, by source measure
 * index, in OSMD units: read off the layout itself rather than OSMD's
 * position for a timestamp, which follows a staff entry's own box (a centred
 * whole rest, a displaced notehead) rather than the tick the notes sit on.
 */
export function timelineDownbeats(osmd: OpenSheetMusicDisplay, layout: TimelineOsmdLayout): Map<number, number> {
  const result = new Map<number, number>()
  for (const [index, noteStart] of noteStarts(osmd)) {
    result.set(index, (noteStart + layout.downbeatX) / UNIT_IN_PIXELS)
  }
  return result
}

/** Note starts per source measure, read off the current render. */
function noteStarts(osmd: OpenSheetMusicDisplay): Map<number, number> {
  const result = new Map<number, number>()
  const measureList = osmd.GraphicSheet?.MeasureList as unknown as Array<Array<MeasureLike | undefined>> | undefined
  for (const verticalMeasure of measureList ?? []) {
    const first = verticalMeasure.find((measure) => measure && (measure.isVisible?.() ?? true))
    const stave = first?.getVFStave?.()
    if (first && stave) {
      result.set(first.parentSourceMeasure.measureListIndex, stave.getNoteStartX())
    }
  }
  return result
}

// Renders spent landing every downbeat (on top of the first one), and how
// close is close enough: half a VexFlow pixel is under 2ms at any tempo.
const MAX_CORRECTION_RENDERS = 3
const SPAN_TOLERANCE_PX = 0.5

/**
 * Lays the score out in time (or, with null, back to ordinary engraving) and
 * renders it. `render` is the caller's own render (zoom, iterator kept).
 *
 * OSMD does not give a measure exactly the note area it was asked for: the
 * span from one note start to the next grows with it, at a slope that is not
 * documented (measured around 1.4 on a single horizontal staffline) and not
 * quite the same everywhere. So each measure's width is corrected by the
 * secant method from what the last two renders gave (the natural layout is
 * the first point), until every downbeat lands on the timeline.
 */
export function renderTimeline(
  osmd: OpenSheetMusicDisplay,
  natural: Map<number, NaturalMeasure> | null,
  layout: TimelineOsmdLayout | null,
  render: () => void,
): TimelineOsmdLayout | null {
  installPatches()
  if (!natural || !layout) {
    layouts.delete(osmd.EngravingRules)
    render()
    return null
  }
  // Per measure: the width asked for and the span it gave, previous and current.
  const previous = new Map<number, { width: number; span: number }>()
  for (const [index, measure] of natural) {
    const next = natural.get(index + 1)
    if (next) {
      previous.set(index, { width: measure.noteAreaWidth, span: next.noteStartX - measure.noteStartX })
    }
  }
  let widths = new Map(layout.noteAreaWidthBySource)
  for (let pass = 0; ; pass += 1) {
    layouts.set(osmd.EngravingRules, { ...layout, noteAreaWidthBySource: widths })
    render()
    if (pass === MAX_CORRECTION_RENDERS) {
      break
    }
    const starts = noteStarts(osmd)
    const corrected = new Map(widths)
    let settled = true
    for (const [index, width] of widths) {
      const start = starts.get(index)
      const nextStart = starts.get(index + 1)
      const before = previous.get(index)
      const measure = natural.get(index)
      if (start === undefined || nextStart === undefined || !before || !measure) {
        continue
      }
      const span = nextStart - start
      const target = measure.duration * (layout.pixelsPerWholeBySource.get(index) ?? layout.basePixelsPerWhole)
      previous.set(index, { width, span })
      if (Math.abs(target - span) <= SPAN_TOLERANCE_PX) {
        continue
      }
      const widthChange = width - before.width
      const slope = Math.abs(widthChange) > 1e-6 ? (span - before.span) / widthChange : 1
      corrected.set(index, Math.max(1, width + (target - span) / (slope > 0.1 ? slope : 1)))
      settled = false
    }
    if (settled) {
      break
    }
    widths = corrected
  }
  return layouts.get(osmd.EngravingRules) ?? null
}
