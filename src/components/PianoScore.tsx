import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import { Fraction, OpenSheetMusicDisplay, PointF2D } from 'opensheetmusicdisplay'
import type { Note } from 'opensheetmusicdisplay'
import { playheadX, type MeasureSpan } from '../engine/playhead'
import type { NaturalMeasure } from '../engine/timelineLayout'
import {
  advanceCursorSilently,
  noteToMidi,
  playableInstrument,
  requiredNotesUnderCursor,
  resetCursorSilently,
  withUncroppedCursor,
} from '../engine/ScoreParser'
import type { HandMode } from '../types/practice'
import { measureNaturalLayout, renderTimeline, timelineDownbeats, timelineLayoutFor, type TimelineOsmdLayout } from './timelineOsmd'

const CORRECT_COLOR = '#22c55e'
const NEUTRAL_COLOR = '#eab308'
const DEFAULT_COLOR = '#000000'

/** How the tempo mode marks a settled event on the sheet. */
export type TempoMark = 'onTime' | 'offBeat' | 'missed'
const TEMPO_MARK_COLORS: Record<TempoMark, string> = {
  onTime: CORRECT_COLOR,
  offBeat: '#f97316',
  missed: '#ef4444',
}
// Whole notes are turned back into an OSMD Fraction on this grid, fine enough
// for any tuplet a score writes.
const TIMESTAMP_TICKS = 3840

// OSMD's graphical model is laid out in its own abstract units, rendered at
// 10px per unit before the zoom multiplier. Needed to turn a pointer position
// back into something the graphical sheet's own hit-testing understands.
const OSMD_PIXELS_PER_UNIT = 10

// Scroll mode: how many measures should fit across the container's width --
// the zoom level is derived from this, not the other way around, so the
// player always sees a consistent amount of "road ahead" regardless of the
// piece's note density. Cursor look-ahead: the cursor is kept at this
// fraction of the container width from the left edge (not centered and
// never let drift to the right edge) so upcoming measures are always
// visible to anticipate, per the user's explicit ask.
const SCROLL_MODE_TARGET_VISIBLE_MEASURES = 4.5
export const SCROLL_MODE_LOOKAHEAD_FRACTION = 0.3
// OSMD caps a single horizontal staffline's total width at EngravingRules.
// SheetMaximumWidth (default 32767, a leftover Canvas-backend limit -- SVG has
// none) and silently squishes measures toward zero width past it instead of
// erroring. A real score zoomed in to hit ~4-5 visible measures easily needs
// more total width than that once spread across 200+ measures, so this must
// be raised before load() (same load-order constraint as RenderSingleHorizontalStaffline).
const SCROLL_MODE_SHEET_MAXIMUM_WIDTH = 300000
// Auto-scroll's timeline layout picks its own zoom: enough of a typical
// measure ahead of the line to read on, never larger than the ordinary
// scroll zoom, and never below a share of it, so the notes stay readable.
const TIMELINE_MEASURES_AHEAD = 2.5
const TIMELINE_MIN_ZOOM_RATIO = 0.6

export interface PianoScoreHandle {
  next: () => void
  reset: () => void
  syncNotes: (heldPitches: number[]) => void
  getCurrentMeasure: () => number
  // Which measure (1-based, matching ExpectedEvent.measureNumber) is drawn at
  // a given viewport pixel position, so the staff itself can act as a
  // move-the-cursor-here control (mobile's long press on the score). Resolves
  // to the NEAREST measure rather than a strict hit test, so a press landing
  // in the white space above/below the staves still answers instead of
  // silently doing nothing.
  measureAtClientPoint: (clientX: number, clientY: number) => number | null
  setZoom: (value: number) => void
  // Moves the cursor to an event. With `bounds`, also leaves the score cropped
  // to them (null = the whole piece) in the same call: the walk runs uncropped
  // without a render, and the crop then costs one render, or none at all when
  // it is already the one drawn. Without `bounds` the current crop is kept
  // and the target is assumed to be inside it.
  goToEventIndex: (targetIndex: number, bounds?: MeasureBounds | null) => void
  // Tempo mode only. Moves the cursor forward to an event without painting the
  // events it leaves (their result is painted by markEvent once known) and
  // without placing the cursor image, which the tempo mode does not show.
  stepTo: (targetIndex: number) => void
  // Tempo mode only. Paints an event by its timing result; an event the
  // cursor has not reached yet keeps the mark until it does.
  markEvent: (index: number, mark: TempoMark) => void
  // Tempo mode only (scroll layout). Scrolls so a position in the piece, in
  // whole notes, stands at the look-ahead point, where the fixed line is
  // drawn. With the timeline layout on, distance is time, so the score moves
  // at one constant speed and every note crosses the line when it is due.
  // A position before the drawn range (the count-in) carries on at that speed.
  followTime: (wholeNotes: number) => void
  // Scroll layout only. Lays the score out in proportion to time (see
  // engine/timelineLayout.ts), or back to ordinary engraving. One render.
  setTimeline: (enabled: boolean) => void
  // Restricts rendering to [startMeasure, endMeasure] (1-based, inclusive,
  // matching ExpectedEvent.measureNumber) -- training mode's "each section is
  // its own isolated score" (no leftover notes from the previous section
  // still visible off to the side). Pass nulls to clear back to the whole piece.
  setSectionBounds: (startMeasure: number | null, endMeasure: number | null) => void
  // Changes which hand's notes are required from this point on, without
  // remounting/reparsing the score -- see the handModeRef comment below for
  // why this must be a synchronous imperative call rather than only a prop.
  setHandMode: (handMode: HandMode) => void
}

export type LayoutMode = 'page' | 'scroll'

interface PianoScoreProps {
  source: File
  layoutMode?: LayoutMode
  handMode?: HandMode
  onReady?: (osmd: OpenSheetMusicDisplay) => void
  onError?: (message: string) => void
}

