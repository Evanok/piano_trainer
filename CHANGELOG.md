# Changelog

History of shipped work on Piano Trainer, newest first. `CLAUDE.md` only describes the
current state of the project. Entries before 2026-11-01 were reconstructed
from `git log` (one line per change; the commits have the details).

Add new entries at the top: `## <Title> (YYYY-MM-DD)`.

## Tempo mode removed (2026-11-28)

- The auto-scroll (tempo mode) is gone: none of its three versions was usable in practice. Removed: the Auto-scroll control and its Start/Stop, the timing judge (`TempoEngine`), the playhead and the time-proportional layout (`playhead.ts`, `timelineLayout.ts`, `timelineOsmd.ts`), their hooks in `PianoScore` (`stepTo`, `markEvent`, `followTime`, `setTimeline`), the Rhythm card on the End screen and `tempo` on session records (old records keep the field on disk, it is ignored), and the metronome's run grid (anchoring and muting windows).
- The mode and hand selects drop their focus once changed. After picking a mode with the mouse, the focused select swallowed the `o`/`k` dev keys (and Space or Enter), so the score did not move.
- The `o`/`k` dev keys also work while a slider (zoom, volume, tempo) or a checkbox has the focus. Only a text field or a select still swallows them.
- Kept: the metronome, the tempo read from the score with its 50 to 100% buttons, Play at that tempo with its volume, the resize refit, the screen addresses, and OSMD 2.3.1. The `o`/`k` dev keys are back to Wait Mode only.

## Play follows the practice tempo (2026-11-28)

- The Play preview used the score's own tempo markings and ignored the practice tempo, so picking 50% under auto-scroll still played the passage at full speed. It now plays the opening tempo at the tempo shared by auto-scroll and the metronome (percentage buttons included), and scales any later tempo change by the same ratio (`buildTimeline`'s `openingQuarterBpm`). The bpm counts the meter's unit (eighths in 6/8) and is converted to quarters for the synth.

## Every screen has an address, a reload stays on the score (2026-11-28)

- The address bar now names the screen (`#/scores/<id>`, `#/scores`, `#/exercises`, `#/exercises/chords`, `#/stats`, ...), so reloading the page reopens the score being practised instead of going back to Home, and back/forward reopen a score that is no longer loaded. Still no router: `engine/appRoute.ts` only translates `App`'s screen to and from the hash.
- New `GET /api/scores/:id` (one entry's metadata, allowed for guests) so a score can be reopened from its id alone.
- A generated exercise and an unsaved upload cannot be rebuilt from an address, so their practice screen points at the exercise setup or the catalog.

## Scroll layout refits to the room it has, playhead and cursor fixes (2026-11-28)

- Showing or hiding the virtual keyboard (or rotating the phone) now re-centres the scrolling score and redraws it at the zoom that fits the new height (`ResizeObserver` in `PianoScore`, `refitScroll`). It used to stay at the size and position fitted at load. A redraw only happens past a 3% zoom change, since it costs up to a second on a phone.
- The auto-scroll line is now a solid blue bar with a trailing glow, like Simply Piano's playhead. The thin translucent line read as decoration.
- OSMD's own cursor image (a translucent green bar) is hidden in CSS for good. An inline `opacity: 0` was the only thing hiding it, and a green band over the current note was reported after a long press.

## Volume control for the Play preview (2026-11-28)

- A speaker button beside Play (desktop and mobile header) opens a slider for the preview's volume. 50% is the
  level the preview always had, 100% is about 2.8 times louder, and a compressor keeps dense chords from
  distorting at the top. The change applies while the preview plays, and the setting is kept per device
  (`playback` preference).

## Auto-scroll: score laid out in time under a fixed line (2026-11-24)

- While auto-scroll is on, the score is laid out in proportion to time, at one scale for the whole piece, and
  slides at a constant speed under a fixed vertical line: a note is played as it crosses it (Simply Piano). The
  count-in scrolls the first note in from the right onto the line on the beat. The fading notes are gone.
- No collisions by construction, with tight spacing: each note gets its own ink (head, accidental, dot, flag)
  plus a small padding before the next one. The piece has one base speed (the one four measures in five fit
  at) and only denser measures scroll faster, so a single run of 32nds no longer stretches the whole piece.
  Pieces are 1.2 to 2.8 times their ordinary width, and the auto-scroll zoom shows about 2.5 measures ahead.
- Done in OSMD's layout pass (measure widths, then each onset's tick context), so slurs, dynamics and fingerings
  follow the notes. Measure widths are corrected over a couple of renders because OSMD stretches them by an
  undocumented factor. Measured on seven catalog scores: 0ms between where a note is and when it is due.

