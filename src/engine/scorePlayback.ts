import type { OpenSheetMusicDisplay } from 'opensheetmusicdisplay'
import type { HandMode } from '../types/practice'
import { isTieContinuation, noteToMidi, openingTempoQuarterBpm, playableInstrument, targetStaffForHand } from './ScoreParser'

const DEFAULT_BPM = 120
// MusicXML/OSMD tempo (BPM) counts quarter notes per minute, and a whole note
// is 4 quarter notes -- so at 1 BPM a whole note would last 240 seconds.
const SECONDS_PER_WHOLE_NOTE_AT_ONE_BPM = 240

export interface TimedNote {
  pitches: number[]
  startSeconds: number
  durationSeconds: number
}

// One raw cursor step, decoupled from OSMD so the actual time math (handling
// a tempo that changes partway through the piece) can be unit-tested without
// a loaded score -- see scorePlayback.test.ts.
export interface RawTimelineStep {
  pitches: number[]
  timestampWholeNotes: number
  lengthWholeNotes: number
  bpm: number
}

function normalizeWrittenBpm(bpm: number): number {
  return bpm > 0 ? bpm : DEFAULT_BPM
}

// Converts raw cursor steps (each carrying its own absolute position and the
// tempo active there) into real playback seconds. Seconds are accumulated
// incrementally between consecutive steps, rather than multiplying the
// absolute timestamp by one constant tempo -- a piece with a tempo change
// partway through would otherwise play the back half at the wrong speed.
//
// The gap since the PREVIOUS step is the previous step's note ringing out, so
// it must use the tempo that was active back then, not the new step's tempo:
// a tempo instruction at this step's timestamp takes effect starting here, it
// doesn't apply retroactively to the note that just finished.
//
// `openingQuarterBpm`, when given, is the speed the piece's opening tempo is
// played at (the practice screen's tempo): every tempo in the piece is scaled
// by the same ratio, so a later tempo change keeps its proportion. Without it
// the score's own markings are played as written. `scoreOpeningBpm` is what
// that opening tempo is in the score (defaults to the first step's).
export function buildTimeline(
  steps: RawTimelineStep[],
  openingQuarterBpm?: number,
  scoreOpeningBpm?: number,
): TimedNote[] {
  const reference =
    scoreOpeningBpm && scoreOpeningBpm > 0 ? scoreOpeningBpm : normalizeWrittenBpm(steps[0]?.bpm ?? DEFAULT_BPM)
  const scale = openingQuarterBpm && openingQuarterBpm > 0 ? openingQuarterBpm / reference : 1
  const normalizeBpm = (bpm: number) => normalizeWrittenBpm(bpm) * scale
  const notes: TimedNote[] = []
  // Time starts at the first step, not at the top of the piece: a range that
  // begins at measure 21 must start sounding at once, not after 20 measures
  // of silence.
  let previousTimestamp = steps.length > 0 ? steps[0].timestampWholeNotes : 0
  let previousBpm = steps.length > 0 ? normalizeBpm(steps[0].bpm) : DEFAULT_BPM
  let elapsedSeconds = 0
  for (const step of steps) {
    const bpm = normalizeBpm(step.bpm)
    elapsedSeconds += (step.timestampWholeNotes - previousTimestamp) * (SECONDS_PER_WHOLE_NOTE_AT_ONE_BPM / previousBpm)
    previousTimestamp = step.timestampWholeNotes
    previousBpm = bpm
    if (step.pitches.length > 0) {
      notes.push({
        pitches: step.pitches,
        startSeconds: elapsedSeconds,
        durationSeconds: step.lengthWholeNotes * (SECONDS_PER_WHOLE_NOTE_AT_ONE_BPM / bpm),
      })
    }
  }
  return notes
}

export interface PlaybackRange {
  startMeasure: number // 1-based, sequential (Sheet.SourceMeasures index + 1)
  endMeasure: number // inclusive
}

// Walks a fresh, independent iterator (osmd.Sheet.MusicPartManager
// .getIterator()) instead of the shared osmd.cursor that PianoScore/WaitEngine
// use for the live practice position -- so previewing the score can never
// disturb the player's actual place, held notes, or coloring. It follows the
// hand mode: practising one hand, the preview plays that hand only, through
// the same staff choice (targetStaffForHand) as the practice filter, so a
// score with no unambiguous pair of hands still plays everything.
//
// The start is always passed explicitly. Called without one, getIterator()
// starts at Sheet.SelectionStart, which a section or loop crop rewrites to the
// first drawn measure -- so the preview silently followed whatever crop
// happened to be on screen. `range` (null = whole piece) is the only thing
// that decides what is played.
export function extractTimedNotes(
  osmd: OpenSheetMusicDisplay,
  range: PlaybackRange | null = null,
  handMode: HandMode = 'both',
  openingQuarterBpm?: number,
): TimedNote[] {
  const sheet = osmd.Sheet
  if (!sheet || sheet.SourceMeasures.length === 0) {
    return []
  }
  const lastIndex = sheet.SourceMeasures.length - 1
  const startIndex = range ? Math.min(Math.max(range.startMeasure - 1, 0), lastIndex) : 0
  const endIndex = range ? Math.min(Math.max(range.endMeasure - 1, startIndex), lastIndex) : lastIndex
  const instrument = playableInstrument(osmd)
  const targetStaff = targetStaffForHand(osmd, handMode)
  const iterator = sheet.MusicPartManager.getIterator(sheet.SourceMeasures[startIndex].AbsoluteTimestamp.clone())
  const steps: RawTimelineStep[] = []
  while (!iterator.EndReached && iterator.CurrentMeasureIndex <= endIndex) {
    const pitches = new Set<number>()
    let lengthWholeNotes = 0
    for (const entry of iterator.CurrentVoiceEntries) {
      for (const note of entry.Notes) {
        if (note.isRest() || isTieContinuation(note)) {
          continue
        }
        if (instrument && note.ParentStaff?.ParentInstrument !== instrument) {
          continue
        }
        if (targetStaff && note.ParentStaff !== targetStaff) {
          continue
        }
        pitches.add(noteToMidi(note))
        lengthWholeNotes = Math.max(lengthWholeNotes, note.Length.RealValue)
      }
    }
    steps.push({
      pitches: Array.from(pitches),
      timestampWholeNotes: iterator.CurrentSourceTimestamp.RealValue,
      lengthWholeNotes,
      bpm: iterator.CurrentBpm,
    })
    iterator.moveToNext()
  }
  return buildTimeline(steps, openingQuarterBpm, openingTempoQuarterBpm(osmd) ?? undefined)
}