// A chord's notes all share one VexFlow StaveNote SVG group, so
// GraphicalNote.setColor() (and getNoteheadSVGs()) would color every notehead
// in the chord, not just this pitch's. vfnoteIndex is this note's position
// within that shared group -- picking that specific notehead element keeps
// per-note coloring correct while still avoiding a full osmd.render() (which
// took ~370ms on a large real score, making every keystroke feel slow).
interface VexFlowNoteInternals {
  vfnoteIndex: number
  getNoteheadSVGs(): SVGElement[]
}

// Tries the fast direct-SVG path; returns false if this note has no usable
// graphical reference yet (seen on some real-world scores, e.g. tied notes
// spanning multiple instruments), so the caller can fall back to the slower
// but always-correct data-model + render() path for just those notes.
function tryColorNoteFast(osmd: OpenSheetMusicDisplay, note: Note, color: string): boolean {
  const gNote = osmd.EngravingRules.GNote(note) as unknown as VexFlowNoteInternals | undefined
  const noteheads = gNote?.getNoteheadSVGs()
  const target = noteheads?.[gNote?.vfnoteIndex ?? -1] ?? noteheads?.[0]
  if (!target) {
    return false
  }
  // The notehead group's own fill is only a fallback -- its child path(s) carry
  // their own explicit fill that overrides it in SVG rendering, so both need
  // to be set for the color change to actually show up on screen.
  target.setAttribute('fill', color)
  for (const child of target.children) {
    child.setAttribute('fill', color)
  }
  return true
}

// Picks a zoom level for scroll mode instead of leaving the default zoom's
// much narrower measures cramming dozens on screen above a wall of unused
// space below (the single staffline is short at zoom 1). Must run after an
// initial render() at the current zoom, to measure the actual on-screen
// sizes; re-renders once at the computed zoom.
//
// Two constraints, and the smaller (less zoomed-in) of the two wins -- never
// the bigger, or a score whose natural aspect ratio doesn't fit both at once
// would zoom in enough to hit the measure-count target but clip the bottom
// staff out of the container (overflow-y is hidden in scroll mode, so any
// part below the container's height is simply gone, not scrollable):
//  - width: no more than SCROLL_MODE_TARGET_VISIBLE_MEASURES measures should
//    fit across the container's width. Sampled from the first few measures
//    specifically, not a whole-piece average -- the opening is usually less
//    dense than a piece's busiest sections, so an average zoom-fit
//    consistently undershoots and shows more than intended right when the
//    player starts. Measured via one shared left-edge x-position per real
//    measure (a piano score's treble/bass staves each contribute their own
//    SVG group per measure, but share the same x).
//  - height: the single staffline should fill the container's height rather
//    than leaving blank space below it, and never exceed it.
const SCROLL_MODE_SAMPLE_MEASURES = 8
// A resize refits the zoom only past this relative change (a redraw costs
// up to a second on a phone), and waits for the resize to settle first.
const SCROLL_REFIT_MIN_CHANGE = 0.03
const SCROLL_REFIT_DELAY_MS = 150

// What the fit depends on, at zoom 1, so a resize of the container (the
// virtual keyboard shown or hidden, a rotation) can redo it without measuring
// again.
interface ScrollFit {
  /** Zoom per container pixel of width that fits the target measure count. */
  widthZoomPerPx: number
  /** The whole piece's staffline height at zoom 1. */
  heightAtZoom1: number
}

function fittedZoom(fit: ScrollFit, container: HTMLElement): number {
  const widthBasedZoom = container.clientWidth * fit.widthZoomPerPx
  const heightBasedZoom = container.clientHeight / fit.heightAtZoom1
  return Math.min(Math.max(Math.min(widthBasedZoom, heightBasedZoom), 0.5), 5)
}

function fitScrollZoom(osmd: OpenSheetMusicDisplay, container: HTMLElement): ScrollFit | null {
  const svg = container.querySelector('svg')
  const groups = Array.from(container.querySelectorAll('g.vf-measure'))
  const leftXs = Array.from(new Set(groups.map((g) => Math.round(g.getBoundingClientRect().left)))).sort(
    (a, b) => a - b,
  )
  const sampleCount = Math.min(SCROLL_MODE_SAMPLE_MEASURES, leftXs.length - 1)
  const heightAtCurrentZoom = svg ? parseFloat(svg.getAttribute('height') ?? '0') : 0
  if (sampleCount < 1 || !heightAtCurrentZoom) {
    return null
  }
  const sampledWidthAtCurrentZoom = leftXs[sampleCount] - leftXs[0]
  const avgMeasureWidthAtZoom1 = sampledWidthAtCurrentZoom / sampleCount / osmd.Zoom
  const fit = {
    widthZoomPerPx: 1 / SCROLL_MODE_TARGET_VISIBLE_MEASURES / avgMeasureWidthAtZoom1,
    heightAtZoom1: heightAtCurrentZoom / osmd.Zoom,
  }
  osmd.Zoom = fittedZoom(fit, container)
  osmd.render()
  return fit
}

// Vertically centers the staffline using the WHOLE (uncropped) piece's own
// natural height, not each render's own bounding box -- CSS `items-center`
// alone re-centers per render, and a training-mode section's height varies
// with its own ledger-line extremes (how high/low its notes reach), so
// different sections visibly sat at different heights/sizes switching
// between them. A single shared anchor keeps every section's staff sitting
// at the same vertical position, like a fixed window onto the full page.
function applyStableVerticalOffset(container: HTMLElement, stableHeight: number | null): void {
  const svg = container.querySelector('svg')
  if (!svg || stableHeight === null) {
    return
  }
  svg.style.marginTop = `${Math.max(0, (container.clientHeight - stableHeight) / 2)}px`
}