## Auto-scroll: notes fade in instead of a playhead (2026-11-16)

- The moving band is gone. Upcoming notes are dimmed, and each one comes up to full opacity over the beat before
  it is due, then takes its result's color. The band either missed mid-measure notes (constant speed per measure)
  or sped up and slowed down (note to note), since engraving does not space notes by duration.
- The score scrolls at a constant speed inside each measure again.
- Forcing proportional spacing into OSMD was prototyped (aligned to 0ms on six catalog scores) and set aside: it
  needs very wide measures on dense pieces and patches OSMD internals.

## OSMD 2.3.1 (2026-11-16)

- `opensheetmusicdisplay` 2.1.0 to 2.3.1: rendering fixes (overlaps, barlines, dynamics, single horizontal
  staffline), and its optional native `gl` dependency is gone (60 fewer packages, no node-gyp build).
- No code change needed. Checked in headless Chromium against 2.1.0 on two catalog scores: full playthroughs
  (both hands, each hand), loop with jumps inside and outside it, back to start, sudden death and retry, Page
  free, all identical, with no console warning. The notehead is now a single SVG path instead of a group
  around one, which the coloring already handled. The score tempo reading still matches all 287 local files.

## Auto-scroll fixes and tempo from the score (2026-11-16)

- The playhead passes over every note exactly at its time. It moved at a constant speed per measure, which put it
  up to 400ms off mid-measure notes at 50 bpm, so notes played on the band were judged wrong (worse the slower).
- The timing windows are a share of the beat (36% to be counted, 14% to be on time, same as before at 120 bpm),
  so a slow tempo is as forgiving in rhythm as a fast one.
- The keyboard and cursor follow the rhythm: a note lights up when its window opens, not as soon as the previous
  note is played.
- The tempo starts at the score's own (metronome mark converted from its beat unit, or `<sound tempo>`), at a
  share picked with 50 to 100% buttons under the tempo (default 100%, kept per device).

## Tempo mode: auto-scroll (2026-11-16)

- New "Auto-scroll" control in the practice header, apart from the metronome so it is used with or without the
  click: the score moves by itself at the tempo and every note is judged on its timing instead of the score waiting for it. Works in Scroll,
  Scroll loop and Sudden death; not in Page free. Its panel has its own tempo field, but the tempo is one value
  shared with the metronome, so turning the click on mid-run is always in time; the beat unit follows the
  metronome's time signature (eighths in 6/8).
- Start/Stop in the header (Space on desktop), then one bar of count-in, heard even with the metronome off. A
  soft band over the staves is the playhead, held at the usual look-ahead point. It moves at a constant speed
  inside each measure, from one downbeat to the next (`engine/playhead.ts`): following each note's engraved x
  made it speed up and slow down, since notation does not space notes in proportion to their duration.
- Each note is on time within 70 ms, early or late within 180 ms, otherwise missed (`TempoEngine`, pure and
  unit-tested); a chord is judged by its worst note. On the score: green on time, orange off the beat, red missed.
- Scroll loop counts each pass in again with one bar on the same grid (heard even with the click off);
  Sudden death stops at the first missed or wrong note, and Retry starts a new run. Any jump, mode, hand or loop change stops the run.
- The End screen gets a Rhythm card (on time / early / late / missed and the average lean ahead of or behind the
  beat), also stored on the session record as `tempo`. The exercise card drops its reaction times when there are
  none (a tempo run has none).
- The metronome's state moved to `useMetronome` so the panel and the tempo mode share one instance and one grid.

## Metronome on the practice screen (2026-11-16)

