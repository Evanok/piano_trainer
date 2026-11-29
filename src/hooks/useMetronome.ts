import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  DEFAULT_METRONOME_SETTINGS,
  Metronome,
  bpmAtPercent,
  clampBpm,
  scoreTempoInCountedUnit,
  resolveMeter,
  type BeatAccent,
  type Meter,
  type MetronomeSettings,
} from '../engine/metronome'
import { loadPreference, savePreference } from '../engine/preferencesStore'

export interface MetronomeState {
  settings: MetronomeSettings
  updateSettings: (patch: Partial<MetronomeSettings>) => void
  /** The meter actually counted: the score's under 'score', else the forced one, or none. */
  meter: Meter | null
  /** The score's own tempo in the unit the bpm counts, null when it states none. */
  scoreBpm: number | null
  /** Sets the tempo to a share of the score's, and keeps that share for the next piece. */
  applyScorePercent: (percent: number) => void
  /** Whether it is ticking. */
  soundOn: boolean
  toggleSound: () => Promise<void>
  /** Registers a beat listener (the icon's flash); returns its unsubscribe. */
  subscribeBeat: (listener: (accent: BeatAccent) => void) => () => void
}

/**
 * The practice screen's one metronome. Its tempo is also the one the Play
 * preview plays at, so there is a single bpm to set. Settings persist per device; the sound being on does not.
 *
 * A piece that states its tempo starts at `scorePercent` of it (converted to
 * the counted unit), once per loaded tempo: a remount of the same piece (a
 * layout switch) keeps whatever the player has set since. A piece that states
 * none keeps the last tempo used.
 */
export function useMetronome(scoreMeter: Meter | null, scoreQuarterBpm: number | null): MetronomeState {
  const [settings, setSettings] = useState<MetronomeSettings>(() =>
    loadPreference('metronome', DEFAULT_METRONOME_SETTINGS),
  )
  const [soundOn, setSoundOn] = useState(false)
  const soundOnRef = useRef(false)
  const metronomeRef = useRef<Metronome | null>(null)
  const listenersRef = useRef(new Set<(accent: BeatAccent) => void>())
  const meter = useMemo(
    () => resolveMeter(settings.meter, scoreMeter),
    // A fresh object per render would restart the update effect on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [settings.meter, scoreMeter?.numerator, scoreMeter?.denominator],
  )

  const scoreBpm = scoreQuarterBpm === null ? null : scoreTempoInCountedUnit(scoreQuarterBpm, meter)

  // Keyed on the loaded tempo only: changing the meter or the share later must
  // not move a tempo the player has set by hand.
  useEffect(() => {
    if (scoreBpm !== null) {
      setSettings((current) => ({ ...current, bpm: bpmAtPercent(scoreBpm, current.scorePercent) }))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scoreQuarterBpm])

  const getMetronome = useCallback(() => {
    if (!metronomeRef.current) {
      const metronome = new Metronome(settings.bpm, meter, settings.volume)
      metronome.onBeat = (accent) => listenersRef.current.forEach((listener) => listener(accent))
      metronomeRef.current = metronome
    }
    return metronomeRef.current
    // Only the first call creates it; later settings arrive through update().
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    savePreference('metronome', settings)
  }, [settings])

  useEffect(() => {
    metronomeRef.current?.update(settings.bpm, meter, settings.volume)
  }, [settings.bpm, settings.volume, meter])

  useEffect(() => {
    return () => {
      metronomeRef.current?.dispose()
      metronomeRef.current = null
    }
  }, [])

  const updateSettings = useCallback((patch: Partial<MetronomeSettings>) => {
    setSettings((current) => ({
      ...current,
      ...patch,
      ...(patch.bpm !== undefined ? { bpm: clampBpm(patch.bpm) } : {}),
    }))
  }, [])

  const applyScorePercent = useCallback(
    (percent: number) => {
      setSettings((current) => ({
        ...current,
        scorePercent: percent,
        ...(scoreBpm !== null ? { bpm: bpmAtPercent(scoreBpm, percent) } : {}),
      }))
    },
    [scoreBpm],
  )

  const setSound = (on: boolean) => {
    soundOnRef.current = on
    setSoundOn(on)
  }

  const toggleSound = useCallback(async () => {
    const metronome = getMetronome()
    const next = !soundOnRef.current
    if (next) {
      setSound(await metronome.start())
    } else {
      metronome.stop()
      setSound(false)
    }
  }, [getMetronome])

  const subscribeBeat = useCallback((listener: (accent: BeatAccent) => void) => {
    listenersRef.current.add(listener)
    return () => {
      listenersRef.current.delete(listener)
    }
  }, [])

  return {
    settings,
    updateSettings,
    meter,
    scoreBpm,
    applyScorePercent,
    soundOn,
    toggleSound,
    subscribeBeat,
  }
}