// The timeline layout scrolls the first note in from the right during the
// count-in and the last one out past the line, so the staffline gets a
// screen of blank room on either side.
function applyTimelineMargins(container: HTMLElement, enabled: boolean): void {
  const svg = container.querySelector('svg')
  if (!svg) {
    return
  }
  const margin = enabled ? `${container.clientWidth}px` : ''
  svg.style.marginLeft = margin
  svg.style.marginRight = margin
}

// Page mode keeps the browser's own scrollIntoView (vertical, "nearest" is
// enough there). Scroll mode drives the container's horizontal scroll
// directly instead of relying on OSMD's own cursor-follow behavior, both to
// avoid the two fighting each other (visibly janky) and to enforce the
// look-ahead position rather than centering or only scrolling once the
// cursor reaches the edge.
function scrollCursorIntoView(osmd: OpenSheetMusicDisplay, container: HTMLElement, mode: LayoutMode): void {
  const cursorElement = osmd.cursor.cursorElement
  if (mode !== 'scroll') {
    cursorElement.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    return
  }
  // NOT getBoundingClientRect() -- the cursor element has a CSS transition on
  // its position (OSMD animates it moving), so reading its rect right after
  // moving it can capture a mid-animation value instead of the target,
  // sending the container to the wrong place (seen jumping the cursor off
  // the visible area entirely on long jumps). style.left is the same
  // content-space X the transition animates towards, set synchronously.
  // The cursor is placed against the sheet, not the SVG's own margin (the
  // timeline layout's blank lead-in).
  const svgMargin = parseFloat(container.querySelector('svg')?.style.marginLeft ?? '') || 0
  const cursorX = parseFloat(cursorElement.style.left) + svgMargin
  if (!Number.isFinite(cursorX)) {
    return
  }
  const targetScrollLeft = Math.max(0, cursorX - container.clientWidth * SCROLL_MODE_LOOKAHEAD_FRACTION)
  container.scrollTo({ left: targetScrollLeft, behavior: 'smooth' })
}

function sameCrop(a: MeasureBounds | null, b: MeasureBounds | null): boolean {
  return a === null || b === null ? a === b : a.startMeasure === b.startMeasure && a.endMeasure === b.endMeasure
}

export interface MeasureBounds {
  /** 1-based and inclusive, matching ExpectedEvent.measureNumber. */
  startMeasure: number
  endMeasure: number
}