- A metronome icon in the practice header (desktop and mobile, every mode, scores and exercises) opens a small
  panel: start/stop, tempo (30-240 bpm, field, -/+ steppers, slider, tap tempo), time signature, volume.
- The time signature follows the score's opening one by default (`openingMeter`), or is forced to 2/4, 3/4,
  4/4, 6/8 or no accent. Compound meters (6/8, 9/8, 12/8) click every eighth, strong on 1 and lighter at the
  start of each group of three, and the bpm then counts eighths. The icon flashes on each beat and shows the tempo while running.
- Clicks are scheduled on the Web Audio clock with a short lookahead (`engine/metronome.ts`), not fired from
  timers, so they stay steady through main-thread work; a freeze longer than the lookahead skips the beats it
  covered instead of bursting them out.
- Settings persist per device (`metronome` preference); whether it is ticking does not.

## Rhythm quiz (2026-11-10)

- New "Rhythm" tab among the screen drills: one measure of 4/4 with one note in orange, placed in two steps,
  the beat (1 to 4) then where inside it (on the beat, "e", "&", "a"). Three levels: quarters and eighths, with
  sixteenths, then rests and syncopations. The first note of a measure is never asked and off-beat notes come up
  twice as often. A missed beat shows only the beat; a missed subdivision counts the whole measure out under the
  staff ("1 e & a 2 e & a...") with each note and rest start marked. Every answered question, right or wrong,
  then stays on screen with that count until "Next" (or Enter), so the other notes of the measure are revised
  too; the next question is timed from "Next". Recorded as its own session kind
  (`rhythm`), counted as theory time.

## Polyrhythm drill (2026-11-10)

- New "Polyrhythms" tab among the keyboard drills: every beat split 3 against 2, 2 against 3, 3 against 4 or
  4 against 3 between the hands (eighth-note triplets against eighths or sixteenths). One note per hand, so only
  the rhythm is left to think about, or broken chords rocking up and down over I IV V I. Played in Wait Mode,
  which walks the composite rhythm note by note (together, right, left, right for 3 against 2); the setup
  screen spells that order out for the chosen ratio.

## Ostinato drill (2026-11-09)

- New "Ostinato" tab among the keyboard drills, for hands playing two different rhythms: the left hand repeats
  a figure (fifths in quarters, Alberti bass, boogie-woogie straight or long-short) over its own progression,
  while the right hand plays a generated melody whose rhythm is the difficulty: long notes held over the
  moving bass, quarters and eighths, or dotted, off-beat and syncopated cells. Major keys up to three signs, or
  random. Played in the usual Wait Mode, so each melody note's place against the bass can be worked out.

## Interval quiz (2026-11-09)

- New "Intervals" tab among the screen drills: two notes on a staff, named in up to two steps, the number
  (2nd to octave, counted in letters) then the quality (diminished, minor, perfect, major, augmented, counted in
  semitones). Stacked or in a row, naturals or with one sharp or flat, treble, bass or grand staff, up to a
  fifth or an octave. A missed number shows the letters counted ("4th: fa sol la si") and nothing that would
  answer the quality; a missed quality shows the full name, the semitones and the two keys on a keyboard.
  Recorded as its own session kind (`interval`), counted as theory time.

## Play against the piece's combo record (2026-11-08)

- On a real score, the combo counter's "best" is now the piece's record across every earlier session (any
  device, any hand or mode), not just this session's, and "New best" only lights up when it is beaten. The
  record sits on the "Combo" label's own line ("· best 83"), so it costs no height on a phone, and disappears
  once beaten. The sudden-death card shows the same record.

## Best combo in the catalog (2026-11-08)

- Each catalog row shows the best combo ever played on the piece ("Combo 83") beside its progress bar. Computed
  by the server from the shared history like the progress (`ScorePlayProgress.bestCombo`), so it shows on every
  device and to a guest. "Page free" sessions do not count, since they track no combo.

## Faster catalog (2026-11-08)

- The catalog no longer waits for the history sync before listing: it lists at once, pushes the device's
  sessions in the background only when some were written since the last sync, and lists again once pushed
  (which is when a piece just played gets its progress and "last played"). The earlier fix made it wait for a
  full sync (the whole log up and back) on every opening, slow on a phone, and twice in a row coming from Home.

