import { VolumeIcon } from './icons'
import { DEFAULT_PLAYBACK_VOLUME } from '../engine/scoreSynth'
import { stopTouch, usePopover } from '../hooks/usePopover'

interface PlaybackVolumeControlProps {
  /** Icon-only button for the one-row mobile header. */
  compact?: boolean
  /** Slider position, 0 to 100; 50 is the synth's original level. */
  volume: number
  onVolumeChange: (volume: number) => void
}

/**
 * The volume of the "Play" preview, beside its button. A panel rather than an
 * inline slider because the mobile header has no width to spare. Changes apply
 * while the preview plays, so it can be set by ear.
 */
export function PlaybackVolumeControl({ compact = false, volume, onVolumeChange }: PlaybackVolumeControlProps) {
  const { isOpen, setIsOpen, rootRef } = usePopover()
  const level = volume === 0 ? 0 : volume < DEFAULT_PLAYBACK_VOLUME ? 1 : 2

  return (
    <div ref={rootRef} className="relative shrink-0" onTouchStart={stopTouch}>
      <button
        type="button"
        onClick={() => setIsOpen((open) => !open)}
        aria-label="Playback volume"
        aria-expanded={isOpen}
        title={`Playback volume: ${volume}%`}
        className={
          compact
            ? 'rounded-md p-2 text-gray-600 hover:bg-gray-100'
            : 'flex items-center rounded-md border border-gray-300 bg-white px-2 py-1 text-gray-600 hover:bg-gray-50'
        }
      >
        <VolumeIcon level={level} className={compact ? 'h-5 w-5' : 'h-4 w-4 my-0.5'} />
      </button>

      {isOpen && (
        <div className="absolute right-0 top-full z-50 mt-2 w-64 rounded-lg border border-gray-200 bg-white p-3 text-sm text-gray-700 shadow-xl">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium">Playback volume</span>
            <span className="tabular-nums text-gray-500">{volume}%</span>
          </div>
          <div className="mt-3 flex items-center gap-2">
            <button
              type="button"
              onClick={() => onVolumeChange(0)}
              aria-label="Mute"
              className="rounded-md p-1 text-gray-500 hover:bg-gray-100"
            >
              <VolumeIcon level={0} className="h-4 w-4" />
            </button>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={volume}
              onChange={(e) => onVolumeChange(Number(e.target.value))}
              aria-label="Playback volume"
              className="min-w-0 flex-1"
            />
          </div>
          {volume !== DEFAULT_PLAYBACK_VOLUME && (
            <button
              type="button"
              onClick={() => onVolumeChange(DEFAULT_PLAYBACK_VOLUME)}
              className="mt-2 text-xs text-indigo-600 hover:underline"
            >
              Reset to {DEFAULT_PLAYBACK_VOLUME}%
            </button>
          )}
        </div>
      )}
    </div>
  )
}