export const PianoScore = forwardRef<PianoScoreHandle, PianoScoreProps>(function PianoScore(
  { source, layoutMode = 'page', handMode = 'both', onReady, onError },
  ref,
) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const osmdRef = useRef<OpenSheetMusicDisplay | null>(null)
  // useImperativeHandle below is only ever built once ([] deps, to keep the
  // handle identity stable) -- its closures can't see later renders' props
  // directly, so layoutMode is read through this ref instead.
  const layoutModeRef = useRef<LayoutMode>(layoutMode)
  layoutModeRef.current = layoutMode
  // Same reasoning as layoutModeRef, but ALSO updated imperatively via
  // setHandMode() below: a hand-mode switch must take effect on the very next
  // cursor operation (goToEventIndex, called synchronously by Practice.tsx
  // right after switching), which runs before React re-renders this
  // component with the new prop -- reading only the prop-updated ref here
  // would filter that one call by the stale hand mode.
  const handModeRef = useRef<HandMode>(handMode)
  handModeRef.current = handMode
  // Tracks every note's last-assigned color so it can be reapplied after any
  // full osmd.render() (zoom, or the rare fast-path-fallback) -- a fresh
  // render() regenerates the SVG from scratch (plain black noteheads), and
  // OSMD's own Note.NoteheadColor-during-render mechanism turned out to crash
  // on this app's real-world scores (a library bug, not ours), so colors are
  // only ever reproduced by re-running the direct-SVG fast path afterwards.
  const noteColorsRef = useRef<Map<Note, string>>(new Map())
  // Scroll-mode zoom, computed ONCE from the whole (uncropped) piece right
  // after load and then reused as-is for every training-mode section crop --
  // recomputing per section (sampling only that section's own measures) let
  // denser/sparser sections settle on different zoom levels, so the two
  // staves visibly changed size/position switching between sections. A
  // single shared zoom keeps every section looking like a plain crop of the
  // same page, not a separately laid-out one.
  const stableScrollZoomRef = useRef<number | null>(null)
  // The whole (uncropped) piece's own natural rendered height at that same
  // zoom -- see applyStableVerticalOffset.
  const stableScrollHeightRef = useRef<number | null>(null)
  // What the scroll zoom was fitted from, to fit it again on a resize.
  const scrollFitRef = useRef<ScrollFit | null>(null)
  // The timeline layout's own zoom (see TIMELINE_MEASURES_AHEAD), while it is on.
  const timelineZoomRef = useRef<number | null>(null)
  // osmdRef.current becomes non-null synchronously on construction, well
  // before osmd.load() actually resolves -- calling into OSMD methods that
  // assume a loaded sheet (render(), updateGraphic(), the cursor) in that
  // window crashes deep inside OSMD's internals (seen for real: a
  // mobile-only effect that fires immediately on mount called
  // setSectionBounds before the file had loaded, reading a property of the
  // not-yet-existent GraphicalMusicSheet). Every imperative method below
  // guards on this in addition to `!osmd`.
  const hasLoadedRef = useRef(false)
  // The crop currently drawn (null = the whole piece), so a request for the
  // crop already on screen costs nothing. Every crop change is a full OSMD
  // render, and both restarting a section and restarting a loop ask for the
  // very crop they are already in.
  const cropRef = useRef<MeasureBounds | null>(null)
  // The event index the cursor stands on, and the notes of every event it has
  // stood on since the last jump, so the tempo mode can paint an event after
  // the cursor has moved past it (a late note settles it there). Marks for
  // an event not reached yet wait in pendingMarksRef.
  const cursorIndexRef = useRef(0)
  const eventNotesRef = useRef<Map<number, Note[]>>(new Map())
  const pendingMarksRef = useRef<Map<number, string>>(new Map())
  // What following the time needs from the layout, read once per layout
  // rather than every frame: the measures' spans and each downbeat's x. `key`
  // names the layout it was read from (zoom, sheet width), so any re-render
  // -- a crop, a zoom, a window resize -- rebuilds it.
  const timeLayoutRef = useRef<{
    key: string
    measures: MeasureSpan[]
    downbeatX: Map<number, number | null>
  } | null>(null)
  // The ordinary layout's onset positions, read once after the first render
  // of the whole piece (scroll layout only), which is what the timeline
  // layout is computed from; and the timeline layout while it is on.
  const naturalLayoutRef = useRef<Map<number, NaturalMeasure> | null>(null)
  const timelineRef = useRef<TimelineOsmdLayout | null>(null)
  // The zoom and whole-piece height every re-render of the scroll layout uses.
  const scrollZoom = () => (timelineRef.current ? timelineZoomRef.current : null) ?? stableScrollZoomRef.current
  const scrollHeight = () => {
    const height = stableScrollHeightRef.current
    const zoom = scrollZoom()
    const stable = stableScrollZoomRef.current
    return height !== null && zoom !== null && stable ? (height * zoom) / stable : height
  }

  // Records the notes under the cursor as event `index`, and paints them:
  // a mark waiting for them, else the "to play" yellow.
  const landOnEvent = (osmd: OpenSheetMusicDisplay, index: number) => {
    cursorIndexRef.current = index
    const notes = requiredNotesUnderCursor(osmd, handModeRef.current)
    eventNotesRef.current.set(index, notes)
    const color = pendingMarksRef.current.get(index) ?? NEUTRAL_COLOR
    pendingMarksRef.current.delete(index)
    colorNotes(
      osmd,
      notes.map((note) => [note, color]),
    )
  }

  // Advances past rest-only and tie-only positions, the same filter as
  // extractExpectedEvents, so the count stays in step with the event list.
  const advanceToNextEvent = (osmd: OpenSheetMusicDisplay) => {
    advanceCursorSilently(osmd)
    while (!osmd.cursor.Iterator.EndReached && requiredNotesUnderCursor(osmd, handModeRef.current).length === 0) {
      advanceCursorSilently(osmd)
    }
  }

  // Colors every given note via the fast path, remembering each choice so it
  // survives a future full render() (see reapplyColors).
  //
  // A note the fast path can't reach only gets its Note.NoteheadColor set, and
  // deliberately does NOT trigger a render() to force it through. That fallback
  // used to be here and was actively harmful on a real score (a 216-measure
  // piano piece whose measures make OSMD log "SkyBottomLineCalculator: width
  // not > 0"): a single hand-mode switch or jump ran several full renders of the
  // whole piece, freezing the tab for ~30s, and OSMD's own
  // NoteheadColor-during-render didn't even apply the color afterwards, so the
  // yellow "cursor" vanished entirely. Skipping the render means such a note is
  // merely left uncolored until the next render that happens for another reason
  // (zoom, section crop) picks its NoteheadColor up -- a cosmetic miss on a note
  // OSMD didn't lay out properly, instead of a frozen tab and no cursor at all.
  const colorNotes = (osmd: OpenSheetMusicDisplay, assignments: Array<[Note, string]>) => {
    for (const [note, color] of assignments) {
      // The map is "notes currently colored away from default", which is also
      // exactly the set a later clear has to walk (see goToEventIndex).
      if (color === DEFAULT_COLOR) {
        noteColorsRef.current.delete(note)
      } else {
        noteColorsRef.current.set(note, color)
      }
      if (!tryColorNoteFast(osmd, note, color)) {
        note.NoteheadColor = color
      }
    }
  }

  const reapplyColors = (osmd: OpenSheetMusicDisplay) => {
    for (const [note, color] of noteColorsRef.current) {
      tryColorNoteFast(osmd, note, color)
    }
  }

  useEffect(() => {
    if (!containerRef.current) {
      return
    }
    // A remount (e.g. toggling layoutMode) leaves the previous instance's SVG
    // behind otherwise -- OSMD doesn't clear a container it didn't create itself.
    containerRef.current.replaceChildren()
    timeLayoutRef.current = null
    naturalLayoutRef.current = null
    timelineRef.current = null
    const osmd = new OpenSheetMusicDisplay(containerRef.current, {
      autoResize: true,
      backend: 'svg',
      drawTitle: false,
      drawPartNames: false,
      // "Arranged by ..." / "Composed by ..." credits aren't covered by
      // drawTitle -- left on, they push the whole staffline down, which is
      // especially visible in scroll mode where the staff no longer has a
      // full page of margin to absorb it.
      drawComposer: false,
      drawLyricist: false,
      drawCredits: false,
      // Must be set before load() -- OSMD ignores it if set via setOptions()
      // afterwards. Reusing Wait Mode's own advance/coloring logic unchanged,
      // this only swaps the paginated layout for one continuous staff line
      // (horizontal auto-scroll is handled ourselves, see scrollCursorIntoView).
      renderSingleHorizontalStaffline: layoutMode === 'scroll',
    })
    if (layoutMode === 'scroll') {
      osmd.EngravingRules.SheetMaximumWidth = SCROLL_MODE_SHEET_MAXIMUM_WIDTH
    }
    osmdRef.current = osmd
    noteColorsRef.current = new Map()
    cropRef.current = null
    cursorIndexRef.current = 0
    eventNotesRef.current = new Map()
    pendingMarksRef.current = new Map()
    stableScrollZoomRef.current = null
    stableScrollHeightRef.current = null
    scrollFitRef.current = null
    hasLoadedRef.current = false
    let cancelled = false

    osmd
      .load(source)
      .then(() => {
        if (cancelled) {
          return
        }
        hasLoadedRef.current = true
        // A malformed score can carry a repeat barline with no matching close
        // (seen in the wild: an opening repeat and a final barline, but no
        // closing repeat in between) -- OSMD's cursor would otherwise loop
        // back through it forever, and since extractExpectedEvents walks this
        // same cursor right after onReady fires below, the event list would
        // never reach a real end either. Ignoring repetitions entirely means
        // a genuinely repeated section is only played once instead of twice,
        // but that trade-off is preferable to a piece that can silently never
        // be completed. Must be set before the first cursor walk, i.e. before
        // onReady (extractExpectedEvents) runs, not just before render().
        osmd.EngravingRules.CursorIgnoreRepetitions = true
        // Same reasoning as playableInstrument (ScoreParser.ts): a "piano/vocal"
        // edition's extra vocal staff isn't just excluded from required notes,
        // it's hidden from the rendering entirely -- there's no reason to show
        // a staff the player was never going to play from. updateGraphic()
        // before this first render() because Instrument.Visible is read from
        // the graphical model, not recomputed by render() on its own (same as
        // setSectionBounds further down, which needs it after changing
        // Min/MaxMeasureToDrawIndex for the same reason).
        const instrument = playableInstrument(osmd)
        if (instrument) {
          for (const candidate of osmd.Sheet?.Instruments ?? []) {
            candidate.Visible = candidate === instrument
          }
          osmd.updateGraphic()
        }
        osmd.render()
        if (layoutMode === 'scroll' && containerRef.current) {
          scrollFitRef.current = fitScrollZoom(osmd, containerRef.current)
          stableScrollZoomRef.current = osmd.Zoom
          const svg = containerRef.current.querySelector('svg')
          stableScrollHeightRef.current = svg ? parseFloat(svg.getAttribute('height') ?? '0') : null
          applyStableVerticalOffset(containerRef.current, stableScrollHeightRef.current)
          // Cheap (it reads positions VexFlow already computed), and only
          // possible now: this is the one render of the whole piece in its
          // ordinary layout that every later crop or timeline starts from.
          naturalLayoutRef.current = measureNaturalLayout(osmd)
        }
        osmd.cursor.show()
        // We highlight the current note(s) directly via colorNotes() instead --
        // the cursor's own default rendering (a thin bar) was confusing next to
        // that, so keep it in the layout (needed for scrollIntoView) but invisible.
        osmd.cursor.cursorElement.style.opacity = '0'
        // Scrolling is driven entirely by scrollCursorIntoView below -- OSMD's
        // own cursor-follow (auto-centering in scroll mode) would otherwise
        // fire on every cursor.next() too and fight our look-ahead position.
        osmd.cursor.CursorOptions = { ...osmd.cursor.CursorOptions, follow: false }
        onReady?.(osmd)
      })
      .catch(() => {
        if (cancelled) {
          return
        }
        onError?.('This file could not be read as MusicXML. Please check the file and try again.')
      })

    return () => {
      cancelled = true
      hasLoadedRef.current = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, layoutMode])

  const followTimeImpl = (wholeNotes: number) => {
    const osmd = osmdRef.current
    const container = containerRef.current
    const svg = container?.querySelector('svg')
    const sheet = osmd?.Sheet
    if (!osmd || !hasLoadedRef.current || !container || !svg || !sheet) {
      return
    }
    const unit = OSMD_PIXELS_PER_UNIT * osmd.Zoom
    const rules = osmd.EngravingRules
    const key = `${osmd.Zoom}|${svg.getAttribute('width')}|${rules.MinMeasureToDrawIndex}|${rules.MaxMeasureToDrawIndex}`
    let layout = timeLayoutRef.current
    if (!layout || layout.key !== key) {
      layout = {
        key,
        measures: sheet.SourceMeasures.map((measure) => ({
          start: measure.AbsoluteTimestamp.RealValue,
          end: measure.AbsoluteTimestamp.RealValue + measure.Duration.RealValue,
        })),
        downbeatX: new Map(),
      }
      const timeline = timelineRef.current
      if (timeline) {
        // Exact by construction: every downbeat a measure's duration
        // after the previous one, the one after the last included.
        const downbeats = timelineDownbeats(osmd, timeline)
        for (const [index, x] of downbeats) {
          layout.downbeatX.set(index, x)
          const measure = layout.measures[index]
          if (!downbeats.has(index + 1) && measure) {
            const speed = timeline.pixelsPerWholeBySource.get(index) ?? timeline.basePixelsPerWhole
            layout.downbeatX.set(index + 1, x + ((measure.end - measure.start) * speed) / OSMD_PIXELS_PER_UNIT)
          }
        }
      }
      timeLayoutRef.current = layout
    }
    const { measures, downbeatX } = layout
    const xAtMeasureStart = (index: number): number | null => {
      if (!downbeatX.has(index)) {
        const at = index < measures.length ? measures[index].start : measures[measures.length - 1]?.end
        let x: number | null = null
        if (at !== undefined) {
          const timestamp = new Fraction(Math.round(at * TIMESTAMP_TICKS), TIMESTAMP_TICKS)
          const [xUnits] = osmd.GraphicSheet.calculateXPositionFromTimestamp(timestamp)
          x = Number.isFinite(xUnits) && xUnits > 0 ? xUnits : null
        }
        downbeatX.set(index, x)
      }
      return downbeatX.get(index) ?? null
    }
    let xUnits = playheadX(measures, wholeNotes, xAtMeasureStart)
    const timeline = timelineRef.current
    if (xUnits === null && timeline) {
      // Before the drawn range (the count-in of a run starting at the
      // first drawn measure): the same constant speed, back from it.
      const first = Math.max(0, rules.MinMeasureToDrawIndex)
      const firstX = xAtMeasureStart(first)
      if (firstX !== null && measures[first]) {
        xUnits = firstX + ((wholeNotes - measures[first].start) * timeline.basePixelsPerWhole) / OSMD_PIXELS_PER_UNIT
      }
    }
    if (xUnits === null) {
      return
    }
    // The SVG's offset inside the scrolled content (padding), plus the time's x on it.
    const svgLeft = svg.getBoundingClientRect().left - container.getBoundingClientRect().left + container.scrollLeft
    const left = svgLeft + xUnits * unit
    container.scrollLeft = Math.max(0, left - container.clientWidth * SCROLL_MODE_LOOKAHEAD_FRACTION)
  }

  // Brings the cursor's position into view. With the timeline layout that is
  // its time put on the fixed line, exactly where a run would show it.
  const scrollToCursor = (osmd: OpenSheetMusicDisplay) => {
    const container = containerRef.current
    if (!container) {
      return
    }
    if (timelineRef.current) {
      followTimeImpl(osmd.cursor.Iterator.CurrentSourceTimestamp.RealValue)
      return
    }
    scrollCursorIntoView(osmd, container, layoutModeRef.current)
  }

  // The scroll layout is fitted to the container once at load. When the
  // container changes size (the virtual keyboard shown or hidden, a rotation)
  // the staff is centred again and, if the fitted zoom moved, redrawn at it,
  // so the score uses the room it has rather than staying where it was.
  const refitScroll = () => {
    const osmd = osmdRef.current
    const container = containerRef.current
    const fit = scrollFitRef.current
    const stable = stableScrollZoomRef.current
    if (!osmd || !hasLoadedRef.current || !container || layoutModeRef.current !== 'scroll' || !fit || stable === null) {
      return
    }
    const next = fittedZoom(fit, container)
    if (Math.abs(next - stable) / stable > SCROLL_REFIT_MIN_CHANGE) {
      const ratio = next / stable
      stableScrollZoomRef.current = next
      stableScrollHeightRef.current = fit.heightAtZoom1 * next
      if (timelineZoomRef.current !== null) {
        timelineZoomRef.current *= ratio
      }
      osmd.Zoom = scrollZoom() ?? next
      const savedIterator = osmd.cursor.iterator
      osmd.render()
      if (savedIterator) {
        osmd.cursor.iterator = savedIterator
      }
      applyTimelineMargins(container, timelineRef.current !== null)
      osmd.cursor.show()
      reapplyColors(osmd)
    }
    applyStableVerticalOffset(container, scrollHeight())
    scrollToCursor(osmd)
  }
  const refitScrollRef = useRef(refitScroll)
  refitScrollRef.current = refitScroll

  useEffect(() => {
    const container = containerRef.current
    if (!container || layoutMode !== 'scroll' || typeof ResizeObserver === 'undefined') {
      return
    }
    let size = { width: container.clientWidth, height: container.clientHeight }
    let timer: ReturnType<typeof setTimeout> | null = null
    const observer = new ResizeObserver(() => {
      if (container.clientWidth === size.width && container.clientHeight === size.height) {
        return
      }
      size = { width: container.clientWidth, height: container.clientHeight }
      if (timer !== null) {
        clearTimeout(timer)
      }
      timer = setTimeout(() => refitScrollRef.current(), SCROLL_REFIT_DELAY_MS)
    })
    observer.observe(container)
    return () => {
      observer.disconnect()
      if (timer !== null) {
        clearTimeout(timer)
      }
    }
  }, [layoutMode])

  // Crops rendering to `bounds` (null = the whole piece): one full render.
  const applyCrop = (osmd: OpenSheetMusicDisplay, bounds: MeasureBounds | null) => {
    // Direct EngravingRules fields (0-based indices), not
    // setOptions({drawFromMeasureNumber, ...}) -- that does its own
    // measure-NUMBER-to-index conversion (accounting for pickup
    // measures) which doesn't necessarily match ExpectedEvent.measureNumber's
    // own sequential-index scheme, and passing undefined to clear a
    // previously-set bound is a no-op in setOptions (it only ever
    // narrows, never resets), so clearing needs these defaults directly
    // anyway (MinMeasureToDrawIndex 0, MaxMeasureToDrawIndex Number.MAX_VALUE).
    osmd.EngravingRules.MinMeasureToDrawIndex = bounds ? bounds.startMeasure - 1 : 0
    osmd.EngravingRules.MaxMeasureToDrawIndex = bounds ? bounds.endMeasure - 1 : Number.MAX_VALUE
    cropRef.current = bounds
    // Reuse the whole-piece zoom computed once at load, rather than
    // re-fitting to just this (cropped) section -- see stableScrollZoomRef.
    const zoom = scrollZoom()
    if (layoutModeRef.current === 'scroll' && zoom !== null) {
      osmd.Zoom = zoom
    }
    // updateGraphic() re-inits the cursor, and OSMD's Cursor.init() resets
    // its iterator to the start of the drawn range (it also rewrites
    // Sheet.SelectionStart to MinMeasureToDrawIndex's measure). That is
    // invisible when the caller lands on a section's FIRST event, since the
    // two coincide -- which is why every section change did the right thing
    // -- but silently wrong for any position inside a section: the
    // WaitEngine sat on measure 23 while the OSMD cursor sat back on
    // measure 17, so the next correct note went green and advanced there
    // instead. Re-walking after the crop is not the fix either: with a crop
    // active, Sheet.SelectionStart means cursor.reset() starts at the
    // section rather than the piece, so goToEventIndex's counting stops
    // lining up with WaitEngine's indices at all (this is the same reason
    // the walk itself must always run uncropped). So the iterator object is
    // carried across the render and put back -- it holds source-model
    // positions, which updateGraphic() rebuilds around rather than
    // replacing.
    const savedIterator = osmd.cursor.iterator
    osmd.updateGraphic()
    osmd.render()
    if (savedIterator) {
      osmd.cursor.iterator = savedIterator
    }
    if (layoutModeRef.current === 'scroll' && containerRef.current) {
      applyStableVerticalOffset(containerRef.current, scrollHeight())
      applyTimelineMargins(containerRef.current, timelineRef.current !== null)
    }
    osmd.cursor.show()
    osmd.cursor.cursorElement.style.opacity = '0'
    reapplyColors(osmd)
    // The crop's re-zoom changes the SVG's coordinate space -- the
    // container's scrollLeft from before this call is now meaningless
    // (same pixel offset, different content underneath), so the cursor
    // has to be re-positioned into view under the new scale.
    scrollToCursor(osmd)
  }

  useImperativeHandle(
    ref,
    () => ({
      next: () => {
        const osmd = osmdRef.current
        if (!osmd || !hasLoadedRef.current) {
          return
        }
        // next() is only ever called once the current event is fully correct --
        // paint it green (and leave it that way permanently, as a played trail)
        // before moving on.
        colorNotes(
          osmd,
          requiredNotesUnderCursor(osmd, handModeRef.current).map((note) => [note, CORRECT_COLOR]),
        )
        // Skip rest-only and tie-continuation-only positions -- extractExpectedEvents
        // does the same, so the cursor must land on the same positions it counted as
        // real events, or the cursor and the WaitEngine's event index fall out of sync.
        advanceToNextEvent(osmd)
        // Moved silently above, so the cursor element is placed once, here --
        // scrollCursorIntoView below reads its position.
        osmd.cursor.update()
        // The new position hasn't been attempted yet -- neutral, not alarming.
        landOnEvent(osmd, cursorIndexRef.current + 1)
        scrollToCursor(osmd)
      },
      reset: () => osmdRef.current?.cursor.reset(),
      syncNotes: (heldPitches: number[]) => {
        const osmd = osmdRef.current
        if (!osmd || !hasLoadedRef.current) {
          return
        }
        // Always recompute every note's color from the engine's actual held
        // state, rather than patching colors incrementally: correctly-held
        // notes are green, everything else stays neutral yellow until held.
        // A wrong keypress is shown precisely on the virtual keyboard instead
        // of vaguely reddening every other expected note here.
        colorNotes(
          osmd,
          requiredNotesUnderCursor(osmd, handModeRef.current).map((note) => [
            note,
            heldPitches.includes(noteToMidi(note)) ? CORRECT_COLOR : NEUTRAL_COLOR,
          ]),
        )
      },
      getCurrentMeasure: () => (osmdRef.current?.cursor.Iterator.CurrentMeasureIndex ?? 0) + 1,
      measureAtClientPoint: (clientX: number, clientY: number) => {
        const osmd = osmdRef.current
        const svg = containerRef.current?.querySelector('svg')
        if (!osmd || !hasLoadedRef.current || !svg) {
          return null
        }
        // Origin is the rendered SVG's own top-left, read live from
        // getBoundingClientRect() rather than the container's
        // offsetLeft/offsetTop (what OSMD's own demo code uses): the rect
        // already accounts for the container's padding, scroll mode's
        // horizontal scrollLeft, and the marginTop applyStableVerticalOffset
        // puts on the SVG -- all three shift the sheet relative to the
        // container and would otherwise each skew the lookup.
        const rect = svg.getBoundingClientRect()
        const unit = OSMD_PIXELS_PER_UNIT * osmd.Zoom
        if (!(unit > 0)) {
          return null
        }
        const point = new PointF2D((clientX - rect.left) / unit, (clientY - rect.top) / unit)
        const sourceMeasure = osmd.GraphicSheet?.GetNearestStaffEntry(point)?.parentMeasure?.parentSourceMeasure
        if (!sourceMeasure) {
          return null
        }
        // The measure's sequential position in the source list + 1, NOT
        // SourceMeasure.MeasureNumber (the number printed on the page, which a
        // pickup measure or an explicit numbering offset makes differ). Every
        // other measure number in the app counts this same way:
        // ExpectedEvent.measureNumber (CurrentMeasureIndex + 1),
        // getCurrentMeasure, and the indices
        // setSectionBounds hands to Min/MaxMeasureToDrawIndex.
        const index = (osmd.Sheet?.SourceMeasures ?? []).indexOf(sourceMeasure)
        return index < 0 ? null : index + 1
      },
      goToEventIndex: (targetIndex: number, bounds?: MeasureBounds | null) => {
        const osmd = osmdRef.current
        if (!osmd || !hasLoadedRef.current) {
          return
        }
        // A jump (in either direction) can leave positions colored by earlier
        // attempts (errors, partial chord progress, completed-and-green) that
        // would otherwise stay stuck forever, including positions the jump
        // skipped over entirely -- so every colored note in the piece goes back
        // to plain, and only the target position (below) gets the "current"
        // yellow.
        //
        // Read straight off noteColorsRef, which already tracks exactly the
        // notes that carry a color, rather than walking the cursor over the
        // whole piece to collect every note in it: the walk was O(all notes)
        // where this is O(colored notes), and it also fed thousands of
        // never-colored notes through colorNotes on every single jump.
        const clearAssignments: Array<[Note, string]> = Array.from(noteColorsRef.current.keys()).map((note) => [
          note,
          DEFAULT_COLOR,
        ])
        colorNotes(osmd, clearAssignments)
        eventNotesRef.current = new Map()
        pendingMarksRef.current = new Map()

        const walk = () => {
          // Silent walk: whatever places the cursor element afterwards
          // (show() below, or the crop's render) does it once.
          resetCursorSilently(osmd)
          let count = 0
          while (!osmd.cursor.Iterator.EndReached) {
            const notes = requiredNotesUnderCursor(osmd, handModeRef.current)
            if (notes.length > 0) {
              if (count === targetIndex) {
                break
              }
              count += 1
            }
            advanceCursorSilently(osmd)
          }
        }
        if (bounds === undefined) {
          walk()
        } else {
          withUncroppedCursor(osmd, walk)
        }
        landOnEvent(osmd, targetIndex)
        if (bounds !== undefined && !sameCrop(cropRef.current, bounds)) {
          // Colors the notes and places the cursor itself, once the new crop is drawn.
          applyCrop(osmd, bounds)
          return
        }
        osmd.cursor.show()
        scrollToCursor(osmd)
      },
      stepTo: (targetIndex: number) => {
        const osmd = osmdRef.current
        if (!osmd || !hasLoadedRef.current) {
          return
        }
        while (cursorIndexRef.current < targetIndex && !osmd.cursor.Iterator.EndReached) {
          advanceToNextEvent(osmd)
          if (osmd.cursor.Iterator.EndReached) {
            break
          }
          landOnEvent(osmd, cursorIndexRef.current + 1)
        }
      },
      markEvent: (index: number, mark: TempoMark) => {
        const osmd = osmdRef.current
        if (!osmd || !hasLoadedRef.current) {
          return
        }
        const color = TEMPO_MARK_COLORS[mark]
        const notes = eventNotesRef.current.get(index)
        if (notes) {
          colorNotes(
            osmd,
            notes.map((note) => [note, color]),
          )
        } else if (index > cursorIndexRef.current) {
          pendingMarksRef.current.set(index, color)
        }
      },
      followTime: (wholeNotes: number) => followTimeImpl(wholeNotes),
      setTimeline: (enabled: boolean) => {
        const osmd = osmdRef.current
        const container = containerRef.current
        if (!osmd || !hasLoadedRef.current || !container || layoutModeRef.current !== 'scroll') {
          return
        }
        if (enabled === (timelineRef.current !== null)) {
          return
        }
        const natural = naturalLayoutRef.current
        const planned = enabled && natural ? timelineLayoutFor(natural) : null
        const stableZoom = stableScrollZoomRef.current
        timelineZoomRef.current = null
        if (planned && natural && stableZoom !== null) {
          // A typical measure's width at zoom 1, from the planned speeds.
          const widths = [...natural.entries()]
            .map(([index, measure]) => measure.duration * (planned.pixelsPerWholeBySource.get(index) ?? planned.basePixelsPerWhole))
            .sort((a, b) => a - b)
          const typical = widths[Math.floor(widths.length / 2)]
          const ahead = container.clientWidth * (1 - SCROLL_MODE_LOOKAHEAD_FRACTION)
          const fitted = typical > 0 ? ahead / (TIMELINE_MEASURES_AHEAD * typical) : stableZoom
          timelineZoomRef.current = Math.min(stableZoom, Math.max(stableZoom * TIMELINE_MIN_ZOOM_RATIO, fitted))
        }
        const zoom = timelineZoomRef.current ?? stableZoom
        if (zoom !== null) {
          osmd.Zoom = zoom
        }
        const savedIterator = osmd.cursor.iterator
        const layout = renderTimeline(osmd, natural, planned, () => osmd.render())
        if (savedIterator) {
          osmd.cursor.iterator = savedIterator
        }
        timelineRef.current = layout
        timeLayoutRef.current = null
        applyStableVerticalOffset(container, scrollHeight())
        applyTimelineMargins(container, layout !== null)
        osmd.cursor.show()
        osmd.cursor.cursorElement.style.opacity = '0'
        reapplyColors(osmd)
        scrollToCursor(osmd)
      },
      setZoom: (value: number) => {
        const osmd = osmdRef.current
        if (!osmd || !hasLoadedRef.current) {
          return
        }
        osmd.Zoom = value
        osmd.render()
        if (containerRef.current) {
          applyTimelineMargins(containerRef.current, timelineRef.current !== null)
        }
        osmd.cursor.show()
        reapplyColors(osmd)
      },
      setSectionBounds: (startMeasure: number | null, endMeasure: number | null) => {
        const osmd = osmdRef.current
        if (!osmd || !hasLoadedRef.current) {
          return
        }
        const bounds =
          startMeasure !== null && endMeasure !== null ? { startMeasure, endMeasure } : null
        // Notably the whole-piece request every load ends with (Practice's
        // handleReady), which used to cost a second full render of the piece.
        if (sameCrop(cropRef.current, bounds)) {
          return
        }
        applyCrop(osmd, bounds)
      },
      setHandMode: (newHandMode: HandMode) => {
        // Plain synchronous ref write -- Practice.tsx calls this immediately
        // before its own goToEventIndex() (recoloring the whole piece from
        // the new hand's required notes), which must see the new hand mode
        // even though React hasn't re-rendered this component with the new
        // prop yet.
        handModeRef.current = newHandMode
      },
    }),
    [],
  )

  return (
    <div
      ref={containerRef}
      className={
        layoutMode === 'scroll'
          ? // No items-center here -- vertical centering is applied manually
            // (applyStableVerticalOffset, via the SVG's own marginTop) using
            // the whole piece's height as a stable anchor, not each render's
            // own bounding box; letting flexbox re-center per render is what
            // caused different training-mode sections to visibly sit at
            // different heights depending on their own ledger-line extremes.
            'min-h-0 flex-1 overflow-x-auto overflow-y-hidden rounded-lg border border-gray-200 bg-white p-4 shadow-sm'
          : 'min-h-0 flex-1 overflow-y-auto rounded-lg border border-gray-200 bg-white p-4 shadow-sm'
      }
    />
  )
})