## Best combo per score in Stats (2026-11-08)

- The "Scores you've played" table has a Best combo column: the longest clean run ever played on each score,
  any hand or mode ("Page free" tracks none and shows a dash).

## Sudden death waits for Retry, chords must be struck together, tablet scroll (2026-11-08)

- Sudden death no longer jumps back to the start by itself: practice freezes on the missed note (expected note
  still highlighted, wrong key red) and a card shows expected/played, the run and the best, with a Retry button
  (or Enter/Space). The purple "Wrong note in measure..." message is gone.
- Chord tolerance 2000ms -> 300ms: notes written together must be played together, not one then the other a
  second later. How long a wrong key stays red (2s) is now its own constant.
- The practice screen uses `h-dvh` instead of `h-screen`: on a tablet or phone, `100vh` ignores the address bar,
  so the page scrolled and the combo at the top and the keyboard at the bottom were never both in view.

## Livelier combo counter (2026-11-08)

- Every 10, the counter hops to another of five slots along the top row of the score (left, centre left, centre,
  centre right, right, picked at random) and bursts where it lands (ring and sparks), without being cut short
  by the next note. It stays in the top band: bursting in the middle of the screen, over the notes, was too
  distracting.
- Each pop settles tilted to alternate sides. From 25 the counter floats, from 50 it beats like a heart.
- Arcade font (Luckiest Guy, Apache 2.0, bundled in `src/assets/fonts/`).

## Dev keyboard shortcuts for playing without MIDI (2026-11-08)

- Under `npm run dev`, the practice screen takes `o` (play the expected notes, the whole chord) and `k` (play a
  wrong note), through the same handler as a MIDI note. Dev only, absent from the production build.
- The dev-only DEBUG panel (expected/held notes and the last ten notes received) is gone: unused, and its
  growing log pushed the score down as soon as anything was played.

## Combo counter over the score (2026-11-08)

- `ComboOverlay`: the live combo drawn big over the top-right corner of the score, in every mode except Page
  free, on desktop and mobile. It pops on every event, changes hue at 10/25/50 (shimmering from 50), sends a
  ring every 10, shows "New best" when a run beats an earlier one, and the broken number falls struck through
  when a run ends on a wrong note. CSS animations only, off under reduced motion.
- The desktop stat strip (`ScoreHud`) drops its Combo tile, which the overlay now replaces.

## Sudden death mode (2026-11-08)

- New practice mode "Sudden death": the scroll layout over the whole piece, where any wrong note sends the
  cursor back to the first note. A message names the measure, the run that was lost and the best run.
- The combo now counts per attempt: an event missed in an earlier pass counts again once replayed cleanly
  (it never did before, which also stalled the combo in Scroll loop). First-try accuracy is unchanged.

## Section modes removed (2026-11-08)

- "Section free" and "Section training" are gone: in practice only Page free, Scroll loop and a little Scroll
  were used, and the loop covers drilling a passage with a range the player picks. Removed with them:
  `computeSections`, `extractNaturalBreakMeasures`, the section picker, prev/next and measures-per-section
  controls. `sectionForMeasureRange` and the crop machinery stay, the loop runs on them. Old session records
  keep their mode labels in Stats.

## Catalog "last played" up to date after practice (2026-11-08)

- The catalog's progress and "last played" order come from the server's `stats.json`, but a session is only
  written to the device's own log, which was pushed only when Home or Stats opened. Going straight from a
  piece back to the catalog therefore showed stale values. `ScoreLibrary` now syncs the local log before its
  first listing (owner only, a failed sync does not block the listing).

## Playback preview follows hand mode (2026-11-08)

- The "Play" preview used to play both hands whatever the hand mode. Practising one hand, it now plays that
  hand only, through the same staff choice as the practice filter (`targetStaffForHand`, now exported), so a
  score with no unambiguous pair of hands still plays everything.

## Faster deploys: dependency reuse (2026-11-01)

