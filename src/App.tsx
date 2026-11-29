import { useCallback, useEffect, useRef, useState } from 'react'
import { Home } from './pages/Home'
import { Login } from './pages/Login'
import { ExerciseSetup, type ExerciseSetupDraft, type SetupTab } from './pages/ExerciseSetup'
import { ScoreLibrary } from './pages/ScoreLibrary'
import { Stats } from './pages/Stats'
import { Practice } from './pages/Practice'
import { ChordQuiz } from './pages/ChordQuiz'
import { IntervalQuiz } from './pages/IntervalQuiz'
import { RhythmQuiz } from './pages/RhythmQuiz'
import { DEFAULT_RHYTHM_SETTINGS } from './engine/rhythmQuiz'
import type { RhythmQuizSettings } from './types/rhythm'
import { NoteSequenceQuiz } from './pages/NoteSequenceQuiz'
import { ReadingQuiz } from './pages/ReadingQuiz'
import { End } from './pages/End'
import { createTrainingExercise } from './engine/trainingGenerator'
import { createHanonExercise } from './engine/hanonGenerator'
import { createOstinatoExercise } from './engine/ostinatoGenerator'
import { createPolyrhythmExercise } from './engine/polyrhythmGenerator'
import { adoptGuestLinkToken, clearToken, fetchAuthStatus, isGuest, subscribeAuthRequired } from './api/auth'
import { useMidi } from './hooks/useMidi'
import { stopAllBackingTrackAudio } from './hooks/useBackingTrack'
import type {
  KeyboardAssistMode,
  PracticeBackingTrack,
  PracticeKeySignature,
  PracticeSourceKind,
} from './types/practice'
import { exerciseSessionTitle } from './engine/sessionLog'
import { loadPreference, savePreference } from './engine/preferencesStore'
import type { ChordQuizSettings } from './types/chord'
import type { IntervalQuizSettings } from './types/interval'
import { DEFAULT_INTERVAL_SETTINGS } from './engine/intervalQuiz'
import type { ReadingQuizSettings } from './types/reading'
import type { NoteSequenceSettings } from './types/sequence'
import type { SessionSource, SessionStats } from './types/session'
import { DEFAULT_BROWSE_STATE, type CatalogBrowseState, type CatalogEntry } from './types/catalog'
import { parseRouteHash, routeHash, type AppRoute } from './engine/appRoute'
import { downloadScoreFile, fetchScoreEntry } from './api/catalog'
import type {
  ExerciseKind,
  ExerciseRequest,
  HanonSettings,
  OstinatoSettings,
  PolyrhythmSettings,
  TrainingExerciseSettings,
} from './types/training'

// Where a screen lives in the address bar. Practice and the End screen are at
// their score's address; a generated exercise or an unsaved upload cannot be
// rebuilt from one, so they point at the screen they were started from.
function routeOf(screen: Screen, source: SessionSource | null): AppRoute {
  if (screen === 'practice' || screen === 'end') {
    if (source?.kind === 'score') {
      return source.catalogId ? { screen: 'score', scoreId: source.catalogId } : { screen: 'score-library' }
    }
    return { screen: 'exercise-setup' }
  }
  return { screen }
}

function addressOf(route: AppRoute): string {
  return `${location.pathname}${location.search}${routeHash(route)}`
}

type Screen =
  | 'home'
  | 'exercise-setup'
  | 'score-library'
  | 'stats'
  | 'practice'
  | 'reading-quiz'
  | 'sequence-quiz'
  | 'chord-quiz'
  | 'interval-quiz'
  | 'rhythm-quiz'
  | 'end'

const DEFAULT_EXERCISE_SETTINGS: TrainingExerciseSettings = {
  handMode: 'right',
  accidentalMode: 'none',
  difficulty: 'easy',
  contentMode: 'notes',
  tonality: 'major',
  key: 'random',
  measureCount: 8,
  rightOctaveLow: 4,
  rightOctaveHigh: 5,
  leftOctaveLow: 2,
  leftOctaveHigh: 3,
}

const DEFAULT_READING_SETTINGS: ReadingQuizSettings = {
  answerMode: 'name',
  nameOrder: 'scale',
  clefMode: 'treble',
  ledgerLevel: 1,
  questionCount: 20,
  // Replaced by a fresh one per round in ReadingQuiz: a reading drill is only a
  // reading drill if the notes have not been seen in that order before.
  seed: 'reading',
}