- `deploy.conf` splits `INSTALL_CMD` (npm ci) from `REMOTE_BUILD`; with `REUSE_DEPS`, the deploy kit copies the
  live release's `node_modules` when the lock, the `package.json` files and the node version are unchanged.

## Deploy kit, loopback bind, data backups (2026-11-01)

- Deployment moved to the shared deploy kit (`./deploy.sh` from the dev machine): local tests/lint/build
  gate, release directories in `~/apps/piano_trainer`, atomic switch, health check, automatic rollback.
  The old on-server script is kept as `deploy/legacy_deploy.sh`.
- The server listens on `127.0.0.1` by default (`HOST`): the bare port no longer bypasses nginx/TLS.
- `deploy/backup_data.sh`: nightly tar.gz of `data/` (7 kept) mirrored to Google Drive, plus a
  `predeploy` copy before every deploy.

## Docs: production runs behind nginx (2026-11-01)

- `CLAUDE.md` and `README.md` said production was plain HTTP on a bare port with no reverse proxy. In
  reality nginx serves the app over HTTPS on a subdomain and proxies to port 5173. Docs fixed; the real
  domain and host moved to the gitignored `CLAUDE.local.md` (this repo is public).
- Known gap recorded: the server still listens on all interfaces, so the bare port stays reachable in
  plain HTTP until it is bound to `127.0.0.1` and closed in the firewall.
- History now lives in this file instead of `CLAUDE.md`.

## Stats and sheet progress (2026-10-17 to 2026-10-25)

- Stats page improvements; fixed how progress on a sheet is computed.
- Real favicon for the app (version bump to force the icon update).

## Practice calendar, daily goal, sync fixes (2026-10-15 to 2026-10-16)

- GitHub-style 365-day practice calendar; daily 20-minute goal on the home page.
- Fixed stats sync between mobile and desktop, and session metrics for page mode.
- Fixed MIDI connection lost after standby.

## UX performance pass (2026-10-13)

- Busy overlay while the score is loading or re-rendering; big round of UX performance work.
- Exercise page settings remembered per device; MIDI player fixed in loop mode; unused metrics removed.

## Chord-reading drill (2026-09-08 to 2026-10-01)

- New chord exercise (level 1), then reworked from scratch and iterated on the desktop layout.
- Both clefs, accidentals, random keys and catalog chords as material; augmented chord bug fixed.
- Catalog: key signature filter.

## Reading drills and catalog upgrade (2026-08-30 to 2026-09-01)

- Sight-reading quiz (note names or virtual keyboard answers), with its own stats section.
- Note-order drill; shuffled name buttons; back button restores the exercise tab and settings.
- Catalog: new filter system; app versioning.
- Fingering shown on the virtual keyboard; clearer left/right hand colors.

## Virtual keyboard rework and scroll loop (2026-08-27)

- Virtual keyboard redesign (fixed scale, zoom and focus area, hand visibility).
- New scroll loop mode to drill a chosen range of measures.

## Guest mode, security and bandwidth (2026-08-25)

- Read-only guest links; catalog improvements; mobile long press to jump to a measure; favorites.
- Login throttling; only trust `X-Forwarded-For` from the local reverse proxy.
- Debug panel hidden in production; no backing tracks for guests; gzip responses.

## Stats rework and password gate (2026-08-16 to 2026-08-18)

- Stats system rewritten (session log, completion per sheet, sessions per week).
- API password gate; fixed an HTTP vs HTTPS production issue (secure-context APIs).
- One-hand practice (left/right); difficulty metadata and filter in the catalog.
- Screen kept awake during practice; MIDI file playback; option to hide the virtual keyboard on mobile.
- Page free mode no longer tracks notes; scroll mode by default on mobile.

## Catalog, mobile, exercises, Hanon (2026-07-29 to 2026-08-15)

- Score catalog (upload, search, edit, delete).
- Mobile support; navigation improvements.
- Generated exercises (v1) and first Hanon generator.

## First MVP (2026-07-25 to 2026-07-26)

- Wait-mode practice on a MusicXML score with a MIDI keyboard, live note coloring.
- Virtual keyboard helper, auto-scroll mode, first gamification (combo, grade).
- Section training mode inspired by Simply Piano.