const DEFAULT_NOTE_SEQUENCE_SETTINGS: NoteSequenceSettings = {
  // Downwards: the note ABOVE another is the one direction everybody already
  // knows by heart, musician or not.
  direction: 'down',
  distance: 'second',
  questionCount: 20,
  // Replaced by a fresh one per round in NoteSequenceQuiz, same as the reading
  // quiz: a round that always asks the same questions drills nothing.
  seed: 'sequence',
}

const DEFAULT_CHORD_SETTINGS: ChordQuizSettings = {
  // Naming the chord, not just its quality: that is the question a piece
  // written on chords actually asks. The quality and the played chord are added
  // on top of it from the setup screen (see ChordAnswerStep).
  answerSteps: ['root'],
  accidentalMode: 'none',
  // No signature to start with: the key is the rung after the chords are
  // readable in do major (see ChordKeyMode).
  keyMode: 'none',
  // Generated chords first: the catalog's material is the rung after (see ChordMaterial).
  material: 'generated',
  // Inverted from the start: root position alone makes naming the chord the
  // same question as naming the bottom note (see ChordStackMode).
  stackMode: 'all',
  clefMode: 'treble',
  questionCount: 20,
  // Replaced by a fresh one per round in ChordQuiz, same as the other drills.
  seed: 'chords',
}

const DEFAULT_POLYRHYTHM_SETTINGS: PolyrhythmSettings = {
  ratio: '3:2',
  pitches: 'single',
  key: 'C',
  measureCount: 8,
}

const DEFAULT_OSTINATO_SETTINGS: OstinatoSettings = {
  // Alberti under long right-hand notes: the first rung of independence, one
  // hand holding while the other keeps moving.
  pattern: 'alberti',
  melodyRhythm: 'easy',
  key: 'C',
  measureCount: 8,
}

const DEFAULT_HANON_SETTINGS: HanonSettings = {
  exerciseNumber: 1,
  handMode: 'both',
  key: 'C',
  octaveShift: 0,
  length: 'full',
}

/** The exercise screen's options that are shared by the two keyboard drills. */
interface ExerciseOptions {
  keyboardAssistMode: KeyboardAssistMode
  backingTrackEnabled: boolean
}

const DEFAULT_EXERCISE_OPTIONS: ExerciseOptions = {
  keyboardAssistMode: 'none',
  backingTrackEnabled: false,
}

/**
 * 'checking' only lasts one request. 'locked' shows the login screen; anything
 * else (no password configured, valid token, or an unreachable server) is
 * 'open' -- the API being down must not keep the player from practising, same
 * degradation the catalog already has.
 */
type AuthGate = 'checking' | 'locked' | 'open'

function App() {
  const [authGate, setAuthGate] = useState<AuthGate>('checking')
  // Read-only share-link session (see api/auth.ts). Held here rather than read
  // per screen so every screen agrees within one session, even though the
  // server is what actually enforces it.
  const [isGuestSession, setIsGuestSession] = useState(false)
  // Only the owner is ever told the guest token, and only when the server has a
  // guest password configured -- null means there is no link to hand out.
  const [guestToken, setGuestToken] = useState<string | null>(null)
  // The address the page was opened at decides the first screen, so a reload
  // stays where the player was. A score's address is opened once the auth
  // gate is known (`pendingScoreId`), since its file needs the token.
  const [initialRoute] = useState<AppRoute>(() => parseRouteHash(location.hash))
  const [screen, setScreen] = useState<Screen>(() => (initialRoute.screen === 'score' ? 'home' : initialRoute.screen))
  const [pendingScoreId, setPendingScoreId] = useState<string | null>(() =>
    initialRoute.screen === 'score' ? initialRoute.scoreId : null,
  )
  // Tracks the screen we already have a browser-history entry for. Lets the
  // effect below tell "screen changed via a fresh navigation" apart from
  // "screen already matches the current history entry" -- the latter covers
  // both the initial mount and a screen change just caused by popstate (see
  // below), so no duplicate/conflicting entry gets pushed in either case. A
  // ref's initial value is computed once per component instance (not once
  // per effect invocation), which is what keeps this correct under
  // StrictMode's deliberate double-invoke of effects on mount (main.tsx) --
  // both invocations compare against the same untouched initial value.
  const lastHistoryScreenRef = useRef<Screen | null>(initialRoute.screen === 'score' ? null : screen)
  // Set when the next screen change must replace the current history entry
  // instead of pushing one: opening the score an address named, which is
  // that same entry.
  const replaceHistoryRef = useRef(false)
  const [scoreFile, setScoreFile] = useState<File | null>(null)
  // Owned here (not inside ScoreLibrary) so it survives that component
  // unmounting when navigating away and back -- otherwise browsing the
  // catalog always resumed reset to page 1.
  // Also persisted across visits (see the effects below). The page is not: a
  // filter is a preference, a page number is only a position in a listing that
  // may have changed since.
  const [catalogBrowseState, setCatalogBrowseState] = useState<CatalogBrowseState>(() => ({
    ...loadPreference('catalog-browse', DEFAULT_BROWSE_STATE),
    page: 1,
  }))
  const handleCatalogBrowseChange = useCallback((state: CatalogBrowseState) => {
    setCatalogBrowseState(state)
  }, [])
  const [practiceSourceKind, setPracticeSourceKind] = useState<PracticeSourceKind>('score')
  const [keyboardAssistMode, setKeyboardAssistMode] = useState<KeyboardAssistMode>('learning')
  const [practiceBackingTrack, setPracticeBackingTrack] = useState<PracticeBackingTrack | null>(null)
  const [practiceKeySignature, setPracticeKeySignature] = useState<PracticeKeySignature | null>(null)
  const [exerciseKind, setExerciseKind] = useState<ExerciseKind>('generated')
  // Which tab ExerciseSetup opens on. Separate from exerciseKind because the
  // reading quiz is a tab there but not an ExerciseKind, and kept here because
  // ExerciseSetup is remounted from scratch on every visit.
  // Every exercise setting below starts from what this device last used, so
  // the setup screen reopens as it was left, reload included.
  const [setupTab, setSetupTab] = useState<SetupTab>(() => loadPreference<SetupTab>('setup-tab', 'generated'))
  const [exerciseSettings, setExerciseSettings] = useState<TrainingExerciseSettings>(() =>
    loadPreference('exercise-training', DEFAULT_EXERCISE_SETTINGS),
  )
  const [hanonSettings, setHanonSettings] = useState<HanonSettings>(() =>
    loadPreference('exercise-hanon', DEFAULT_HANON_SETTINGS),
  )
  const [ostinatoSettings, setOstinatoSettings] = useState<OstinatoSettings>(() =>
    loadPreference('exercise-ostinato', DEFAULT_OSTINATO_SETTINGS),
  )
  const [polyrhythmSettings, setPolyrhythmSettings] = useState<PolyrhythmSettings>(() =>
    loadPreference('exercise-polyrhythm', DEFAULT_POLYRHYTHM_SETTINGS),
  )
  const [initialExerciseOptions] = useState(() => loadPreference('exercise-options', DEFAULT_EXERCISE_OPTIONS))
  const [exerciseKeyboardAssistMode, setExerciseKeyboardAssistMode] = useState<KeyboardAssistMode>(
    initialExerciseOptions.keyboardAssistMode,
  )
  const [exerciseBackingTrackEnabled, setExerciseBackingTrackEnabled] = useState(
    initialExerciseOptions.backingTrackEnabled,
  )
  const [readingSettings, setReadingSettings] = useState<ReadingQuizSettings>(() =>
    loadPreference('reading', DEFAULT_READING_SETTINGS),
  )
  const [sequenceSettings, setSequenceSettings] = useState<NoteSequenceSettings>(() =>
    loadPreference('sequence', DEFAULT_NOTE_SEQUENCE_SETTINGS),
  )
  const [chordSettings, setChordSettings] = useState<ChordQuizSettings>(() =>
    loadPreference('chords', DEFAULT_CHORD_SETTINGS),
  )
  const [intervalSettings, setIntervalSettings] = useState<IntervalQuizSettings>(() =>
    loadPreference('intervals', DEFAULT_INTERVAL_SETTINGS),
  )
  const [rhythmSettings, setRhythmSettings] = useState<RhythmQuizSettings>(() =>
    loadPreference('rhythm', DEFAULT_RHYTHM_SETTINGS),
  )

  useEffect(() => savePreference('catalog-browse', catalogBrowseState), [catalogBrowseState])
  useEffect(() => savePreference('setup-tab', setupTab), [setupTab])
  useEffect(() => savePreference('exercise-training', exerciseSettings), [exerciseSettings])
  useEffect(() => savePreference('exercise-hanon', hanonSettings), [hanonSettings])
  useEffect(() => savePreference('exercise-ostinato', ostinatoSettings), [ostinatoSettings])
  useEffect(() => savePreference('exercise-polyrhythm', polyrhythmSettings), [polyrhythmSettings])
  useEffect(
    () =>
      savePreference<ExerciseOptions>('exercise-options', {
        keyboardAssistMode: exerciseKeyboardAssistMode,
        backingTrackEnabled: exerciseBackingTrackEnabled,
      }),
    [exerciseKeyboardAssistMode, exerciseBackingTrackEnabled],
  )
  useEffect(() => savePreference('reading', readingSettings), [readingSettings])
  useEffect(() => savePreference('sequence', sequenceSettings), [sequenceSettings])
  useEffect(() => savePreference('chords', chordSettings), [chordSettings])
  useEffect(() => savePreference('intervals', intervalSettings), [intervalSettings])
  useEffect(() => savePreference('rhythm', rhythmSettings), [rhythmSettings])

  const handleExerciseSetupChange = useCallback((draft: ExerciseSetupDraft) => {
    setExerciseSettings(draft.training)
    setHanonSettings(draft.hanon)
    setOstinatoSettings(draft.ostinato)
    setPolyrhythmSettings(draft.polyrhythm)
    setExerciseKeyboardAssistMode(draft.keyboardAssistMode)
    setExerciseBackingTrackEnabled(draft.backingTrackEnabled)
    setReadingSettings(draft.reading)
    setSequenceSettings(draft.sequence)
    setChordSettings(draft.chords)
    setIntervalSettings(draft.intervals)
    setRhythmSettings(draft.rhythm)
  }, [])
  const [sessionStats, setSessionStats] = useState<SessionStats | null>(null)
  // Describes what the next practice session is of. Built here rather than in
  // Practice because only App knows where the file came from -- a catalog entry,
  // a one-off upload, or a generator it just ran.
  const [sessionSource, setSessionSource] = useState<SessionSource | null>(null)

  const { devices, selectedDeviceId, selectDevice, isSupported, error, onNoteEvent } = useMidi()

  // Asked once on mount, and again after a successful login.
  const refreshAuthGate = useCallback(async () => {
    try {
      const status = await fetchAuthStatus()
      if (status.required && !status.authenticated) {
        // A stored token the server no longer accepts (password changed, or a
        // revoked guest link) would otherwise keep failing every request
        // silently.
        clearToken()
        setIsGuestSession(false)
        setGuestToken(null)
        setAuthGate('locked')
        return
      }
      setIsGuestSession(status.role === 'guest')
      setGuestToken(status.guestToken)
      setAuthGate('open')
    } catch {
      // Unreachable server: fall back to what this device last knew about
      // itself, so an offline guest still gets the read-only screens rather
      // than the owner's.
      setIsGuestSession(isGuest())
      setAuthGate('open')
    }
  }, [])

  useEffect(() => {
    // Synchronously, before the first request goes out: a share link is only a
    // token in the address bar until this stores it.
    adoptGuestLinkToken()
    void refreshAuthGate()
    return subscribeAuthRequired(() => setAuthGate('locked'))
  }, [refreshAuthGate])

  // The catalog score currently open, read by the popstate listener below
  // (registered once, so it cannot read the state directly).
  const openScoreIdRef = useRef<string | null>(null)
  openScoreIdRef.current = sessionSource?.kind === 'score' ? sessionSource.catalogId : null

  // Establishes the base history entry for the app's current screen (so the
  // very first back-press has something defined to land on) and listens for
  // the user actually using the browser's back/forward buttons -- without
  // this, the whole app sits in one single history entry and back/forward
  // leaves the app instead of moving between screens.
  useEffect(() => {
    if (pendingScoreId === null) {
      history.replaceState({ screen }, '', addressOf(routeOf(screen, sessionSource)))
    }
    const onPopState = (event: PopStateEvent) => {
      const stateScreen = (event.state as { screen?: Screen } | null)?.screen ?? null
      const route = parseRouteHash(location.hash)
      // An entry naming a score that is no longer loaded (or an address typed
      // in by hand) opens it again rather than landing on an empty screen.
      if (
        route.screen === 'score' &&
        (stateScreen === null ||
          ((stateScreen === 'practice' || stateScreen === 'end') && openScoreIdRef.current !== route.scoreId))
      ) {
        setPendingScoreId(route.scoreId)
        return
      }
      const nextScreen = stateScreen ?? (route.screen === 'score' ? 'home' : route.screen)
      // Set before setScreen so the effect below sees them already in sync
      // on its next run and skips re-pushing what the browser just
      // navigated to.
      lastHistoryScreenRef.current = nextScreen
      setScreen(nextScreen)
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Every *forward* screen change (any of the existing setScreen(...) call
  // sites below, all unmodified) gets its own history entry, pushed here in
  // one place rather than at each call site, at the screen's own address.
  useEffect(() => {
    if (pendingScoreId !== null || lastHistoryScreenRef.current === screen) {
      return
    }
    lastHistoryScreenRef.current = screen
    const address = addressOf(routeOf(screen, sessionSource))
    if (replaceHistoryRef.current) {
      replaceHistoryRef.current = false
      history.replaceState({ screen }, '', address)
    } else {
      history.pushState({ screen }, '', address)
    }
  }, [screen, sessionSource, pendingScoreId])

  // Safety net: only Practice ever plays a backing track, so any screen other
  // than practice should never have one running. A normal unmount already
  // stops it (see useBackingTrack's own cleanup), but this catches anything
  // that slips past that -- a leaked loop can't outlive its own screen.
  useEffect(() => {
    if (screen !== 'practice') {
      stopAllBackingTrackAudio()
    }
  }, [screen])

  const handleFileLoaded = useCallback(
    (
      file: File,
      source: SessionSource,
      sourceKind: PracticeSourceKind = 'score',
      assistMode?: KeyboardAssistMode,
      backingTrack: PracticeBackingTrack | null = null,
      keySignature: PracticeKeySignature | null = null,
    ) => {
      setScoreFile(file)
      setSessionSource(source)
      setPracticeSourceKind(sourceKind)
      setKeyboardAssistMode(assistMode ?? (sourceKind === 'generated-training' ? 'none' : 'learning'))
      setPracticeBackingTrack(sourceKind === 'generated-training' ? backingTrack : null)
      setPracticeKeySignature(sourceKind === 'generated-training' ? keySignature : null)
      setScreen('practice')
    },
    [],
  )

  // A score picked from the library carries its catalog entry; a one-off upload
  // that failed to save has none, so its file name is the only name it has.
  const handleScoreLoaded = useCallback(
    (file: File, entry?: CatalogEntry) => {
      handleFileLoaded(file, {
        kind: 'score',
        title: entry?.title ?? file.name,
        scoreName: file.name,
        catalogId: entry?.id ?? null,
      })
    },
    [handleFileLoaded],
  )

  // Opens the score an address named (a reload, back/forward onto it), once
  // the auth gate says requests can go out. A score that cannot be opened
  // (deleted, offline) falls back to the catalog.
  useEffect(() => {
    if (pendingScoreId === null || authGate !== 'open') {
      return
    }
    let cancelled = false
    const finish = () => {
      replaceHistoryRef.current = true
      lastHistoryScreenRef.current = null
      setPendingScoreId(null)
    }
    fetchScoreEntry(pendingScoreId)
      .then(async (entry) => {
        const file = await downloadScoreFile(entry)
        if (!cancelled) {
          finish()
          handleScoreLoaded(file, entry)
        }
      })
      .catch(() => {
        if (!cancelled) {
          finish()
          setScreen('score-library')
        }
      })
    return () => {
      cancelled = true
    }
  }, [pendingScoreId, authGate, handleScoreLoaded])

  const startExercise = useCallback(
    (request: ExerciseRequest, assistMode: KeyboardAssistMode, backingTrackEnabled: boolean) => {
      // Hanon is deterministic on purpose -- no seed, so the same settings
      // always give the same exercise. Generated drills re-roll every time.
      const exercise =
        request.kind === 'hanon'
          ? createHanonExercise(request.settings)
          : request.kind === 'ostinato'
            ? createOstinatoExercise(request.settings, String(Date.now()))
            : request.kind === 'polyrhythm'
              ? createPolyrhythmExercise(request.settings, String(Date.now()))
              : createTrainingExercise({ ...request.settings, seed: String(Date.now()) })
      const backingTrack = backingTrackEnabled
        ? { enabled: true, keyName: exercise.keyName, tonicPitchClass: exercise.tonicPitchClass }
        : null

      setExerciseKind(request.kind)
      if (request.kind === 'hanon') {
        setHanonSettings(request.settings)
      } else if (request.kind === 'ostinato') {
        setOstinatoSettings(request.settings)
      } else if (request.kind === 'polyrhythm') {
        setPolyrhythmSettings(request.settings)
      } else {
        setExerciseSettings(request.settings)
      }
      setExerciseKeyboardAssistMode(assistMode)
      setExerciseBackingTrackEnabled(backingTrackEnabled)
      handleFileLoaded(
        exercise.file,
        {
          kind: 'exercise',
          title: exerciseSessionTitle(request, exercise.keyName),
          exercise: request,
          keyName: exercise.keyName,
        },
        'generated-training',
        assistMode,
        backingTrack,
        {
          keyName: exercise.keyName,
          accidentalsLabel: exercise.accidentalsLabel,
        },
      )
    },
    [handleFileLoaded],
  )

  const handleComplete = useCallback((stats: SessionStats) => {
    setSessionStats(stats)
    setScreen('end')
  }, [])

  const handleBackToHome = useCallback(() => {
    setScoreFile(null)
    setPracticeBackingTrack(null)
    setPracticeKeySignature(null)
    setSessionStats(null)
    setScreen('home')
  }, [])

  // Same cleanup as handleBackToHome, but lands directly in the catalog
  // instead of the intent menu -- the catalogSearch/catalogDifficulty/
  // catalogFavoritesOnly/catalogPage state is untouched, so browsing resumes
  // where it was left off.
  const handleBackToCatalog = useCallback(() => {
    setScoreFile(null)
    setPracticeBackingTrack(null)
    setPracticeKeySignature(null)
    setSessionStats(null)
    setScreen('score-library')
  }, [])

  // scoreFile/practiceSourceKind/etc. are still exactly what they were for
  // the session that just ended -- re-entering Practice with them unchanged
  // is a plain replay, no re-fetch from the catalog needed.
  const handleReplayScore = useCallback(() => {
    setSessionStats(null)
    setScreen('practice')
  }, [])

  const handleNextExercise = useCallback(() => {
    setSessionStats(null)
    // A generated drill re-rolls; Hanon walks up the book instead, since
    // replaying the identical score is what "Back to start" already does.
    const request: ExerciseRequest =
      exerciseKind === 'hanon'
        ? { kind: 'hanon', settings: { ...hanonSettings, exerciseNumber: Math.min(hanonSettings.exerciseNumber + 1, 20) } }
        : exerciseKind === 'ostinato'
          ? { kind: 'ostinato', settings: ostinatoSettings }
          : exerciseKind === 'polyrhythm'
            ? { kind: 'polyrhythm', settings: polyrhythmSettings }
            : { kind: 'generated', settings: exerciseSettings }
    startExercise(request, exerciseKeyboardAssistMode, exerciseBackingTrackEnabled)
  }, [
    exerciseBackingTrackEnabled,
    exerciseKeyboardAssistMode,
    exerciseKind,
    exerciseSettings,
    hanonSettings,
    ostinatoSettings,
    polyrhythmSettings,
    startExercise,
  ])

  const startReadingQuiz = useCallback((settings: ReadingQuizSettings) => {
    setReadingSettings(settings)
    setScreen('reading-quiz')
  }, [])

  const startNoteSequenceQuiz = useCallback((settings: NoteSequenceSettings) => {
    setSequenceSettings(settings)
    setScreen('sequence-quiz')
  }, [])

  const startChordQuiz = useCallback((settings: ChordQuizSettings) => {
    setChordSettings(settings)
    setScreen('chord-quiz')
  }, [])

  const startIntervalQuiz = useCallback((settings: IntervalQuizSettings) => {
    setIntervalSettings(settings)
    setScreen('interval-quiz')
  }, [])

  const startRhythmQuiz = useCallback((settings: RhythmQuizSettings) => {
    setRhythmSettings(settings)
    setScreen('rhythm-quiz')
  }, [])

  const handleChangeExerciseSettings = useCallback(() => {
    setScoreFile(null)
    setPracticeBackingTrack(null)
    setPracticeKeySignature(null)
    setSessionStats(null)
    setScreen('exercise-setup')
  }, [])

  if (authGate === 'checking') {
    return <div className="min-h-screen" />
  }

  if (authGate === 'locked') {
    return <Login onAuthenticated={() => void refreshAuthGate()} />
  }

  if (pendingScoreId !== null) {
    return <div className="grid min-h-screen place-items-center text-sm text-gray-500">Opening the score...</div>
  }

  if (screen === 'exercise-setup') {
    return (
      <ExerciseSetup
        devices={devices}
        selectedDeviceId={selectedDeviceId}
        onSelectDevice={selectDevice}
        isSupported={isSupported}
        midiError={error}
        initialTab={setupTab}
        initialSettings={exerciseSettings}
        initialHanonSettings={hanonSettings}
        initialOstinatoSettings={ostinatoSettings}
        initialPolyrhythmSettings={polyrhythmSettings}
        initialKeyboardAssistMode={exerciseKeyboardAssistMode}
        initialBackingTrackEnabled={exerciseBackingTrackEnabled}
        onExerciseReady={startExercise}
        initialReadingSettings={readingSettings}
        onReadingReady={startReadingQuiz}
        initialSequenceSettings={sequenceSettings}
        onSequenceReady={startNoteSequenceQuiz}
        initialChordSettings={chordSettings}
        onChordReady={startChordQuiz}
        initialIntervalSettings={intervalSettings}
        onIntervalReady={startIntervalQuiz}
        initialRhythmSettings={rhythmSettings}
        onRhythmReady={startRhythmQuiz}
        onTabChange={setSetupTab}
        onSettingsChange={handleExerciseSetupChange}
        onBack={handleBackToHome}
      />
    )
  }

  if (screen === 'reading-quiz') {
    return <ReadingQuiz settings={readingSettings} onBack={() => setScreen('exercise-setup')} />
  }

  if (screen === 'sequence-quiz') {
    return <NoteSequenceQuiz settings={sequenceSettings} onBack={() => setScreen('exercise-setup')} />
  }

  if (screen === 'rhythm-quiz') {
    return <RhythmQuiz settings={rhythmSettings} onBack={() => setScreen('exercise-setup')} />
  }

  if (screen === 'interval-quiz') {
    return <IntervalQuiz settings={intervalSettings} onBack={() => setScreen('exercise-setup')} />
  }

  if (screen === 'chord-quiz') {
    return (
      <ChordQuiz
        settings={chordSettings}
        onNoteEvent={onNoteEvent}
        devices={devices}
        selectedDeviceId={selectedDeviceId}
        onSelectDevice={selectDevice}
        isSupported={isSupported}
        midiError={error}
        onBack={() => setScreen('exercise-setup')}
      />
    )
  }

  if (screen === 'score-library') {
    return (
      <ScoreLibrary
        devices={devices}
        selectedDeviceId={selectedDeviceId}
        onSelectDevice={selectDevice}
        isSupported={isSupported}
        midiError={error}
        onFileLoaded={handleScoreLoaded}
        onBack={handleBackToHome}
        initialBrowseState={catalogBrowseState}
        onBrowseStateChange={handleCatalogBrowseChange}
      />
    )
  }

  if (screen === 'stats') {
    return <Stats onBack={handleBackToHome} />
  }

  if (screen === 'practice' && scoreFile && sessionSource) {
    return (
      <Practice
        scoreFile={scoreFile}
        sourceKind={practiceSourceKind}
        sessionSource={sessionSource}
        keyboardAssistMode={keyboardAssistMode}
        backingTrack={practiceBackingTrack}
        keySignature={practiceKeySignature}
        onNoteEvent={onNoteEvent}
        onComplete={handleComplete}
        onBack={handleBackToHome}
        onBackToCatalog={practiceSourceKind === 'score' ? handleBackToCatalog : undefined}
        onExerciseSettings={practiceSourceKind === 'generated-training' ? handleChangeExerciseSettings : undefined}
      />
    )
  }

  if (screen === 'end' && sessionStats) {
    const isExerciseSession = practiceSourceKind === 'generated-training'
    return (
      <End
        stats={sessionStats}
        onHome={handleBackToHome}
        onNextExercise={isExerciseSession ? handleNextExercise : undefined}
        onChangeSettings={isExerciseSession ? handleChangeExerciseSettings : undefined}
        onReplay={!isExerciseSession ? handleReplayScore : undefined}
        onBackToCatalog={!isExerciseSession ? handleBackToCatalog : undefined}
      />
    )
  }

  return (
    <Home
      onStartExercise={() => setScreen('exercise-setup')}
      onPracticeScore={() => setScreen('score-library')}
      onViewStats={() => setScreen('stats')}
      isGuestSession={isGuestSession}
      guestToken={guestToken}
    />
  )
}

export default App
