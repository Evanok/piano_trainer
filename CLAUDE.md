# CLAUDE.md
This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

- `npm run dev` -- start the Vite dev server (port 5173 by default); the catalog API is mounted on it, so this is still a single process
- `npm run build` -- typecheck (`tsc -b`) then production build
- `npm start` -- production server: serves `dist/` + the catalog API (`PORT`, default 5173). In production it sits behind nginx (HTTPS on a subdomain, see Production deployment); the real domain and host are kept out of this repo since it is public (see `CLAUDE.local.md`).
- `npm test` -- run the vitest suite once
- `npx vitest run src/engine/WaitEngine.test.ts` -- run a single test file
- `npx tsc -b --noEmit` -- typecheck only, no build output
- `npm run lint` -- oxlint

- `npm run bench:practice` -- practice-screen switch benchmark (mode and hand switches) in headless Chromium against a running app (`npm run dev` first). Reads the score from the local catalog, never from the repo (the reference piece is a copyrighted arrangement). `BENCH_VIEWPORT=mobile BENCH_CPU_THROTTLE=4` approximates a mid-range phone, `BENCH_PROFILE=1` adds the hottest functions per switch, `BENCH_CDP` drives a real Android Chrome over adb; see the header of `bench/practiceSwitches.ts`. Reference runs live in `bench/results/`. It is not a vitest test on purpose: what freezes is OSMD layout and drawing, which jsdom cannot measure.

There is no test runner watch mode wired up as a script; use `npx vitest` (no `run`) directly for watch mode.

## Production deployment

Deployed from the dev machine with the shared deploy kit (`~/work/deploy_kit`, see its README):

```bash
./deploy.sh            # tests + lint + build locally, then a new release on the VPS
./deploy.sh status     # current release, pm2, health
./deploy.sh rollback   # back to the previous release
```

Settings are in `deploy/deploy.conf`. Dependencies are copied from the live release instead of `npm ci`
when `package-lock.json`, `package.json` and the node version are unchanged (deploy kit `REUSE_DEPS`). On the VPS the app lives in `~/apps/piano_trainer/`:
`releases/<date>_<sha>/`, `current` (symlink run by PM2 as `piano-trainer-prod`) and `shared/`
(`data/`, `public/audio/`, `piano-trainer.env`, `backups/`), symlinked into each release. Only
the commit pushed to `origin/master` can be deployed.

nginx serves the HTTPS subdomain and proxies to `127.0.0.1:5173`. Its site config is `deploy/nginx.conf`, a
template whose `${PIANO_DOMAIN}` comes from `deploy/.env` (gitignored, like the host): `./deploy.sh nginx-diff`
compares it with the server, `./deploy.sh nginx` installs it (sudo, run it in a real terminal);
the server listens on loopback by default (`HOST`), so the bare port is not reachable from
outside. The real domain and host are in `CLAUDE.local.md` (this repo is public).

Data backup: `deploy/backup_data.sh` (nightly cron at 02:30, 7 archives + Google Drive mirror;
`predeploy` mode runs before every deploy, kept apart). The previous manual PM2 script is kept
as `deploy/legacy_deploy.sh`.

## What this is

A piano practice web app ("Wait Mode", Simply-Piano-style): load a MusicXML/`.mxl` score, connect a MIDI keyboard, and the score only advances when the correct note(s)/chord are played -- no tempo pressure, no audio playback. Founding brief and full feature roadmap: see memory/project context from prior sessions (not duplicated here since it evolves independently of the code).

## Tech Stack

_Versions verified against `package.json` on 2026-08-18 (OSMD on 2026-11-16)._

**Language & runtime**
- TypeScript ~6.0, React 19.2, Node (pure ESM -- `"type": "module"`), npm

**Frontend**
- React 19.2 + react-dom, **no router** -- `App.tsx` owns a screen enum (see Navigation and source kinds)
- Tailwind CSS v4 via `@tailwindcss/vite` (no PostCSS config, no separate tailwind config file)
- No component library, no state-management library -- plain `useState`/hooks

**Score rendering & parsing**
- `opensheetmusicdisplay` 2.3 (OSMD) -- MusicXML engraving, cursor, and the note data the pipeline reads
- `jszip` 3.10 -- unzip compressed `.mxl` containers into raw MusicXML
- Exercises are **generated MusicXML strings** in-app (`engine/*Generator.ts`), no external music-theory lib

**MIDI**
- Web MIDI API directly from the browser -- **no MIDI library**

**Backend**
- `node:http` **only -- no Express, no Fastify**; `server/index.ts` run through `tsx` 4.20
- In dev the same catalog API is mounted into the Vite dev server, so `npm run dev` is a single process
- Auth: own password gate using `node:crypto` (see API password gate), no auth library

**Storage**
- **No database.** Flat files on disk: `data/catalog.json`, `data/stats.json`, uploaded scores as `data/scores/<uuid>.mxl`
- Writes go through `server/catalogStore.ts` / `server/statsStore.ts` (`fs.mkdir` + `fs.writeFile`)

**Tooling**
- Vite 8.1 + `@vitejs/plugin-react` 6 (build + dev server)
- Vitest 4.1 (`npm test`), `tsc -b` for typecheck, oxlint 1.71 for lint

**Deployment**
- deploy kit (`./deploy.sh`, release directories), PM2, `dist/` + the API on `127.0.0.1:5173` behind nginx (HTTPS subdomain, `deploy/nginx.conf`).

## Architecture

### Data flow

`Home` is a small intent menu (`Exercise` / `Practice a score` / `Stats`). `App` holds the loaded `File`, a `PracticeSourceKind` (`score` or `generated-training`), and switches screens (`home` / `exercise-setup` / `score-library` / `stats` / `practice` / `end`, plain `useState`, no router). `ExerciseSetup` builds generated MusicXML exercises in memory; `ScoreLibrary` owns upload/catalog browsing; both enter the shared `Practice` pipeline; `Stats` summarizes local exercise history; `End` shows session stats. `useMidi` is instantiated once in `App` (not per-screen) so the Web MIDI permission prompt only fires once per session and device state survives screen switches.

### Navigation and source kinds

The app deliberately avoids a router for now: `App.tsx` owns the screen enum and passes callbacks down. **Each screen still has an address** (`engine/appRoute.ts`, pure and tested), in the hash so no server has to know client routes: `#/scores`, `#/scores/<catalog id>` (practice and End screen of a catalog score), `#/exercises`, `#/exercises/<drill>` for the screen drills, `#/stats`. `App` reads it once at startup and writes it on every history push. A score address is opened after the auth gate (`pendingScoreId`, `GET /api/scores/:id` for its entry, then its file), replacing the history entry it came from, and falls back to the catalog when the score cannot be opened. A generated exercise re-rolls on every start and an unsaved upload is stored nowhere, so both point at the screen they were started from instead. Keep `Home` as an intent menu only. Put generated-exercise settings in `ExerciseSetup.tsx`, real-score upload/catalog/search in `ScoreLibrary.tsx`, and local exercise-history summaries in `Stats.tsx`. Both playable flows must pass a real `File` into `Practice`; use `PracticeSourceKind` rather than filename heuristics whenever behavior differs between generated exercises and real scores. Currently generated exercises hide the mobile virtual keyboard so it does not give away answers, while regular scores keep it visible on mobile as a compact aid.

**Screen settings persist per device** (`engine/preferencesStore.ts`, localStorage under `piano-trainer:prefs:*`): the catalog's filters/search/sort and every `ExerciseSetup` setting (tab, generated, Hanon, keyboard help, backing track, the three screen drills). `App` owns that state, loads it once at startup and saves it on change. `ExerciseSetup` reports its draft upward on every change (`onSettingsChange`), not only when a drill starts, since a setting picked and then left is still the one wanted next time. The catalog page number is deliberately not restored across reloads (a position, not a preference). `mergeWithDefaults` lays a stored value over the defaults field by field, keeping only fields of the expected type, so adding a setting needs no migration. The practice screen's own modes are deliberately not persisted.

`createTrainingExerciseFile()` returns an in-memory `.musicxml` `File`; generated exercises are not uploaded to or listed in the catalog. Exercise generation supports `contentMode: 'notes' | 'triads' | 'mixed'`. Single-hand exercises apply that mode to the active hand; two-hand exercises keep a right-hand melody and apply the mode to the left-hand accompaniment. Triads are emitted as MusicXML chord notes with `<chord/>`, which the existing OSMD extraction and `WaitEngine` chord path consume as one expected event.

`ExerciseKind` (`'generated' | 'hanon' | 'ostinato' | 'polyrhythm'`) picks which generator builds the exercise, and is a **tab inside `ExerciseSetup`, not a `Home` tile and not a third `PracticeSourceKind`**. Home stays an intent menu ("I want to do an exercise"); which drill is a setting. And everything downstream of `Practice` -- hidden virtual keyboard, key-signature badge, "Next exercise", the session log -- wants the same answers for a Hanon drill as for a generated one, so both stay `'generated-training'`. Adding more drill types (scales, arpeggios, cadences) means another tab plus another generator, nothing else. `ExerciseRequest` is the discriminated payload `ExerciseSetup` hands to `App.startExercise`, so each kind carries only its own settings type. Keyboard help and backing track are shared across kinds and live below the per-kind panel.

### Exercise generators (`engine/musicKeys.ts`, `engine/trainingGenerator.ts`, `engine/hanonGenerator.ts`, `engine/ostinatoGenerator.ts`, `engine/polyrhythmGenerator.ts`)

`musicKeys.ts` holds the one key table (`KEYS`, `TRAINING_KEY_NAMES`, `RANDOM_KEY`), diatonic/chromatic pitch spelling, and the shared MusicXML primitives (`asMusicXmlPitch`, `xmlEscape`, `createMusicXmlFile`, `accidentalsLabel`). Every generator imports from it; there must not be a second key table.

**Hanon** (`hanonPatterns.ts` + `hanonGenerator.ts`) covers "The Virtuoso Pianist" Part 1, exercises 1-20. It is *generated, not imported*, and that is the point: every one of these exercises is one short figure whose root walks up the scale a degree per measure and then back down, so storing the rule instead of the notes buys transposition to any key and free choice of register -- neither of which a MusicXML of the printed (C major only) edition can give. `figure` offsets are in **scale degrees, not semitones**, and roots are degree indices with 0 = tonic (C4 in the original); `pitchAtDegreeIndex` spells the note out of the key so a transposed exercise reads correctly (index 3 in B-flat major is E-flat, not D-sharp). The left hand doubles the right exactly one octave below, everywhere, so only one line is ever generated. Notation is sixteenths in 2/4 with `<divisions>4</divisions>`; the closing tonic gets its own measure as a half note.

Four things worth knowing before touching it:
- **There is no randomness at all**, deliberately -- same settings, same score. `createTrainingExercise` re-rolls a seed per call; `createHanonExercise` must not.
- **The one-measure segments in the table are real irregularities in the original**, not artifacts: Hanon alters the figure's last note or two at each turnaround so the hand lands where the next direction needs it. `descendingSegmentIndex` uses the first segment whose root walks *downwards* to split the two halves, so those turnaround measures stay attached to the half they follow (this is what `length: 'ascending'` cuts on).
- **Explicit `<beam>` elements are required.** OSMD does not auto-beam; without them a measure renders as eight separate flagged sixteenths, which is unreadable.
- **A measure whose durations do not add up does not throw in OSMD**, it just renders wrong, so `hanonGenerator.test.ts` sums `<duration>` per voice per measure for all 20 exercises rather than leaving it to be spotted by eye.

The pattern table was derived from the exercises' own note content and cross-checked note-for-note against two independent public sources that agree exactly (`bluekeyes/hanon`'s `exercises.json` for 1-6, and reference MIDI renderings of 1-20 in `yogibooboo/Hanon_Test`). Hanon died in 1900, so the music is public domain everywhere; note that an IMSLP/MuseScore *typeset* of it carries whatever licence its contributor chose, which is a reason to generate rather than commit someone's engraving.

**Ostinato** (`ostinatoGenerator.ts`) is the hand-independence drill: the left hand repeats one figure over a chord progression while the right hand plays a generated melody. It is played in the ordinary Wait Mode on purpose, since the cursor stops on every position where either hand strikes, so it teaches where each melody note falls against the bass, which is what a two-rhythm passage needs worked out slowly first. Things worth knowing:
- **Each figure brings its own progression** (`OSTINATO_PATTERNS`): boogie over a twelve-bar blues, Alberti over I-IV-V-I, fifths over I-V-vi-IV. A free progression setting would mostly produce combinations nobody plays.
- **A figure note is a letter offset from the root, plus semitones only where it leaves the key** (`FigureNote`): the boogie's flat seventh is the seventh letter above the root moved to ten semitones, so it is spelled B♭ over C, E♭ over F, F natural over G, in every key. Signs are printed per staff and per measure against what the signature or an earlier sign already says (`staffXml`).
- **Each chord's bass octave is chosen so the whole figure fits E2 to E4** (`rootIndex`), nearest the tonic among the placements that fit. A fixed "V goes below" rule put the root on D2 in G major and the fifths figure on G4 in D major.
- **The melody's rhythm is the difficulty ladder** (`OstinatoMelodyRhythm`): long notes held over the moving bass, then quarters and eighths, then dotted, off-beat and syncopated cells. Two-beat cells only start on beats 1 or 3, so no note needs a tie, and beams are written per beat (OSMD does not beam on its own). `ostinatoGenerator.test.ts` sums every measure of both staves.
- It always writes both hands: learning the left hand alone is the practice screen's hand picker, not a generator setting. Like a generated drill it re-rolls on every start (melody and, with `random`, the key).

**Polyrhythm** (`polyrhythmGenerator.ts`) splits every beat N against M between the hands (`PolyrhythmRatio`: 3:2, 2:3, 3:4, 4:3, written right:left), on one repeated note per hand or on broken chords over I IV V I. Things worth knowing:
- **Wait Mode is the method, not a limitation**: the cursor stops on every note of either hand in time order, so it walks the composite rhythm (`compositeOrder`, which the setup screen prints), the way a polyrhythm is learnt before it is played in tempo. A playthrough stops exactly 4 times per beat for 3:2 and 6 for 3:4, verified in the browser, so OSMD orders tuplet onsets correctly.
- **`<divisions>12</divisions>`** so an eighth (6), a triplet eighth (4) and a sixteenth (3) are all whole numbers. Triplets carry `<time-modification>` plus a `<tuplet>` start/stop with `bracket="no"` (the beam already groups them); beams are explicit per beat as everywhere else. OSMD only prints the "3" on the first two consecutive triplets of a run (its `TupletNumberLimitConsecutiveRepetitions` default), which is standard engraving.
- **Nothing is random but the key**: the ratio is the difficulty, and every note is a diatonic triad tone, so no accidental is ever printed. It reuses the ostinato's `pitchAtDegree`, `bassTonicMidi` and `resolveKey`, with each hand's chord root placed in its own window (treble C4 to A5, bass E2 to E4).

### API password gate (`server/auth.ts`, `src/api/auth.ts`, `pages/Login.tsx`)

The API is public (originally plain HTTP on a bare port; now behind nginx + HTTPS, loopback only), and until this existed anyone who reached the port could read the whole practice history, upload files until the disk filled, delete catalog entries and overwrite stats records. A single shared password now gates it: `PIANO_TRAINER_PASSWORD` on the server, `GET /api/auth` + `POST /api/login` open, **everything else 401 without a valid token, reads included** -- the practice history is the thing most worth keeping private and it is only readable.

- **The gate is on the API, not on the login screen.** A screen alone stops nobody, since `curl .../api/scores` never loads it. `Login.tsx` exists only so the player has somewhere to type the password.
- **The token is derived from the password** (`sha256('piano-trainer:' + password)`), not randomly generated and remembered server-side, so a deploy or a restart doesn't log every device out; it is password-equivalent, it just keeps the plaintext out of each device's `localStorage`. Compared with `timingSafeEqual`, after a length check (which throws there otherwise).
- **Unset password = no gate**, with a loud warning at startup. Enforcing it would lock the owner out of an existing deployment mid-upgrade; warning is the deliberate trade-off.
- `POST /api/login` is the one open write, so it carries `createLoginThrottle` (10 failures per minute, then 429). Failures are counted globally rather than per IP: for a single-user app a burst can only mean guessing, and a per-IP map is just a slower way to be wrong behind NAT.
- **An unreachable server is not a locked door**: `App`'s `authGate` goes to `'open'` when `/api/auth` cannot be reached at all, so practice still works offline, the same degradation the catalog already had. Only an explicit `required && !authenticated` shows the login screen.
- A 401 from any later call routes through `notifyAuthRequired()` (`src/api/auth.ts`), which clears the stored token and flips `App` back to the login screen -- otherwise a password change would leave every screen showing its own error until the next reload.
- **The password travels over TLS** (nginx). The app itself listens on loopback (`HOST`, default `127.0.0.1`), so there is no clear-text path; setting `HOST=0.0.0.0` would reopen one.
- **The public address is deliberately absent from the repo** (it is a public GitHub repo): `deploy.sh` prints `PIANO_TRAINER_PUBLIC_URL` if set, and the docs say `<vps-host>` / "the HTTPS subdomain" (real values in the gitignored `CLAUDE.local.md`). That is discoverability, not security -- a port scan or certificate-transparency log finds it anyway.

### Guest links (`ApiRole`, `PIANO_TRAINER_GUEST_PASSWORD`, `GuestLinkShare.tsx`)

A second, optional password mints a **read-only** token, so the deployment can be shown to someone without handing them the owner's password (which is all-or-nothing: it lets them upload, rename, delete, and merge their own practice into the shared `stats.json`). `resolveRole(token)` answers `'owner' | 'guest' | null` and is the only thing that decides; `isAllowedForGuest` (exported from `catalogApi.ts` and unit-tested, since it is the actual boundary) allows exactly `GET /api/scores`, `GET /api/scores/:id`, `GET /api/scores/:id/file`, `GET /api/key-signatures`, `GET /api/chords` and `GET /api/stats`.

- **The share link carries the token, it is not a mode flag.** `https://<domain>/?guest=<token>`, adopted by `adoptGuestLinkToken()` (called once in `App`'s auth effect, before the first request) which stores it and strips the parameter from the address bar. A `?guest` that only flipped a front-end flag would protect nothing, since the API answers `curl` too and the visitor would still need a real credential to see anything at all. The link therefore *is* a credential: whoever holds it is in, and revoking it means changing the password and restarting.
- **A blocked call answers 403, never 401.** `src/api/auth.ts` treats every 401 as "this token is dead", clears it and shows the login screen, so a 401 here would throw the guest out on their first blocked request instead of refusing that one call.
- **The role is stored per device next to the token** and refreshed from `GET /api/auth` on every startup (the server is the authority, which also repairs a device whose stored role drifted). The UI reads it via `isGuest()` to hide what the server would refuse -- upload/edit/delete/star in `ScoreLibrary`, the whole session recording in `Practice` -- but hiding is never the enforcement.
- **A guest's practice is not recorded at all**, not merely un-synced: `persistSession` returns early. They are looking at the owner's history, so recording locally would mix their own sessions into what their stats screen shows them. `Stats.tsx` correspondingly pulls (`fetchSessions`) instead of syncing, and merges into the local store rather than replacing it, so opening a guest link in a browser that already had a history does not wipe it.
- **The guest token only ever goes back to the owner**, in `GET /api/auth`'s `guestToken` field, which is what `GuestLinkShare` (Home, collapsed by default) turns into a link to copy. That copy path must not assume a secure context: production used to be plain HTTP, where `navigator.clipboard` does not exist, so it falls back to `document.execCommand('copy')` and, failing that, leaves the link selected in a readonly field.
- **Both passwords live in `piano-trainer.env`** (gitignored, mode 600), in `~/apps/piano_trainer/shared/` on the server and symlinked into each release. `deploy/deploy.conf`'s `PM2_START` sources it under `set -a`, so plain `KEY=value` lines are exported into the PM2 process (recreated on every deploy, so a password change takes effect on the next deploy or `./deploy.sh rollback`/redeploy). There is no committed template: the file holds `PIANO_TRAINER_PASSWORD` and `PIANO_TRAINER_GUEST_PASSWORD`.
- **A guest password equal to the owner's is treated as unset**, since login checks the owner's first and would silently hand full access to whoever was given the "read only" one. `tokenForPassword` hashes the role into the material for the same reason, while leaving the owner's derivation byte-identical so tokens already stored on the owner's devices survive the upgrade.

### Score catalog (`server/`, `src/api/catalog.ts`)

One of the two server-side parts of the app (the other is the stats sync, further down, mounted on the same handler): uploaded scores are kept on disk so they can be re-opened later without re-picking the file. Deliberately dependency-free (`node:http` + `node:fs`, no framework, no database) -- it's a single-user personal deployment, not a service.

- **One handler, two hosts.** `createCatalogApi()` (`server/catalogApi.ts`) is a connect-style middleware. In dev, `vite.config.ts` mounts it on the Vite dev server (so `npm run dev` stays one process); in production `server/index.ts` mounts it in front of a static `dist/` file server. There is no second implementation of the endpoints to keep in sync, and no dev-only proxy config.
- **Endpoints:** `GET /api/scores?q=&difficulty=&favorite=&page=&limit=` (search + filters + pagination, most recent first), `POST /api/scores?filename=` (the file is the raw request body -- posting `multipart/form-data` instead would mean shipping a parser for no benefit), `GET /api/scores/:id/file`, `PATCH /api/scores/:id` (JSON body `{ title?, composer?, difficulty?, favorite? }`, edits metadata only -- see below), `DELETE /api/scores/:id` (204, removes the entry and its file). `GET /api/key-signatures` returns `{ counts }`, the catalog counted by opening key signature, and `GET /api/chords` returns `{ chords }`, every triad written as one stack in a catalog score (`server/scoreChords.ts`), both for the chord drill. `?key=0|1|2|3|4+` filters on how many sharps or flats the opening signature carries (a key name cannot be filtered: files rarely state the mode). `keyFifths` (backfilled by its own `migrateCatalog` pass, not a `METADATA_VERSION` bump, which would undo hand-fixed titles) is shown per row in words ("2 flats").
- **Names come from the score, not the file name** (`server/scoreMetadata.ts`): `<work-title>` (then `<movement-title>`) and `<creator type="composer">`, since files are usually downloaded under a slug (`persona-5-piano-the-days-when-my-mother-was-there.mxl`). A `.mxl` is a ZIP, opened with `jszip` -- the same library OSMD itself uses to read those files, so anything the app can render, the catalog can read. Extraction is deliberately regex-based on three flat elements rather than a full XML parse (Node has no DOM, and an XML parser would be a lot of dependency for `<work-title>`). Only the **first non-empty line** of a field is kept: a multi-line title/creator is nearly always the same name repeated in another script. It's best-effort -- an unreadable header yields nulls and falls back to `titleFromFilename` (slug -> "Tchaikovsky Album for the Young"), never a rejected upload.
- **`METADATA_VERSION` + `migrateCatalog()`**: entries are stamped with the extraction version that produced them, and anything older is re-derived from disk at startup (`vite.config.ts` in dev, `server/index.ts` in prod, both non-fatal on failure). Bump the constant when the extraction rules change, otherwise the improvement only ever reaches *newly uploaded* scores. `metadataVersion` is server-side bookkeeping the front-end ignores (`StoredEntry` vs the shared `CatalogEntry`).
- **Storage** (`server/catalogStore.ts`): `<dataDir>/catalog.json` + `<dataDir>/scores/<uuid><ext>`, where `dataDir` is `PIANO_TRAINER_DATA_DIR` or `./data`. Resolved from `process.cwd()` on purpose, *not* from `import.meta.url`: in dev this module is bundled into a temporary Vite config file at an unrelated path, which would silently move the data directory. `data/` is gitignored, and lives outside `public/` so Vite never serves it statically -- `server.watch.ignored` also excludes it, otherwise every upload would trigger a full page reload and drop a practice session in progress.
- **The stored file name is always `<generated uuid><ext>`**, never the uploaded name, so a crafted filename can't escape the scores folder; ids coming back in a URL are checked against a UUID pattern before touching the filesystem. `catalog.json` is written tmp-then-rename, and a corrupt `catalog.json` throws instead of being read as an empty list (an empty list would be overwritten by the next upload, losing every entry while the score files are still on disk).
- **`downloadScoreFile()` rebuilds a real `File` with the original filename** (`new File([blob], entry.filename)`) before handing it to `App`/`Practice`. The name matters: OSMD decides whether to unzip (`.mxl`) or parse XML from it, so a catalog score has to reach `PianoScore` exactly as a freshly picked file would. Everything downstream of `onFileLoaded` is unchanged and can't tell the two apart.
- **Upload failure does not block practice.** `ScoreLibrary` awaits the upload before switching screens, and on failure shows the error plus a "practice without saving it" button -- an unreachable catalog degrades to the old behaviour rather than either blocking the session or silently losing the score.
- **Editing and deleting an entry** (`ScoreLibrary.tsx`, `updateEntry`/`deleteEntry` in `catalogStore.ts`) only ever touch the editable metadata (title/composer/difficulty/favorite) or remove the whole entry -- there is no way to replace the underlying file, so a bad rip stays a bad rip; re-upload it instead. `updateEntry` leaves out fields untouched (`composer: null` explicitly clears it, `composer: undefined`/omitted leaves it alone) rather than requiring the full entry back, since the UI edits one field at a time. Editing is useful in practice: some MusicXML exports carry literal placeholder text (MuseScore's unfilled title/composer fields export as `<work-title>Title</work-title>` / `Untitled score`, not empty tags), which `extractScoreMetadata` has no way to distinguish from a real title. `deleteEntry` removes the catalog entry even if its file already went missing on disk (an orphaned entry pointing at nothing is worse than a slightly-early write) and is idempotent-safe to call with a stale id -- both endpoints validate the id against the same UUID pattern as `findEntry` before touching the filesystem. The front-end confirms a delete with a modal (`deletingEntry` state in `ScoreLibrary.tsx`) since it's irreversible; there is no confirmation for edits, since those aren't destructive.
- **Sorting and per-score progress are the one place the catalog reads the practice history.** `GET /api/scores` joins `readScoreProgress(dataDir)` (`server/statsStore.ts`) onto the listing, so every row carries a `progress` (`{ percent, completed, sessionCount, lastPlayedAt, bestCombo }`, null when never practised; `bestCombo` is the longest clean run on the piece in any hand or mode, 0 when it was only read in Page free, shown as a badge beside the bar) and `?sort=` accepts `recent | title | lastPlayed | progress | played`. Four things worth knowing:
  - **It has to be server-side.** Sorting happens in `queryCatalog` *before* pagination; reordering the ten entries the page returned would not be sorting a catalog. That is also why the play-based orders need the history passed into the pure function rather than applied by `ScoreLibrary`.
  - **`progress` is derived, never stored.** It is attached to *copies* of the entries in `queryCatalog` (`{ ...entry, progress }`), because those objects are the ones `catalog.json` was read into and a stored copy of a number that changes on every practice session would only ever go stale. `metadataVersion` is the opposite case (bookkeeping that belongs on disk); don't confuse the two.
  - **It comes from the shared `stats.json`, not the device's own log**, so a piece practised on the phone shows its progress on the desktop, and a guest link sees it without having opened the stats screen. `readScoreProgress` memoizes on the stats file's mtime+size (keyed by path, since tests run several data dirs in one process): every listing needs it, a search box fires one listing per debounced keystroke, and the file only changes when someone syncs.
  - **Every comparator ends in `byRecent`.** Two unplayed pieces under "most progress" are otherwise indistinguishable, and an unstable order there would make entries jump between pages exactly as same-millisecond uploads once did.
- **Two user-assigned fields the file itself can't provide: `difficulty` (`'easy' | 'medium' | 'hard' | null`) and `favorite` (boolean).** Nothing in a MusicXML header states how hard a piece is to play or whether it is the one being worked on right now, so both start unset on upload and are only ever set through `updateEntry`. Both are optional on `CatalogEntry` so entries written before either field existed still decode, and both are treated the same way when missing (no difficulty set, not a favorite). `queryCatalog` filters on them with AND against the search terms; `favoritesOnly: false` and `undefined` both mean "no filter" (there is deliberately no "non-favorites only" listing), and on the wire only `?favorite=1` turns it on. **Sorting is unchanged** -- favorites are a filter, not a pin to the top of the list, so paging stays "most recent first" whatever is starred. In `ScoreLibrary.tsx` the difficulty lives in the inline edit form while the star is a one-click button on the row, so starring the piece of the week doesn't mean opening an editor: that toggle updates its row optimistically and rolls it back on failure (every other catalog mutation refetches the page instead, which would be a visible lag for a single star), and refetches only when the favorites filter is on, since the un-starred entry then has to leave the page.

`queryCatalog` (`server/catalogQuery.ts`) is pure and unit-tested (`server/catalogQuery.test.ts`): search is AND over whitespace-separated terms against title + filename, sorting is by `uploadedAt` descending with the id as a tie-break (two uploads can share a millisecond, and an unstable sort there would make entries jump between pages).

### The core pipeline (`src/engine/`, `src/components/PianoScore.tsx`)

0. **`osmd.EngravingRules.CursorIgnoreRepetitions = true`** (set in `PianoScore.tsx`, right after `render()` and before `onReady` fires) makes the cursor walk straight through the piece regardless of any repeat barlines, instead of following them. Set here because it must apply before the very first cursor walk (`extractExpectedEvents`, called from `onReady`) as well as every later `next()` step -- both read the same `osmd.cursor`, so setting it any later would only affect one of the two and desync them. This trades off a genuinely repeated section only being played once instead of twice, in exchange for never getting stuck: a malformed score can carry a repeat barline with no matching close (seen in a real downloaded score -- an opening repeat and a normal final barline, but no closing repeat anywhere in between), and without this, such a score's cursor loops back through the open repeat forever, `engine.state.completed` never becomes true, and the End screen never shows.

0. **`ScoreParser.playableInstrument(osmd)`** narrows `cursor.NotesUnderCursor()` (in both `extractExpectedEvents` and `PianoScore.tsx`'s `requiredNotesUnderCursor`) down to a single instrument by matching `Instrument.Name` against `/piano|klavier|keyboard/i`, only when exactly one instrument matches -- otherwise every note under the cursor counts, same as if this didn't exist. Exists because some "piano/vocal" sheet music editions add a separate vocal melody staff for a singer to follow, which would otherwise silently join every expected chord alongside the real piano notes. **Matched by name, not `Instrument.HasLyrics`** -- tried that first, but confirmed against a real downloaded piano/vocal score (via a throwaway OSMD+jsdom repro, not by reasoning about the source) that OSMD's `HasLyrics` is unreliable per instrument: it reported `true` for the *Piano* part too, not just the actual vocal one, so "instruments without lyrics" found zero candidates and silently filtered nothing. `PianoScore.tsx`'s mount effect also sets the non-matching instrument(s) `Visible = false` (+ `updateGraphic()` before the first `render()`, since `Instrument.Visible` is read from the graphical model) so the vocal staff is hidden from rendering entirely, not just excluded from required notes.

1. **`ScoreParser.extractExpectedEvents(osmd)`** walks the OSMD cursor once and produces a flat `ExpectedEvent[]` (`{ index, pitches, measureNumber }`), one entry per playable position (a single note or a chord). It filters out two kinds of cursor positions that must NOT require a keypress:
   - rests
   - tie continuations (`isTieContinuation`, exported from this file) -- a tied note sustains, it isn't re-struck. `PianoScore.tsx`'s cursor-stepping (`next()`, `goToEventIndex()`) uses the same `requiredNotesUnderCursor()` filter to stay index-aligned with this list; if that filter ever drifts out of sync between the two, the OSMD cursor and the WaitEngine's `currentIndex` desync and note coloring silently breaks (nothing colors at all) even though playback logic still advances correctly.
   - `noteToMidi(note)` converts OSMD's `Note.halfTone` to a standard MIDI number (`halfTone + 12`) -- do not reconstruct pitch from `Pitch.Octave` directly, it uses a different internal octave convention (`Pitch.OctaveXmlDifference`) than the MusicXML octave and will be off by whole octaves.

2. **`WaitEngine`** is a pure, DOM-free state machine: `noteOn(pitch, timestamp)` returns `'waiting' | 'error' | 'done'`. Chord notes can be played in any order, held together within `chordToleranceMs` (`DEFAULT_CHORD_TOLERANCE_MS`, 300ms) of the first note of the attempt; a correct note arriving after that window expires the earlier ones (fresh attempt, not accumulated). **Notes written together must be struck together**: the window used to be 2000ms, which accepted one note and the other a second later, i.e. a chord played as two notes; 300ms leaves room for two hands landing slightly apart and no more. An expired partial chord is not an error, it just has to be played again. The UI's own decay timer is separate from it (`WRONG_NOTE_DISPLAY_MS`, 2s, how long a wrong key stays red), since a few hundred milliseconds is too short to see which key was hit. A wrong note always fully clears held progress immediately, regardless of timing. `expireStaleHold(now)` lets a UI timer proactively expire a stale hold (rather than only checking lazily on the next keypress) so the screen can visually decay even when the user just pauses.

3. **`PianoScore`** (imperative handle via `forwardRef`) owns the live `OpenSheetMusicDisplay` instance and all note-coloring. The sheet only ever shows two colors: yellow (`#eab308`, not yet held) and green (`#22c55e`, correct -- persists permanently once completed, `next()` never resets it). There is no "wrong note" color on the sheet itself -- `syncNotes(heldPitches: number[])` just recomputes green/yellow from the engine's actual held pitches every time; a wrong keypress is shown precisely on the `VirtualKeyboard` instead (below), not by reddening other expected notes vaguely. Coloring is done directly on SVG elements (`colorNotes`/`tryColorNoteFast`), not by calling `osmd.render()` per keystroke -- a full render() took ~370ms on a large real-world score. Three non-obvious things this depends on:
   - a chord's notes share one VexFlow SVG group; `vfnoteIndex` picks the correct notehead within it
   - up to OSMD 2.1 the notehead was a `g.vf-notehead` whose child `<path>` carried its own explicit `fill`, overriding the group's, so both had to be set. Since 2.3 the notehead is a single `path.vf-notehead`; the code still sets both, which covers either structure (a regression check counting green elements sees half as many since the upgrade, and that is why)
   - some notes (seen on complex real scores) have no resolvable graphical reference via the fast path. `colorNotes` sets their `note.NoteheadColor` so a later render (zoom, section crop) can pick it up, but **deliberately does not call `render()` to force the color through**. That fallback used to be there and made things strictly worse on a real 216-measure score whose measures make OSMD log `SkyBottomLineCalculator: width not > 0`: one hand-mode switch ran several full renders of the whole piece (~30s frozen tab, console flooded with that warning), and OSMD's `NoteheadColor`-during-render didn't apply the color anyway, so the yellow "cursor" disappeared entirely. An unreachable note now just stays uncolored until the next render that happens for another reason.
   - `noteColorsRef` is kept as exactly "the notes currently colored away from default" (a `DEFAULT_COLOR` assignment deletes its entry), which is also the set `goToEventIndex` clears. That jump used to walk the cursor over the whole piece collecting every note in it -- O(all notes) instead of O(colored notes), and it fed thousands of never-colored notes through `colorNotes` on every jump.

   `drawComposer`/`drawLyricist`/`drawCredits` are all off -- those credit lines aren't covered by `drawTitle: false` and otherwise push the whole staffline down, most visible in scroll mode where there's no full page of margin to absorb it.

4. **`Practice.tsx`** is the glue: subscribes to `useMidi`'s note-on stream, feeds `WaitEngine.noteOn()`, and drives `PianoScore`'s imperative methods (`next()`, `syncNotes(heldPitches)`, `goToEventIndex()`) plus the decay timer described above. `wrongPitches: number[]` accumulates (not replaces) every wrong pitch since the last decay/advance, so playing several wrong notes at once shows all of them on the keyboard, not just the last one. It also tracks session stats (`SessionStats`): `successPercent` is first-try accuracy (percentage of events with zero wrong presses before completion), not `(total-errors)/total`, which can go negative if one event is retried many times.

5. **`VirtualKeyboard.tsx`** is an optional on-screen keyboard (off by default, toggled via a button in `Practice.tsx`) that mirrors `expectedPitches`/`heldPitches` (yellow/green, same scheme as the sheet) plus `wrongPitches` in red -- the only place a wrong note is ever shown in red.

   **It always draws the same 88 keys (A0 to C8), at a width that depends only on the container** (`TARGET_VISIBLE_WHITE_KEYS` = three octaves, clamped between `MIN_WHITE_KEY_WIDTH_PX` and `MAX_WHITE_KEY_WIDTH_PX`), and scrolls to reach the rest. It used to render exactly the piece's range fitted into 100% of the width, which made the scale differ per piece and, worse, change *mid-practice*: an out-of-range wrong note widened the range, so every key silently resized and shifted while the player was reading it. A fixed instrument is what makes a screen position keep meaning the same pitch. The cost is that a note outside a real piano's range is not drawn at all (only a controller reporting outside 21..108 can produce one, and the wrong note is still named in text), and that `lowestPitch`/`highestPitch` now only tint the keys the piece never uses and decide where to scroll when a piece loads.

   **Two landmarks answer the octave problem**: every C names its octave, and middle C carries a filled indigo badge. On a perfectly repeating pattern of keys with a moving viewport, a highlighted key an octave up otherwise looks exactly like the one it replaced. **Wrong notes never move the view**: the scroll follows the expected and held pitches only, so a slip two octaves off cannot drag the keyboard away from the notes actually being played. Such a note is still coloured red where it falls, and if that is off screen it stays off screen -- a deliberate trade, since the view belongs to what has to be played rather than to the mistake. The **follow-the-chord scroll only fires when the active keys are not already comfortably visible** (`SCROLL_COMFORT_WHITE_KEYS`), and animates when it does: re-centring on every event was itself part of the problem, since the keyboard slid under the highlight so the highlight never appeared to move. Three visible octaves also mean an ordinary two-hand chord plus its melody note fit on screen at once, so the common case scrolls not at all.

   The keys are drawn as top-to-bottom gradients (`KEY_FACES`) under a dark fascia, with a held key shaded as pressed rather than resting. That is presentation only: the state hues are the same yellow/green/red the sheet uses, and nothing about what a colour means changed.

   It also shows **which hand plays each expected key, and which finger the score names for it**. Both take the whole key, not a strip along its bottom: at three visible octaves a key is about thirty pixels wide, and the first version of this (a twelve-pixel bar carrying an `R`/`L` letter plus a digit) was unreadable at the only distance this screen is ever used from. So an expected key is painted **in its hand's hue instead of yellow** -- blue for the right hand, purple for the left -- with the finger as a large digit across the key and no letter beside it, since the key's own colour already says the hand.

   - **Yellow was not lost, it was spent.** Its whole job was "press this", and blue/purple says that *plus* which hand, so it stays only as the answer for a score whose hands are not knowable. Held (green) and wrong (red) still win over both, because what just happened has to beat what to do next -- and those two are the colours the sheet and the keyboard still have to agree on. A key **both** staves write is painted as a hard 50/50 split of the two hues rather than picked one way.
   - **The digit replaces the octave label on its key** while the note is expected (`renderOctaveLabel` returns null there). The label is a landmark for finding a position on a keyboard at rest, which is not what a highlighted key with a finger number on it is for, and the two want the same corner. Its size is derived from the key width (`FINGER_LABEL_WIDTH_RATIO`, floored and capped) rather than fixed, since the key is between 26 and 48px wide depending on the container.
   - **The hand identity travels from where it is actually known**: `ExpectedEvent.hands` is filled in by `extractExpectedEvents` (parallel to `pitches`, one entry per note, so a pitch written on both staves keeps both answers rather than collapsing into a pitch-to-hand map), `selectHandStaves` decides which staff is which hand with the exact rules `selectHandStaff` already used for hand mode, and `handPitchesOf` (`engine/handPitches.ts`, pure and unit-tested) splits the current event into the two lists the keyboard takes. Every one of those steps **says nothing rather than guessing**: a score without an unambiguous pair of hands (single staff, a generated exercise already scoped to one hand, an organ's three staves) yields `null` hands, two empty lists, and a plain yellow key -- the same conservative answer hand mode itself gives there.

   The fingering comes from the file and only from the file: MusicXML puts it in `<notations><technical><fingering>`, OSMD fills `Note.Fingering` from it at parse time, and `noteFinger` (`ScoreParser.ts`, structurally typed so it is unit-tested without a loaded OSMD) reads it. Four things it deliberately does *not* do:
   - **It never computes a fingering.** A suggested fingering is an editorial decision, and one invented under the player's hand would be worse than the blank. A file that states nothing shows nothing, which is common: of the local corpus, nearly every `music21`-exported `.musicxml` carries fingerings but only about one MuseScore `.mxl` in seven does, and density inside one file ranges from a handful of notes to all of them.
   - **A label naming several fingers yields its first one.** `43` (one element whose text is two digits, not two elements -- seen twice in a downloaded Tchaikovsky) is a substitution: strike with 4, swap to 3 while holding. Under that reading and under the "4 or 3" one alike, the first digit is the finger that actually presses the key, which is the only question a highlighted key asks, so there is nothing to guess. Everything else is dropped: circled digits (about 1% of the corpus's fingerings), parenthesised alternatives (`(4-5)`), prose (`etc.`). The circled form especially means different things in different editions -- an alternative, a substitution, the other hand -- so it names no striking finger to fall back on.
   - **Two notes of one pitch naming two different fingers cancel out** and the key shows none (`handPitchesOf`), since only one number fits under a key. One stated finger plus one silent note is not a disagreement, so the stated one stands.
   - **The finger is independent of the hand**, both ways: `fingerByPitch` travels inside the same `HandPitches` (same event, same pass, same key) but a single-staff score whose hands are unknowable can still name fingers, and shows them dark on the yellow face.

### Scroll mode (`layoutMode: 'page' | 'scroll'` on `PianoScore`)

An alternative to the default paginated layout: the whole piece renders as one continuous horizontal staffline (OSMD's `renderSingleHorizontalStaffline`) that auto-scrolls sideways instead of the vertical multi-system page. Deliberately reuses `WaitEngine`/`ScoreParser`/the coloring logic completely unchanged -- only the layout and scroll direction differ. Toggling the mode remounts the whole OSMD instance (the option can only be set before `load()`), so practice progress resets to the start; this was judged an acceptable trade-off since the mode is picked once, not flipped mid-piece.

Three OSMD quirks this ran into, all silent (no exceptions, no obviously-wrong output) and worth remembering before touching this code again:
- **`g.vf-measure` DOM element count is per stave, not per measure** -- a piano score has 2 staves (treble+bass), so `querySelectorAll('g.vf-measure').length` is 2x the real measure count. `fitScrollZoom` uses `osmd.Sheet.SourceMeasures.length` instead. Getting this wrong silently computed exactly half the intended zoom.
- **`EngravingRules.SheetMaximumWidth`** (default 32767, a Canvas-backend leftover -- SVG has no such limit) caps a single horizontal staffline's total width and squishes measures toward zero width past it (visible as `SkyBottomLineCalculator: width not > 0` console warnings) instead of erroring. Any real multi-hundred-measure score zoomed in to show only a handful of measures at a time needs far more than 32767 total width, so `PianoScore` raises it (`SCROLL_MODE_SHEET_MAXIMUM_WIDTH = 300000`) before `load()` -- same load-order constraint as `renderSingleHorizontalStaffline` itself.
- **The cursor element has a CSS transition on its position** (OSMD animates it moving), so `cursorElement.getBoundingClientRect()` read right after `cursor.next()`/`cursor.show()` can capture a mid-animation (stale) value instead of the target. `scrollCursorIntoView` reads `cursorElement.style.left` instead -- a plain inline style set synchronously, unaffected by the transition's visual animation -- to compute where to scroll to.

`fitScrollZoom` picks a zoom level from two constraints and takes the *smaller* (less zoomed-in) of the two, never the bigger -- so a score's aspect ratio can leave some unused vertical room, but never clips the bottom staff out of the container (`overflow-y: hidden` in scroll mode, so anything below the container's height is just gone, not scrollable):
- width: sample the first few measures' actual on-screen width (not a whole-piece average -- the opening is usually less dense than a piece's busiest sections, so an average zoom-fit undershoots and shows more than intended right when the player starts) and zoom to fit `SCROLL_MODE_TARGET_VISIBLE_MEASURES` (4.5) of them across the container's width.
- height: zoom so the staffline fills the container's height rather than leaving blank space below it.

The fit is redone when the container changes size (the virtual keyboard shown or hidden, a rotation): a `ResizeObserver` re-centres the staff and, past a 3% change of the fitted zoom, redraws it (`refitScroll`, which keeps what the fit was measured from in `scrollFitRef`, so nothing is sampled again). OSMD's own cursor image stays in the layout, since the scroll reads its position, but is hidden in CSS (`img[id^='cursorImg-']`), not only by an inline opacity.

`scrollCursorIntoView` (scroll mode only; page mode still uses the browser's own vertical `scrollIntoView`) keeps the cursor at a fixed look-ahead position (`SCROLL_MODE_LOOKAHEAD_FRACTION`, 30% from the left edge) rather than centering it or waiting until it reaches the edge, so upcoming measures are always visible to anticipate. OSMD's own cursor-follow (which would otherwise also auto-scroll on every `cursor.next()`, gated by `CursorOptions.follow`) is explicitly disabled after load, so only this one scroll call ever drives the container -- two competing auto-scrolls fighting each other was visibly janky.

Remounting `PianoScore` (source or layoutMode change) calls `containerRef.current.replaceChildren()` before constructing a new `OpenSheetMusicDisplay` -- OSMD doesn't clear a container it didn't create itself, so without this the previous instance's SVG (same `id`, now duplicated) is left behind and `document.querySelector('svg')` silently keeps finding the stale one.

### Reading quiz (`engine/readingQuiz.ts`, `engine/ReadingQuizEngine.ts`, `components/ReadingStaff.tsx`, `pages/ReadingQuiz.tsx`)

The one exercise that needs **no MIDI keyboard and no piano**: a note is drawn on
a staff and named with seven buttons (latin names, `do` to `si`, the reading UI's
own vocabulary -- everything else in the app speaks letter names). It exists
because Safari on iOS has no Web MIDI at all and, away from home, there is no
keyboard either, so until it there was nothing the app could offer in that
situation. It is a **tab in `ExerciseSetup`** (which drill to do is a setting,
like Hanon) but **not an `ExerciseKind`**: the other two tabs build a MusicXML
file for `Practice`, while this one has no cursor, no `WaitEngine` and no MIDI,
and goes to its own screen (`SetupTab = ExerciseKind | 'reading' | 'sequence' |
'chords' | 'intervals' | 'rhythm'`, the last five being the screen drills). `App` owns
that tab (`setupTab`, lifted through `onTabChange` as soon as it changes, not
only when a drill starts) because `ExerciseSetup` is remounted on every visit:
seeding it from `ExerciseKind`, which cannot hold `'reading'`, sent every return
from a quiz -- by the screen's own back button or by the browser's -- to the
keyboard-drill tab instead of the one the player left.

- **One score per round, one measure per question.** `createReadingRound` emits
  the whole round as a single MusicXML with one whole note per measure;
  `ReadingStaff` loads it into one OSMD instance and moves from question to
  question by cropping to one measure
  (`MinMeasureToDrawIndex`/`MaxMeasureToDrawIndex`, the section modes' own crop).
  One OSMD instance per question is far too heavy for a rapid-fire quiz, and a
  hand-drawn SVG staff would be a second notation renderer to keep in step with
  the practice screen (and would need the Bravura glyphs for the clefs). The crop
  redraws the clef on every measure, which is what makes this work at all.
- **Making one cropped measure fill the container took four fixes**, each
  silent, and all four are the reason `readingStaffViewport.ts` looks the way it
  does (the box maths lives there, structurally typed and unit-tested, so
  `ReadingStaff.tsx` only applies the answer to the SVG). OSMD renders a whole *page* into the SVG with the cropped measure in its
  top left corner, so untouched the staff occupies about a tenth of the screen
  whatever the container's size. Setting the SVG to `width/height: 100%` does
  nothing, because OSMD wraps it in a div it sizes itself, so the percentages
  resolve against nothing and the SVG keeps its page-sized layout box: it has to
  be given explicit pixels from the container. And the staffline's model box
  (`GraphicSheet.MusicPages[0].MusicSystems[0].StaffLines[i].PositionAndShape`,
  in OSMD units, 10px per unit times the zoom) is **not** the five lines centred
  on their middle, so building a window centred on it cut the top of the staff
  off. The viewBox is therefore the **union** of that model box and the drawn
  content's own `getBBox()`, which cannot clip whatever the model box turns out
  to mean, while still holding the scale roughly steady between questions since
  the model box dominates it and does not follow the notes. And there is one
  staffline, and one `g.vf-measure` element, **per stave**: a grand staff round
  (`clefMode: 'both'`) draws two of each, and a bass question's note lives
  entirely on the second, so a window built from `StaffLines[0]` and
  `querySelector('g.vf-measure')` left that note off screen and the question
  looked like it had no note at all while a treble-only round was fine. Both are
  unioned over all of them, never indexed at `[0]`.
- **Ranges are diatonic, not chromatic.** `ledgerLevel` is how many ledger lines
  past the staff a note may go, and one ledger line is two diatonic positions, so
  every bound lives in a diatonic index space (`octave * 7 + step`) rather than
  in semitones. The quiz is deliberately natural notes only, in C, for now.
  `readingRange()` exists so the setup screen can name the actual notes in play
  ("C4 (do) to A5 (la)"): "ledger level" is jargon that says nothing about what
  will appear on screen, and the first version of that control was unusable.
- **Two answer modes** (`ReadingAnswerMode`): tap one of seven latin names, or
  tap the note's own key on the `VirtualKeyboard`. The second is the more useful
  drill, since reading is note-to-key, not note-to-letter, and it is the only one
  that **judges the octave** (naming a note says nothing about which one was
  meant), so its confusion stats keep the octave too (`pitchLabel`, "do4"). The
  keyboard highlights nothing until the answer is revealed: the same
  `expectedPitches` that colour a key also drive its follow-the-notes scroll, so
  passing the answer in would point at it even when it is off screen. Its
  `onKeyPress` prop is deliberately optional and unused during practice, where
  the keyboard mirrors the MIDI keyboard and must not become a way to play notes
  with a finger.
- **The seven name buttons can be shuffled** (`ReadingNameOrder`, a setting, off
  by default). In scale order they let the round be answered without reading
  anything: knowing where one name sits on the staff, a note two positions below
  it is two buttons to the left, so the drill becomes interval arithmetic. The
  shuffle is drawn once per round from the round's own seed (`ReadingRound.
  nameOrder`, so it is stable while the round lasts, replays identically, and
  rerolls with the round), and `isCountableOrder` rejects every arrangement the
  counting still walks: not just do-re-mi, but each of its rotations, the
  reversal, and any ladder on a constant step (do fa si mi la re sol). Under 1%
  of the 5040 arrangements are rejected, so rerolling is cheap. The number-row
  shortcut answers **the button at that position**, not a fixed note, or it
  would hand the arithmetic straight back.
- **A wrong answer does not advance and names the right note.** The question
  stays until it is answered correctly, and the correct button turns green after
  the first miss: a quiz that only ever says "no" teaches nothing. Accuracy
  counts first attempts only (`successPercent`), so revealing costs no stat.
- **A quiz is recorded as an ordinary `PracticeSessionRecord`**, with a third
  `SessionSource` kind, `reading`, written on start, on a 15s heartbeat and on
  unmount exactly like a practice session. That buys the cross-device sync, the
  sitting grouping and the streak for free, and a quiz on the phone *does* keep
  the daily streak alive, which is the whole point of training away from the
  piano. Practice *time* is reported split by `source.kind` instead, so a week of
  quizzes cannot read as a week of playing. `practiceMode` and `handMode` are
  optional on the record because a quiz navigates nothing and uses no hands.
  `ReadingQuizEngine` fills the same `ExerciseSessionStats` a played session
  does, so `notes.confusions` reads "shown a do, answered re", which is the most
  useful number the exercise produces.

### Note-order drill (`engine/noteSequence.ts`, `pages/NoteSequenceQuiz.tsx`)

The second keyboard-free drill: a note, an arrow, and the same seven name
buttons. It exists because the sequence is only ever learned forwards, so going
down from anything other than do means silently reciting from the start, which
is what makes sight-reading slow.

- **Every question jumps.** The note is drawn fresh each time, unrelated to the
  one before, and never repeats the previous question's note. A chained round
  (each question starting on the last answer) was built first and rejected on
  use: knowing where the previous answer landed makes half of the next question
  free, and walking the sequence in order is exactly the forwards recital the
  drill exists to replace.
- **Downwards is the default, and the only direction worth drilling.** Naming
  the note *above* another is something everybody has by heart, musician or not,
  so a round of it measures nothing. Upwards is still offered because a third up
  (do to mi) is not memorised the way a second up is.
- **The buttons are always shuffled here**, with no scale-order option, unlike
  the reading quiz: in do-re-mi order "the next note up" is literally the button
  to the right, so the whole drill would be answerable without knowing a name.
- **The prompt is laid out the way the notes sit**: going up draws the unknown
  above the known note, going down draws it below, and the arrow and the caption
  each say it again. A single glyph is the one thing that must not be misread.
- Its `SessionSource` kind is `'sequence'`, but its *time* is reported as
  reading (`activityOf`, see below): the activity split separates the keyboard
  from the phone, not one screen drill from another.

### Chord-reading drill (`engine/chordQuiz.ts`, `engine/ChordQuizEngine.ts`, `pages/ChordQuiz.tsx`, `components/ChordLesson.tsx`)

The third screen drill: an inverted triad drawn on a staff, and buttons to name
it. Structurally it *is* the reading quiz --
one MusicXML for the whole round, one chord per measure, one OSMD instance with
`ReadingStaff` cropping to the current measure -- so the new code is the
generator, the step machine, and the lesson. It is the one screen drill that can
*optionally* want a real keyboard (the `play` step below); with that step off it
is keyboard-free like the other two, which is why it still counts as reading
time in `activityOf`.

- **The settings are independent axes, not levels** -- accidentals, stacking,
  what is answered (up to three steps, see below), clef -- and **two of them
  decide whether the exercise asks anything at all**. That framing was arrived at by building the
  restricted version first and watching it fail twice, so it is worth keeping.
- **`accidentalMode: 'none'` makes the quality un-measurable, which is why it is
  not the real drill.** With no accidental, every root-position triad of do
  major is the same drawing -- do-mi-sol and re-fa-la are indistinguishable as
  pictures -- so the quality cannot be read off the spacing and can only be
  recited from a seven-row table. That table is **not a rule**: it holds inside
  do major and nowhere else, and presenting it as the lesson taught a player
  something false (sol is not "a major chord"; *in do major* the chord on sol is
  major). `'all'` frees root and quality apart -- sol major and sol minor both
  come up -- so the only thing that answers is measuring the gap between the
  bottom two notes, which is the method that survives a change of key. Keep
  `'none'` as a warm-up, never as the default teaching.
- **Root position alone makes the drill pointless in `chord` mode, so the
  default inverts** (`ChordStackMode`, `'all'`). With the chords never inverted
  the root is the bottom note, so naming the chord is naming the bottom note --
  the reading quiz with two notes drawn on top. This was argued from the start,
  conceded when it was asked for anyway, and then confirmed by *playing* it, so
  it is settled: the fix is inversions, not accidentals (with those you still
  read the bottom note, plus an accidental). `'root'` survives as a setting
  because `quality` mode is still a real question there -- reading the bottom
  note and recalling its quality is one recall step more than naming it -- and
  because it is how the table itself is learnt. **The general lesson, recorded
  in IDEA.md: a change that makes the material harder is not the same as one
  that makes the question deeper, and only the second earns a rung.**
- **One rule covers every inversion, and it is a property the tests assert
  rather than a comment**: root position is two stacked thirds (three evenly
  spaced staff positions), any inversion opens exactly one fourth-wide gap in
  the stack, and **the note immediately above that gap is the root**.
  `STACK_OFFSETS` holds the three shapes in diatonic steps from the root (note
  that for inversions 1 and 2 the root's own position is not in the stack at
  all -- it appears an octave up, at +7), and `chordQuiz.test.ts` verifies the
  gap rule over all 42 placements. That rule is the whole difference between
  this drill and the reading quiz, so `ChordLesson` teaches it as section 2.
- **Each (clef, inversion) draws from one ascending run of seven roots**
  (`baseRootFor`), not from a per-chord placement. An inverted stack is taller
  and sits higher above its root, so the octave keeping do4-mi4-sol4 on the
  staff does not keep mi4-sol4-do5 on it -- the base is therefore per
  inversion, chosen so the whole run centres in the clef's window
  (`NOTE_WINDOW`: staff plus one ledger line either side). Centring each
  *chord* independently was tried first and looked arbitrary, because it was:
  it put the do chord an octave above the other six. The unit test that every
  note of every placement stays within one ledger line of the staff is what
  guards the cropped measure from clipping, and it is the reason no browser is
  needed to trust the register.
- **A question is asked in up to three steps, not answered in one tap**
  (`ChordAnswerStep`: `root`, `quality`, `play`, checkboxes in `ExerciseSetup`
  and always asked in that order). `root` taps the chord's own name among the
  seven note names, which is the operation performed when playing a piece
  written on chords -- "that is a sol chord" -- and it is the step the drill
  exists for; `quality` taps major/minor/diminished; `play` plays the three
  keys on a real MIDI keyboard. Four things are worth knowing before touching
  this:
  - **The alternative was a single tap naming both** ("sol minor"), and it was
    rejected on the ladder's own rule: twelve roots times four qualities is not
    a keypad, so it would have to draw a subset of candidate buttons, which
    turns recall into elimination (IDEA.md). Two taps keep both keypads small
    and real, they are genuinely two operations (find the root by the
    fourth-wide gap; measure the quality, which on an *inverted* stack can only
    be done once the root is known -- hence the order), and asking them apart
    is the only way to know **which of the two** was missed.
  - **Naming the root still IS naming the chord while there is no accidental**,
    because in do major the root decides the quality, and it needs no
    chord-specific engine code: `NamingQuizEngine.answer` judges
    `question.step`, which is why that field is named `step`. That shortcut is
    also why **a round that asks for the root is restricted to natural ones**
    (`chordPlacements` filters on `answerSteps`): seven name buttons cannot say
    "fa sharp". A quality-only or play-only round has no such limit and sees
    the whole material. Giving the name answer the full twelve roots means
    drawing a subset of candidates -- see IDEA.md; decomposing into a letter
    plus an accidental keypad would be the cheaper fix and is not built.
  - **The `play` step costs the stats nothing, deliberately.** Once the chord is
    named its keys are determined, so there is no knowledge left to test, only
    the physical mapping -- it is practice, not assessment, and it is the one
    step that binds a written stack to a position under the hands. So a wrong
    key does not advance and is shown in red, but it is not an error and cannot
    cost the first-try credit of a chord that *was* read correctly (a fat
    finger is not a misreading), and the step is **not timed** either: the
    response clock stops as it is entered (`NamingQuizEngine.stopResponseClock`),
    so seconds spent hunting for keys never land in the round's reading times.
    It judges the **exact octave**, which is the whole point of it. The chord
    itself is judged by a `WaitEngine` holding one expected event -- the
    practice screen's own code, so any order and the chord tolerance come free.
  - **It is a plain setting, never gated on a device being detected.** The
    player knows whether a piano is in reach; a drill that silently drops a step
    because the keyboard was plugged in late is worse than one that waits. The
    `MidiDevice` picker is rendered beside the step so an absent device says so
    instead of the screen appearing frozen.

  Multi-step is the only thing `ChordQuizEngine` adds to `NamingQuizEngine`
  (`judge`'s `advance` parameter: a sub-answer counts as a correct tap, but
  answered/first-try/combo/response-time stay per *question*). The inversion is
  never asked for, for the same reason it never was: naming the right root on an
  inverted chord already proves the inversion was resolved. It is named in the
  reveal, and splitting the summary's accuracy by inversion is the open
  follow-up.
- **A miss reveals only what the step it was given at asked for.** Revealing
  "re minor" on a missed root would hand the quality step its answer, and
  spelling out the three notes would hand over both -- so the full name and the
  note list only appear once nothing is left to leak. For the same reason the
  `play` step does not highlight its keys until they are revealed: the
  highlight also drives the keyboard's follow-the-notes scroll, so lighting
  them would point at them even off screen, and the keyboard opens on the
  **clef's** register (`chordNoteWindowPitches`) rather than on the chord. The
  chord's name *is* shown during that step once a naming step has answered it,
  since binding the name to the position is the point; in a play-only round it
  is not, because reading the stack is still the question there.
- **The seven name buttons are in scale order here, with no shuffle option**,
  unlike the reading quiz. The shuffle exists there to stop a note being found
  by counting buttons from a known one; the trade is worse here, since the
  answer is a chord's name learnt as a whole and finding it among seven familiar
  positions is part of naming it fast. `ChordRound.nameOrder` still carries the
  order, so a later rung can change it without touching the screen.
- **The buttons come from the material, not from a constant.**
  `chordQualitiesInPlay()` derives them from the diatonic table, so the
  augmented button appears by itself on a rung that can produce one, and no
  round ever shows a button that cannot be the answer (which would tell the
  player what is coming).
- **An accidental never moves a note**, it is a symbol on a notehead, so the
  per-inversion run of seven root *letters* is unaffected by `accidentalMode`
  and so is the window check with it. That is why adding accidentals cost the
  placement code nothing: `PLACEMENTS` just gained the alteration and quality
  dimensions on top of the same runs.
- **A quality is obtained by altering the third and fifth, never by changing a
  letter** (`spellTriad`): the three letters are fixed by the stack, so each
  alteration is just the gap between what `QUALITY_INTERVALS` requires and what
  the natural letters already give. Two spellings are refused -- anything
  needing a double accidental, and the four notes that cross a natural half-step
  (`AWKWARD_SPELLINGS`: mi♯, si♯, fa♭, do♭). The cost is visible and tested: fa
  diminished and mi/la/si augmented cannot be drawn on a natural root at all.
  Respelling them is not an option, since a triad must stay three letters two
  apart or it stops looking like a chord.
- **One pipeline for three materials** (`chordQuiz.ts`): do major with no
  signature, a random key, or the catalog's pieces (`keyMode`, `material`).
  Each produces `SpelledChord`s (root letter, alterations, bottom tone,
  signature, draw group, source); `askable` applies the shared settings,
  `chordMaterial` picks the round's one signature, `drawChord` draws group
  then chord, `placeChord` stacks it on its clef's run. A new material is a new
  producer, nothing else.
  - **Keys** are derived from the signature count (`keySignatureAlter`,
    `keySignatureTonic` in `musicKeys.ts`, not a second key table), drawn
    weighted by the catalog (`GET /api/key-signatures`), major/minor 50/50. The
    point is the implicit alteration; the key is never shown, only named in
    the reveal. With a key, `accidentalMode: 'all'` adds the altered chords
    pieces really use (`ALTERED_KEY_CHORDS`), at `DIATONIC_SHARE`.
  - **Catalog chords** are one-stem stacks reducing to a triad
    (`server/scoreChords.ts`, `GET /api/chords`), redrawn close on one staff
    with their spelling and bottom tone. One signature per round, piece first
    then chord (a few pieces hold most block chords). No mode, so no degree;
    the piece and measure are shown above the staff.
  - **The name buttons are spelled by the signature** and answered by the
    letter, so a root-step round never draws a root that departs from it
    (`hasRootInKey`). A sign is printed exactly where a note departs from the
    signature.
  - **`both` clefs** draws a grand staff, each chord on its own clef's staff;
    the `play` keyboard follows the question's clef.
- **Finding the keys is shown on screen and asked only on real hardware.**
  Answering by tapping the *virtual* keyboard was rejected on use as too
  imprecise, and that rejection stands -- a real MIDI keyboard is a different
  proposition, and it is what the `play` step uses. So a missed chord that is
  not going to be played still reveals a `VirtualKeyboard` with the three keys
  lit, once the answer is out so it can never give it away.
- **A miss reveals the chord's full name** ("re minor -- the ii of do major"),
  not just the right button. The degree is appended only for do major's own
  seven (`ChordQuestion.degree` is null otherwise): a degree names a chord's
  place in a key, so printing one for sol minor would name a key the round is
  not in. The degree is never asked for and is shown every
  time it is revealed, because that is the label the same chord carries
  everywhere else. Accuracy counts first attempts only, so revealing costs no
  stat -- the same trade the reading quiz makes.
- **`ChordDiagram.tsx` hand-draws a staff in SVG, and that is not a second
  notation renderer.** The reading quiz's own note says a hand-drawn staff would
  be one, and would need the Bravura glyphs for its clefs -- both true of
  *notation*, neither true of these: they are diagrams. They carry a bracketed
  interval, a highlighted root and a name under each notehead, none of which a
  score renderer draws; they must lay out identically beside each other to be
  compared; they are static; and they have **no clef at all**, which is exactly
  why no music font is needed. Positions are staff steps with 0 = the bottom
  line, the same diatonic counting the generator uses, so a third is 2 and a
  fourth is 3.
- **The lesson is part of the feature, and it teaches a method rather than a
  table.** `ChordLesson` sits in the setup tab, open by default, and its order
  was earned the hard way: what a chord's name is made of (root + quality,
  independent), how to measure the quality (4 semitones major, 3 minor,
  **between the root and the note two letters above it** -- "the two bottom
  notes" is only true in root position, and putting it that way taught a player
  to read an inverted stack's own bottom interval instead), how to do that
  counting with no piano in reach (**one fact**: mi-fa and si-do are the only
  adjacent white pairs, so "is one of them inside these three letters" answers
  it with no counting at all; `HalfStepKeyboard` draws the one octave that fact
  lives on, since the drill is meant to be playable on a phone), how to find the
  root in an inversion, and *only then* do major's seven -- explicitly as what the method produces, not as something to learn. An
  earlier version led with the table grouped as "do fa sol major, re mi la
  minor, si diminished" and a player rightly called it rote nonsense; that
  ordering is the mistake not to repeat. The inversion section **derives** its
  rule rather than stating it: a triad is a ring of three steps (third, third,
  fourth), an inversion only chooses where to cut the ring, and the fourth is by
  definition the step from the fifth back to the root -- so the note above the
  visible gap is the root, always, and there is one rule rather than three
  cases. It is drawn as three diagrams plus a fully worked example, because
  being told the rule twice in prose is what had already failed. **The lesson
  also states out loud that the staff cannot show the quality** -- a major third
  and a minor third are the identical drawing -- because section 4 legitimately
  teaches judging narrow-versus-wide by eye to find the root, and without that
  boundary the obvious generalisation ("it looks narrow, so minor") is wrong and
  was actually made. Its rows are built from the generator's
  own table so the lesson cannot drift from what is asked.

### Interval drill (`engine/intervalQuiz.ts`, `engine/IntervalQuizEngine.ts`, `pages/IntervalQuiz.tsx`)

The fourth screen drill, built like the chord drill without its played step:
one MusicXML per round, one interval per measure, `ReadingStaff` cropping to
the current one. A question asks up to two steps (`IntervalAnswerStep`), the
**number** (letters counted inclusively, pure staff geometry) then the
**quality** (semitones against the major/perfect reference of that number),
in that order because the quality can only be measured once the number is
known.

- **The quality is computed, never stored** (`intervalQuality` from the two
  spelled notes), and the generator only keeps what pieces actually write
  (`ALLOWED_QUALITIES`: no augmented third, no diminished octave). Naturals
  alone already give every common quality (fa-si augmented 4th, si-fa
  diminished 5th); `accidentalMode: 'all'` alters one of the two notes, never
  into mi♯/si♯/fa♭/do♭, which is the chord drill's refusal for the same reason.
- **The five quality buttons are always all shown**, whatever the number, since
  a subset would tell the player what is coming.
- **A missed number reveals only the counted letters** ("fa sol la si"), without
  signs; the full name, the semitones and the two keys on a `VirtualKeyboard`
  appear only once the quality is answered or missed.
- **The page is pinned to the screen height (`h-dvh`) and the staff sits out of
  the flow** (`absolute inset-0`): `ReadingStaff` sizes its SVG in pixels from
  its container, so in the flow it held the card at its first size and the
  reveal keyboard pushed the answer buttons off a landscape phone.
- `IntervalQuizEngine` builds on `QuizScoringEngine`, the part of
  `NamingQuizEngine` that is not answering by note name: an interval question
  has no note name to carry. Its session kind is `interval`, reported as
  reading time by `activityOf`.

### Rhythm drill (`engine/rhythmQuiz.ts`, `engine/RhythmQuizEngine.ts`, `pages/RhythmQuiz.tsx`)

The fifth screen drill, built like the interval drill: one measure of 4/4 per question, `ReadingStaff` cropping to it, two steps (`RhythmAnswerStep`): the **beat** (1 to 4), then the **subdivision** (`'beat' | 'e' | 'and' | 'a'`, only on-beat and "&" at the `eighths` level).

- **The target is coloured in the MusicXML itself** (`<notehead color>` plus the note's `color` attribute, `RHYTHM_TARGET_COLOR`), which OSMD reads at load time and also applies to the stem. No SVG post-processing, and it survives the crop's re-renders. Orange, since rose and emerald already mean wrong and right on that screen.
- **Every note is on B4 with the stem up**: pitch would only be noise, and a fixed stem keeps the beams on one side.
- **Measures are built from cells** (`CELLS`, sixteenths, negative = rest), two-beat cells only on beats 1 or 3, so nothing needs a tie. Beams are explicit per beat, and the sixteenth level is written as real runs (`begin`/`continue`/`end`) with a hook only for a lone sixteenth, since the ostinato's hook-only rule would break `1 1 2` or `1 1 1 1`.
- **The first note of a measure is never asked** (it answers itself), off-beat targets weigh double, and the same position is never asked twice in a row.
- **Only one meter, 4/4**, on purpose: a cropped measure shows no time signature after the first, so a round mixing meters could not be read.
- **Every answered question is held for review until "Next"** (the `review` state in `RhythmQuiz.tsx`), right or wrong, with the whole measure counted out: placing the other notes is free revision. The engine has already advanced by then, so the screen shows `review` instead of its current question, and `showNextQuestion` restarts the response clock on "Next" (`restartResponseClock` in `QuizScoringEngine`) so reading the review is not timed as the next answer.
- A missed beat reveals only the beat; once the subdivision is missed, `CountLine` counts the whole measure out ("1 e & a 2 e & a...") with note starts dark, rest starts struck through and the target in orange. Session kind `rhythm`, reading time in `activityOf`.

**What the screen drills share, and why each piece moved there**:
`QuizScoringEngine` (all the scoring -- combo, first-try accuracy, response
times, confusions), `NamingQuizEngine` on top of it (answering by note name),
`IntervalQuizEngine` and `RhythmQuizEngine` directly on it (number and quality, beat and subdivision), with `ReadingQuizEngine` adding only `answerPitch` and
`ChordQuizEngine` adding its step machine (`answerQuality`, `playNote`, and
`judge`'s `advance` for a question that takes several answers); `useQuizSession` (record on open, heartbeat,
record on unmount -- the cadence is what matters and it is easy to get subtly
wrong, since a phone closes a tab with no cleanup); `NoteNameButtons` (the seven
buttons *and* the number-row shortcut, which must answer the button at that
position rather than a fixed note, or a shuffled order hands the counting back
-- `ChordQualityButtons` is its three-button sibling, deliberately never
shuffled, since three qualities carry no counting shortcut to remove, and
`ChoiceButtons` the generic row the interval drill uses for numbers and qualities);
and `RoundSummary`.

### Gamification (`ScoreHud.tsx`, `engine/grade.ts`, `engine/streak.ts`)

`ScoreHud` is a deliberately colorful, prominent stat strip (best combo / correct notes / errors; the live combo is `ComboOverlay`'s, below) placed directly under the title, separate from the small gray utility-controls row below it -- an earlier plain-text version ("Combo: 3" inline among the other controls) was easy to miss entirely. `currentCombo`/`maxCombo` (session-best, reported in `SessionStats`) count consecutive events completed with zero errors, reset the instant a wrong note lands (not only when the event finally advances); `correctNoteCount` counts every correct keypress, including partial chord hits, not just completed events.

**`ComboOverlay.tsx` draws the live combo big along the top of the score** (both layouts, every mode except Page free, which tracks nothing), because a stat in the strip above cannot be followed while reading. It takes no pointer events, so it never steals a long press or a scroll. Every animation is CSS (`.combo-*` in `index.css`, transform/opacity only, disabled under `prefers-reduced-motion`) and restarts by re-keying the element: a pop per event that settles tilted to alternate sides, a hue per tier (10, 25, 50, with a shimmer from 50), idle motion from 25 (float, then a heartbeat from 50), and every 10 **the counter hops to another of five slots along the top row** (`SLOTS_PERCENT`: left, centre left, centre, centre right, right; it starts on the right), picked at random among the four it is not on, and bursts with a ring and sparks where it lands. The slide is a CSS transition on `left` (`.combo-slot`), the bounce a keyed animation inside it (`.combo-hop`). It stays where it landed until the next milestone, broken runs included. It deliberately never comes down to the middle of the screen: a burst there, over the notes being read, broke concentration. The hop is held in its own state and timer, not derived from `combo % 10`, so the next correct note, which usually lands mid-hop, does not cut it short. Also "New best" once a run beats the run to beat (at least 5): `best`, which Practice passes as `comboToBeat`, the higher of this session's best and **the piece's record from every earlier session** (`scoreBestCombo` over the local log, which every sync merges with the server's, so records from other devices count; read once per piece, real scores only). That record sits on the "Combo" label's own line ("· best 83") rather than on a line of its own, since a phone has no height to spare, and disappears once beaten, and the broken number struck through and falling when a run of 3 or more ends. A break is signalled by `comboBreak` from the note handler's error branch only, never derived from the combo dropping to 0, since a jump or a hand switch also zeroes it without anything being broken. Its face is Luckiest Guy (`font-combo`), bundled in `src/assets/fonts/` with its Apache 2.0 licence rather than loaded from a font CDN.

`computeGrade(successPercent)` maps the existing first-try-accuracy stat to a S/A/B/C/D/F letter grade (S requires a flawless 100% run), shown on the End screen.

`StreakBadges.tsx` renders the streak as pastel pills (Home, ScoreLibrary and ExerciseSetup each used to carry their own plain-gray copy of that line) and renders nothing at all until there is a practice day, so a first-run screen doesn't announce three zeros.

**The daily goal** (`engine/dailyGoal.ts`, `components/DailyGoal.tsx`, on Home under the streak) is today's minutes against a target picked from a fixed list in the bar itself (`DAILY_GOAL_CHOICES`, default 20, per device under the `daily-goal` preference). It counts exactly what the streak and the practice calendar count (`countedSessions`, every activity included), and Home now runs the same history sync as the stats screen on mount (`syncLocalSessionLog` in `api/stats.ts`, shared by both), so minutes played on another device reach the phone without opening Stats first. Hidden for a guest, whose practice is never recorded.

**`src/theme.ts` holds the shared visual decisions** -- `PAGE_BACKGROUND` (the pastel wash, applied to a full-width wrapper, never to the content column), `PAGE_CARD`, `PRIMARY_BUTTON`/`SECONDARY_BUTTON` (one primary per screen), and `STAT_TONES`. Every screen except Practice uses them. `STAT_TONES` keys a pastel family to a *kind of number* rather than to a screen, so a stat keeps its color everywhere it appears (a streak is orange on Home, in the catalog header, on the End screen and in Stats); Home's tiles follow the same idea per intent (amber = exercise, indigo = scores, emerald = stats). Take an accent from those maps rather than inventing a new hue.

**Practice deliberately opts out**: a score needs a calm near-white background to read notes against, and `ScoreHud` is the only accent that screen should carry.

`streak.ts` has no storage of its own -- `getStreakStats()` is `computeStreak(getSessions())` over the session log (see below), since a session is recorded the moment practice starts and therefore already marks the day. `computeStreak` gives current streak (alive if the last practiced day is today or yesterday -- survives until a full day is missed), longest streak, and total days. Day-string diffs use `Date.UTC` on the parsed `YYYY-MM-DD` components rather than subtracting real (local, DST-affected) `Date` instants, so a whole-day gap always computes as exactly 1 regardless of timezone/DST.

### Session log and stats (`types/session.ts`, `engine/sessionLog.ts`, `engine/sessionStore.ts`, `engine/statsAnalytics.ts`, `server/statsStore.ts`, `pages/Stats.tsx`)

Every practice session is recorded as one `PracticeSessionRecord` -- exercise or real score, finished or abandoned -- so new stats can be added later without needing data that was never captured. This replaced two narrower stores (`exerciseStatsStore`, which only kept *completed generated exercises* and no start time, and `streakStore`, which kept only a set of day strings); both were dropped outright with no migration, on the explicit call that a reset was preferable to back-compat glue.

- **A record is written when the session starts, refreshed every `SESSION_HEARTBEAT_MS` while it runs, and refreshed again on unmount**, all under one id (`upsertSession`, not an append). The heartbeat is the point: on a phone, closing the tab or switching apps runs no React cleanup, so "save at the end" would lose both the session and its length. `persistSession` refuses to downgrade a record already marked `completed`, because the heartbeat and the unmount that follows the End screen both still fire after `finishSession`.
- `sessionSource` (`SessionSource`) is built in `App`, not `Practice`: only `App` knows whether the file came from a catalog entry, a one-off upload, or a generator it just ran. Its `title` is denormalized on purpose (computed once by `exerciseSessionTitle`), so the stats screen never needs generator knowledge and a later change to `ExerciseRequest`'s settings shape can't make old records undisplayable.
- **Note-level stats (missed/wrong/confusions/response times) are now collected for real scores too**, and stored on every record; the End screen still shows the response-time breakdown for exercises only, since on a real score those timings are sight-reading pauses rather than reaction times.
- `successPercent` inside a record is first-try accuracy over *the events actually reached*, not over the whole piece -- otherwise every abandoned session would report a near-zero score.
- **`eventsPlayed` and `furthestEventIndex` are different questions and both are kept.** The first is the cursor's final position ("where did they stop"), the second the highest index the cursor ever *advanced* to ("how far did they get"), which is what the catalog's progress bar reads (`engine/scoreProgress.ts`, shared with the server). Only real advances move it, so jumping to the last page invents no progress and working a hard passage backwards throws none away; a hand-mode switch resets it, since the event indices then mean something else. It is optional on the record, and `sessionReachedPercent` falls back to `eventsPlayed` for sessions written before it existed. 100% is reserved for `completed` sessions (a partial run caps at 99), so a full bar always means the piece was actually played to its end rather than rounded up. A one-hand session (`handMode` left/right) counts for half (`handWeight`): finishing it reads 50%, and only a both-hands session can mark the piece finished. The two hands played separately still read 50%, since the max is taken rather than the sum and playing them together is what remains. `Practice` records the *effective* hand mode (`effectiveHandMode`), so on a score with no pair of hands (single staff), where left/right still require every note, the session is recorded as `both` and counts in full.
- **Production was plain HTTP on a bare IP and port for a long time, so do NOT assume a secure context** -- every `[SecureContext]` browser API is missing there while working fine in dev, since localhost always counts as secure. This shipped broken once: `crypto.randomUUID()` for the session id threw `crypto.randomUUID is not a function` and crashed the practice screen in production only. Session ids come from `createSessionId()` (`crypto.getRandomValues`, which has no such restriction, with a `Math.random` fallback); `useWakeLock` guards on `'wakeLock' in navigator`. Anything new must do the same, and testing it means dropping the API in the browser (`delete crypto.randomUUID`) rather than trusting a localhost run.
- **What is recorded and what is shown are two different sets** (`isCountedSession`/`countedSessions` in `sessionLog.ts`). Recording starts when the practice screen opens, so the log necessarily also holds screens that were merely opened; those are hidden from everything the player sees -- a session counts only if at least one key was pressed (right or wrong) and it either completed or lasted `MIN_COUNTED_SESSION_MS` (60s). A *finished* session always counts however short, since a generated 8-measure drill played cleanly in 45 seconds is real practice. This matters most for the streak: without the filter, opening a score and going straight back would earn a practice day. Applied in exactly two read paths -- `getStreakStats()` and the `view` memo in `Stats.tsx` -- so the table, chart, streak and every average agree; the store and the sync still carry the full log, and **nothing is ever deleted**, so the threshold can be revised later without having lost the excluded sessions.
- **A session is one *piece* worked, a `PracticeBlock` is one *sitting*.** A record is created per visit to the practice screen, so a 45-minute sitting spread over three scores is three sessions -- the wrong unit for "how long do I practice". `groupPracticeBlocks` (in `statsAnalytics.ts`, gap `DEFAULT_BLOCK_GAP_MS` = 15 min) groups consecutive sessions into sittings, and the sitting is the unit for every headline number (`blockCount`, `blocksPerWeek`, `averageBlockMs`, `longestBlockMs`); session-level counts stay available as "pieces worked". The stats table lists sittings with their pieces nested underneath, expandable only when there is more than one (a single-piece sitting names it inline instead of costing a row that repeats itself). A block's `durationMs` is the **sum of its sessions' durations, not the wall-clock span** -- the breaks between pieces would otherwise count as practice and disagree with the per-day minutes chart. Changing the mode or hand mode mid-session keeps the same record (same id, same start), so it never splits a sitting.
- **The comparison table leads with the average practice *day*, not the average sitting** (`averageDayMs`, divided by the days with something on them). The per-sitting average was shown alone first and read as a regression on the best week so far: the player was practising more often, in more and shorter sittings, so the average sitting shrank while every day got longer. It is kept, on the row below and without a breakdown. The table splits it underneath into "At the piano" (scores + keyboard exercises) and "Theory exercises" (the screen drills, `activityOf` = `reading`), the total staying the headline since a day of quizzes is still a practice day.
- **Practice time is reported split three ways, never merged** (`timeByActivity`,
  rendered as "Where the time goes"): scores, keyboard exercises, and the screen
  drills. The activity is `activityOf(source)`, **not** `source.kind` directly:
  there are six session kinds and only three activities, since the note-order
  drill counts as reading time -- and a chord round counts as reading only when
  it did *not* ask for the chord to be played, since that step happens at a real
  keyboard (so there the settings decide, not the kind). The split exists to keep time at the keyboard
  apart from time on a phone with no piano in reach, and a row per drill would
  grow every time one is added while the per-drill breakdown is already in the
  session table, where each row carries the drill's own title. Time at the keyboard and time naming notes on
  a phone are different things, and a run of quizzes must not read as a run of
  playing. The streak is the opposite call and stays single, since the point of
  the quizzes is to keep practising on a day away from the piano. The kinds are
  listed in a fixed order and every kind is always reported, so the rows do not
  reshuffle or appear and disappear as the balance between them changes. The
  per-day chart carries the same split as a stacked bar (`DayMinutes.byActivity`),
  and the three colours live once in `theme.ts` (`ACTIVITY_ORDER`,
  `ACTIVITY_TONES`, `ACTIVITY_BARS`) so a colour means the same activity in the
  rows and in the chart. Scores keep the indigo the chart has always used, so a
  day of nothing but scores looks exactly as it did before the split existed.
- **`statsAnalytics.ts` is pure and unit-tested**; the stats screen only formats what it returns. Two rules there are deliberate and easy to get wrong: a weekly rate is always divided by at least one full week (`WEEKLY_RATE_MINIMUM_DAYS`), so two sessions on a fresh account read "2/week" instead of an extrapolated 14; and all-time rates span the days *since the first session*, so the answer is "how often do I practice" rather than being diluted by an old account. `percentChange` returns null with no baseline, which the UI shows as "no baseline" rather than a fake +100%. **There is deliberately no aggregate accuracy and no overall grade** on the stats screen: an unweighted mean of per-session first-try percentages mixed scores, keyboard drills and phone quizzes, weighted an 8-note drill like a 600-note piece, and dropped whenever harder material was taken on, so it measured nothing. Accuracy is shown only where it compares like with like: per session, and best accuracy per score.

**Sync** (`POST /api/stats/sync`, `GET /api/stats`, `<dataDir>/stats.json`): stats used to be device-local, so a phone and a desktop each saw only their own history. The device posts its whole log and gets the merged history back in one round-trip, which it then stores locally. Merging is a plain union by id with no revision numbers and no last-write-wins, and that is safe for one specific reason: the log is append-only and the only way two records share an id is being two snapshots of the same session, so the better snapshot (completed, else longer) always wins -- `mergeSessionLogs` is defined once in `src/engine/sessionLog.ts` and imported by both sides, and is idempotent, so a retried sync is free. There is one shared profile (no accounts). A failed sync is not an error worth interrupting anything for: the screen shows this device's own log and says so ("this device only"), same degradation as an unreachable catalog. Note that `sessionLog.ts` and the type chain it pulls in carry explicit `.ts` import specifiers, because the server typechecks under `nodenext` resolution, which rejects extensionless relative imports.

**The catalog pushes, it does not pull, and never blocks on it** (`pushUnsyncedSessions` in `api/stats.ts`). Its progress bars and "last played" order come from the server's `stats.json`, while a session is written only to the device's log, so a piece just played has to be pushed for its row to update. The listing is fetched at once and the push runs beside it, followed by one more listing only if something was pushed. Waiting for the push first made the catalog slow to open on a phone, since the whole log goes up and the merged log comes back. Whether anything needs pushing is two counters in `sessionStore.ts`: `saveSession` bumps a write version, a successful `syncLocalSessionLog` records the version it started from (so a save during the round trip is not marked as sent), and a device with no recorded sync counts as unsynced. Coming from Home, which syncs on mount, the catalog therefore sends nothing.

### Practice modes (`PracticeMode`, `engine/sections.ts`, `PianoScore.setSectionBounds`)

`PracticeMode` (`types/practice.ts`: `'page' | 'scroll' | 'scrollLoop' | 'suddenDeath'`) is the single piece of state that drives navigation in `Practice.tsx`. One `<select>`, on both desktop and mobile, picks the mode; `handleSelectPracticeMode` is the single place that reacts to a change (`resolvedLayoutMode = practiceMode === 'page' ? 'page' : 'scroll'` derives what's passed to `PianoScore`). "Scroll free" is the whole piece in the scrolling layout, wait-gated; "Page free" is the whole piece paginated and is the one mode with **no wait-gating and no cursor at all** (`isFreePageMode` in `Practice.tsx`), a plain read-along viewer where MIDI input is not tracked, so no wrong-note stats are collected for it and every cursor-position control is hidden. "Free" is unrelated to any auto-follow idea (an earlier branch tried an *ungated* mode where the engine guessed the player's position from a single nearest-pitch match within a small look-ahead window, and it was abandoned after real-hardware testing showed the guess was too unreliable; ambiguity from a repeated pitch within the window made it lose track of the player during ordinary error patterns).

**There used to be two section modes** (`sectionFree`, `sectionTraining`: fixed-size chunks of 8 measures snapped to phrase breaks, advancing on a pass or on a clean pass). They were removed on 2026-11-08 because they went unused in favour of the loop, whose range is chosen rather than computed. Old session records can still carry those values, which is why `Stats.tsx`'s mode labels keep them.

**"Scroll loop" (`scrollLoop`) is the loop mode**: `scroll` plus a range of measures the player picks, cropped to those measures, restarted the instant the last one is cleared, forever, error or not. It exists because working a piece means drilling one hard passage over and over. Its default range is the whole piece, which applies no crop and does not loop, so entering the mode changes nothing until a bound is moved -- at that point it is exactly `scroll`, End screen included.

- **`sectionForMeasureRange`** (`engine/sections.ts`, unit-tested) builds the chosen measures as one `Section`, and `activeBounds` in `Practice.tsx` is the single "what range is practice confined to right now" value that the crop, the end-of-range check and "back to start" all read.
- **Every bound change puts the cursor back on the first measure of the loop**, deliberately. After changing what is being drilled, the start of it is the only position that is never surprising. It goes through the same `goToEventIndex(index, bounds)` as every other range change (uncropped walk, then one crop render), and restarting the loop costs no render at all since its crop is already the one drawn.
- **`A` and `B` set a bound to the measure being played, and can only ever narrow the loop.** That is not an oversight: the score is cropped to the loop, so the cursor can never be outside it. Widening is the job of the bar's handles, the number fields and the one-measure steppers. **The bar always spans the whole piece even while the score is cropped**, which is what makes dragging a handle outward possible at all, and is why it is the mobile answer to widening.
- **A jump to a measure outside the loop is refused with a message** (`jumpToMeasure`), rather than either moving the loop the player just placed or leaving the cursor on measures that are not drawn.
- **The mobile row is deliberately one thin line**: `A`, the bar, `B`, and the range as text. No tick numbers, no number fields, no steppers -- on a landscape phone every pixel of interface is a pixel the score loses, and A/B plus the handles already cover both narrowing and widening. Desktop gets the full control since it has the room.
- The header's existing "back to start" button restarts the loop instead of the piece while this mode is on, so the one control the mode needs constantly costs no new pixels.
- Dragging a handle commits on release, not per pixel, since every commit moves the cursor.

**"Sudden death" (`suddenDeath`)** is `scroll` over the whole piece, except that any wrong note ends the run. **Nothing moves on its own**: practice freezes on the missed event (notes are ignored, the wrong key stays red with no decay, the expected note stays highlighted on the score and the keyboard) and `SuddenDeathCard` shows what was expected and played, the run and the best, with a Retry button (or Enter/Space) that starts the piece over from its first note. An automatic jump back used to happen at once, with a message nobody had time to read, and never left time to see which note should have been played. Any cursor move (retry, back to start, a jump, a mode or hand switch) clears the miss, since `goToEventIndex` does. So only a clean run ever reaches the End screen. Entering the mode restarts the piece, since a run only means something from the first note. A miss on the very first note has nothing to start over from and is a plain error.

**The combo is per attempt, not per session**: `currentEventErredRef` (reset on every advance and every jump) decides whether a completed event extends it, while `eventsWithErrorsRef` (any attempt this session) stays what first-try accuracy counts. With the session-wide set, an event missed once never counted towards the combo again, which broke the combo on every loop restart and would have frozen it after each sudden-death reset.

`PianoScore.setSectionBounds(startMeasure, endMeasure)` crops rendering to that range via `EngravingRules.MinMeasureToDrawIndex`/`MaxMeasureToDrawIndex` (direct fields, not `setOptions({drawFromMeasureNumber, ...})` -- that does its own measure-number-to-index conversion that doesn't necessarily match `ExpectedEvent.measureNumber`'s own sequential scheme, and passing `undefined` to clear a bound is a no-op there, unlike setting the fields directly back to their defaults). Three non-obvious things this depends on, all found by real testing rather than reasoning about the OSMD source:
- **The cursor-position counting walk (`goToEventIndex`) must always run with NO crop active.** OSMD's own tie/rest counting only lines up with `WaitEngine`'s indices on the fully uncropped model (the one `extractExpectedEvents` originally walked) -- walking with any crop active can silently desync the two counts. The desync doesn't always show: a walk that happens to pass through the *active* crop's own drawn range along the way can still land correctly by coincidence (this is why naive "walk before applying the new crop" appeared to fix forward section-to-section jumps in initial testing), but a walk that never touches any drawn measure at all (confirmed reproducing it: jumping *backward* past a non-adjacent section) lands measures away with no highlight at all. The rule still holds, but it no longer costs a render: the walk reads only the source model, and what confines it to a crop is `resetIterator()` deriving `Sheet.SelectionStart/End` from `Min/MaxMeasureToDrawIndex`. So `withUncroppedCursor` (`ScoreParser.ts`) lifts those two rules for the walk alone and puts them (and the selection) back, with nothing rendered. Every range change goes through `PianoScore.goToEventIndex(index, bounds)`: uncropped walk, then the new crop in **one** render, or **none** when `cropRef` says that crop is already drawn (restarting a section or a loop). This replaced "clear bounds (full render of the whole piece) -> walk -> apply the new crop (second render)", which was most of every section change's freeze. `setSectionBounds` skips an unchanged crop the same way, which also removed a whole-piece render from every load (`handleReady` asks for the whole piece right after the first render). `extractExpectedEvents` walks inside `withUncroppedCursor` too, so it is correct under any crop. Verified end to end with fake MIDI against a sequential reference walk: section entry, repeat after an error, advance, backward jumps, go-to-measure inside a section, loop restart, hand switches in every mode.
- **The scroll-mode zoom is computed once from the whole (uncropped) piece and reused as-is for every crop**, not re-fit per crop -- `fitScrollZoom` samples only the currently-rendered content's own measures, so different ranges (denser or sparser) settled on different zoom levels, making the staves visibly change size/position switching between them. Vertical centering has the same issue one level down: CSS `items-center` re-centers per render based on that render's own bounding box, which still varies range to range (ledger-line extremes above/below the staff differ by content) even at a fixed zoom -- so centering is applied manually (`applyStableVerticalOffset`, via the SVG's own `marginTop`) using the whole piece's own natural height as a fixed anchor, not each render's.

- **`osmd.updateGraphic()` re-inits the cursor, which resets its iterator to the start of the drawn range** (OSMD's `Cursor.init` -> `reset` -> `resetIterator`, which also rewrites `Sheet.SelectionStart` to `MinMeasureToDrawIndex`'s measure). Every section change hid this perfectly, because landing on a section's *first* event is exactly where the reset puts the cursor anyway -- so it only surfaced once a jump could target a measure *inside* a section: the `WaitEngine` sat on measure 23 while the OSMD cursor sat back on measure 17, and the next correct note went green and advanced there instead. `setSectionBounds` therefore saves `osmd.cursor.iterator` before `updateGraphic()` and puts it back afterwards (it holds source-model positions, which `updateGraphic()` rebuilds around rather than replacing). Re-walking after the crop is *not* an alternative fix, and the `SelectionStart` rewrite is why: with a crop active, `cursor.reset()` starts at the section rather than at the piece, so `goToEventIndex`'s counting stops lining up with `WaitEngine`'s indices altogether. That is the same mechanism behind the always-walk-uncropped rule above, and it self-heals only because clearing the crop puts `MinMeasureToDrawIndex` (and so `SelectionStart`) back to the first measure.

Un-cropping back to the whole piece (leaving a cropped loop) rebuilds a much larger graphical model than any range-to-range change does, and `cursor.show()` alone doesn't reliably relocate onto it (found leaving the current note's highlight scrolled off-screen) -- always follow with an explicit walk to the same logical index even though it isn't changing (`goToEventIndex(currentIndex, null)` does both). A mode switch that remounts OSMD (to or from page) does neither: `handleReady` starts the new instance over anyway, so cropping or walking the old one first was a full render thrown away.

**Cursor walks never call `cursor.next()`/`cursor.reset()`.** Both end in `Cursor.update()`, which redraws the cursor image from scratch (canvas, gradient, `toDataURL`) on every step, so a whole-piece walk paid that per position: ~150ms per walk on desktop and ~650ms on a throttled phone, nearly all of a hand switch. `resetCursorSilently`/`advanceCursorSilently` move only the iterator, and the walk places the cursor once where it stops (`update()` or `show()`).

### Hand mode (`HandMode`, `ScoreParser.requiredNotesUnderCursor`)

`HandMode` (`types/practice.ts`: `'right' | 'left' | 'both'`) lets the player require only one hand's notes to advance, live, in every `PracticeMode` and for both source kinds -- a `<select>` next to the practice-mode picker on both desktop and mobile, always starting at `'both'`. This is unrelated to `ExerciseSetup`'s pre-generation `TrainingHandMode` (now a type alias of `HandMode`), which decides which staves a generated exercise's MusicXML even contains; this one is a runtime *requirement* filter over whatever staves the loaded score already has.

`ScoreParser.requiredNotesUnderCursor(osmd, handMode)` is the single shared filter -- both `extractExpectedEvents`'s initial walk and `PianoScore`'s live cursor-stepping (`next()`/`goToEventIndex()`/`syncNotes()`) call it, so the rest/tie/hand filtering can never drift between the two the way two separately-maintained copies could (this replaces what used to be a second, duplicated copy of the rest/tie filter living in `PianoScore.tsx`). It filters by staff identity -- a note's `ParentStaff` compared by reference against the target staff object, never by numeric id.

**Which staff belongs to which hand is decided by `selectHandStaff` (exported, generic over the staff type so it is unit-tested without a loaded OSMD -- `ScoreParser.test.ts`), over the playable parts' staves flattened in score order (top part first): top staff = right hand, bottom = left.** It has to cover two layouts that real files actually use, and originally only covered the first:
- one part with `<staves>2</staves>` and `<staff>1|2</staff>` per note -- the ordinary grand staff, and what the generated exercises emit (G clef on staff 1, F clef on staff 2);
- **two single-staff parts**, e.g. `Piano, Right Hand` + `Piano, Left Hand`, with no `<staff>` element anywhere in the file (found in a real downloaded score). Looking for two staves *inside one instrument* found none, and since both part names match the piano pattern, `playableInstrument()` also returns undefined -- so hand mode silently required both hands, forever, with no error anywhere. A part whose name says "left hand" pins itself to the left in case a file lists the hands bottom-first.

Anything other than exactly two playable staves (a single-staff score, an already hand-scoped generated exercise, an organ's three, a four-hands arrangement) has no unambiguous pair of hands, so `'left'`/`'right'` behave like `'both'` rather than guessing and zeroing out every event. `playableInstruments()` (plural, for this) returns the piano-named parts, or *all* parts when no name matches -- unlike `playableInstrument()` (singular, for `NotesUnderCursor` narrowing), several matches is a normal answer, since a score can legitimately split the hands into two piano parts.

The hand switch's fresh `ExpectedEvent[]` must come from a walk of the whole piece even inside a section mode -- the same "always walk with no crop active" rule `setSectionBounds` documents. A walk confined to the drawn section silently truncated the whole piece to that section (event count dropped to the section's own, and the `WaitEngine` ended there). `extractExpectedEvents` now ensures that itself (`withUncroppedCursor`), so the switch no longer clears the crop with a render first.

Filtering happens *within* an event, the same way rests and tie continuations are dropped: a cursor step where only the deselected hand has a new note yields zero required pitches and is skipped entirely, not turned into a zero-note event. This means switching hand mode changes both the total event count and every event's index (a step that was event 12 under `'both'` might not exist at all under `'right'`) -- there is deliberately no attempt to remap the old index onto the new sequence. `Practice.tsx`'s `handleSelectHandMode` instead re-walks the already-loaded OSMD instance (kept in `osmdRef`, no remount/reparse needed since the graphical score itself doesn't change) to get a fresh `ExpectedEvent[]`, builds a fresh `WaitEngine`, and restarts at the top of the loop (in Scroll loop) or event 0 (otherwise) -- the same "reset progress on a big context switch" trade-off already made for a `layoutMode` remount.

One ordering hazard specific to this switch: `PianoScoreHandle.setHandMode()` is a synchronous ref write (mirroring `setZoom`/`setSectionBounds`, not a reactive prop read) because `handleSelectHandMode` calls `goToEventIndex()` in the same synchronous handler, well before React re-renders `PianoScore` with the new `handMode` prop -- reading the prop instead of a ref there would filter that one recoloring pass by the stale hand mode. The prop still exists (read into the same ref on every render) so a later remount (e.g. a `layoutMode` change) initializes with the current hand mode instead of silently reverting to `'both'`.

The deselected hand's staff is left visible on the sheet -- only which notes are *required* changes, not what's rendered (no per-staff equivalent of the whole-instrument `Visible = false` trick used to hide a vocal staff). Confirmed acceptable via real testing rather than adding OSMD staff-hiding, which has no clean built-in support (`Instrument.Visible` is per-instrument, not per-staff).

### Mobile (`hooks/useIsMobile.ts`)

Mobile gets the exact same `PracticeMode` options as desktop, via a compact `<select>` in the one-row header. `defaultPracticeMode` picks `'scroll'` on mobile and `'page'` on desktop, as a starting point the player can freely leave. Deliberately not re-derived on an `isMobile` change mid-session (rotation): reforcing a default there would override the player's choice. Pinch-zoom/pan for "Page free" on mobile (letting a small screen usefully show the whole paginated piece) was scoped out for now -- it's untestable in a non-touch dev environment and the touch-gesture edge cases need real-device validation, same caveat as the abandoned follow-mode idea above.

The codebase should stay one app: use shared pages/components plus responsive classes, and branch with `useIsMobile` only where the mobile landscape layout genuinely differs. The intended use is landscape, phone-in-hand, Simply-Piano-style, so detecting "mobile" via viewport *width* alone (e.g. a `(max-width: 768px)` media query) breaks the moment the phone is rotated sideways -- width and height swap, and a phone's landscape width alone easily exceeds a portrait breakpoint (a large phone can hit ~930px landscape). `useIsMobile` instead checks `Math.min(window.innerWidth, window.innerHeight)` against the breakpoint: the physical screen's *shorter* dimension stays roughly constant across rotation, so it's what actually distinguishes a phone from a tablet/desktop.

Chrome on Android supports Web MIDI (USB-OTG or Bluetooth MIDI keyboard); Safari on iOS does not support Web MIDI at all, full stop.

### Metronome and tempo mode (`engine/metronome.ts`, `hooks/useMetronome.ts`, `components/MetronomeControl.tsx`, `components/AutoScrollControl.tsx`, `engine/TempoEngine.ts`, `engine/playhead.ts`)

Two **separate** header controls over **one shared tempo**: the metronome (the click, `soundOn`) and "Auto-scroll", the tempo mode. The Play preview uses that tempo too (the opening tempo played at it, later changes scaled with it), not the score's marking. They are separate on purpose: auto-scroll is used without the click as often as with it, and hiding it in the metronome's panel read as depending on it. Both panels carry the same `TempoField`, editing the one bpm, so the click turned on mid-run is always on the run's grid. `useMetronome` (in `Practice`) owns the single `Metronome`, its settings (bpm, time signature choice, volume, persisted per device under `metronome`; the on/off states deliberately are not) and the beat listeners; `MetronomeControl` only renders it and keeps the per-beat flash in its own state, so a tick re-renders the button and never `Practice`. The metronome's time signature also sets auto-scroll's beat unit.

**The click** is booked on the `AudioContext` clock by a 25ms interval looking 120ms ahead, never fired from a timer, since this screen's main thread is constantly busy; a freeze longer than the lookahead skips the covered beats and resumes on the grid. The time signature follows the score's opening one by default (`openingMeter`, first measure only) and a click falls on every unit of the bottom number: compound meters (6/8, 9/8, 12/8) click eighths, strong on 1 and lighter on each group of three, so the bpm counts eighths there. `start({ anchorMs, silentFromMs })` puts a downbeat at a `performance.now()` time (mapped through `getOutputTimestamp`, so output latency is included) and can mute from a given time on (or over a window, `setSilentFrom(from, until)`), which is how a count-in is heard with the click off.

**The tempo starts from the score's** when it states one (`openingTempoQuarterBpm`, `ScoreParser.ts`): a `<metronome>` mark converted from its beat unit (dotted quarter = 60 is 90 quarters), else `<sound tempo>` (always quarters), read from the first two measures only, never from a tempo word. OSMD's own fields cannot be read alone: `DefaultStartTempoInBpm` keeps a mark's raw number whatever its unit and stays undefined when the tempo comes from a `<sound>` inside a direction, and a measure read before any tempo is stated carries a 120 default; the function's comment has the rules, checked against the raw XML of the whole local catalog (287 files). `useMetronome` converts it to the counted unit (`scoreTempoInCountedUnit`: eighths in 6/8) and applies `scorePercent` of it (default 100, picked with the 50 to 100% buttons under the tempo in both panels, persisted per device) once per loaded tempo, so a layout remount keeps a tempo set by hand. A score that states none keeps the last tempo used.

**The tempo mode** is a flag beside `PracticeMode`, not a fifth mode, because it is orthogonal to the range (whole piece or loop) and to what a mistake does (sudden death): all three combine. Page free cannot have it (no cursor, no single line). Things worth knowing:
- **Timing comes from the score's positions, never its tempo markings**: `ExpectedEvent.timestampWholeNotes` (source timestamp from the same cursor walk) times `msPerWhole = 60000 / bpm * meter denominator`, from the downbeat of the start event's measure (`measureSpanWholeNotes`). The player sets the speed.
- **`TempoEngine` is pure and judges onsets only**: each pitch of each event is a slot, a key press takes the nearest open slot of that pitch within the good window, and an event settles when every slot is taken (on time within the on-time window, else early/late, judged on the chord's worst note) or as missed once its window closes. **Both windows are a share of the beat** (`tempoWindows`: 36% and 14%, which is 180 and 70ms at 120 bpm, with floors of 100 and 40ms for latency): a fixed 180ms was a sixth of a beat at 50 bpm, far stricter than the music, so slowing down did not make a passage easier to pass. A press matching no slot is a wrong note. Clock: MIDI `timeStamp` and `performance.now()` share one origin, so no conversion is needed on the input side.
- **The run loop is one `requestAnimationFrame` in `Practice`** (`tempoTick`, reached through a ref so it always runs the current render's closure): scroll, count-in, `engine.advance(now)` for misses, cursor, end of range. **The keyboard follows the rhythm**: the cursor (`PianoScore.stepTo`) and the keyboard move to an event only once its window opens (`TempoEngine.dueIndex`), and the keys go dark once it is played or missed until the next one is due (the first note stays lit through the count-in, to place the hands). Showing the next event as soon as the previous one settled lit keys whole beats early. `stepTo` moves without painting what it leaves; `markEvent` paints an event by its result later (a late note settles it after the cursor moved on), holding the mark when the cursor has not reached it yet. The `WaitEngine` is kept on the same index (`jumpToEventIndex`) because the keyboard, the header and the session record all read it.
- **The score is laid out in time while auto-scroll is on, and slides under a fixed line** (Simply Piano): distance on the page is time, at one scale for the whole piece (`engine/timelineLayout.ts`, pure and tested; `components/timelineOsmd.ts` puts it into OSMD). The line (`TimelineLine` in `Practice`) sits at `SCROLL_MODE_LOOKAHEAD_FRACTION`, where `followTime` keeps the current time, so the score moves at one constant speed and a note crosses the line exactly when it is due, count-in included (the first note arrives on the line on the beat). Toggling auto-scroll re-lays the score out behind the busy overlay (`PianoScore.setTimeline`), and a remount re-applies it in `handleReady`; the ordinary layout is untouched otherwise. Checked on seven catalog scores: 0ms between a note's position and its time, no new overlap between notes.
  - **Spacing comes from the ink, not from the engraving**: each onset's drawn notes (their SVG group's box: noteheads, accidentals, dots, flags, grace notes) plus `NOTE_PADDING_PX` must fit before the next onset, and the last one before the barline and whatever opens the next measure. The engraver's own gaps were tried first and are far too generous (whole pieces several screens wide). A whole-measure rest (`isCenterAligned`) is drawn centred, nowhere near its tick, so it takes no room there; missing that made every rest measure as wide as the screen.
  - **One base speed, and only denser measures go faster** (`BASE_SPEED_PERCENTILE`, 0.8: the speed four measures in five fit at). One speed for the whole piece let its densest measure (one run of 32nds) stretch everything else by as much, and ordinary passages were a screen wide. The scroll goes from downbeat to downbeat, so notes are on the line on time everywhere; the speed only changes at the barlines of the faster measures. Measured: 1.2 to 2.8 times the ordinary width, about one measure in five faster, 0ms off.
  - **The timeline has its own zoom** (`TIMELINE_MEASURES_AHEAD`, 2.5 typical measures ahead of the line), never larger than the ordinary scroll zoom and never below `TIMELINE_MIN_ZOOM_RATIO` (0.6) of it. Keeping the ordinary zoom on a wider layout showed barely one measure. Crops reuse it (`scrollZoom`), and the vertical anchor scales with it (`scrollHeight`).
  - **It is applied in OSMD's layout pass, not its drawing**, so slurs, lyrics, dynamics and fingerings, which OSMD places from the notes afterwards, follow the moved notes (a draw-time prototype left them behind). Two prototype patches, inert unless the instance's rules have a layout registered: `calculateXLayout` sets each measure's note area width, `VexFlowMeasure.format` moves each onset's tick context to `downbeatX + time * speed` (the measure's own speed) (grace notes excluded: their tick context is the grace group's own). On the prototypes because OSMD builds a new calculator on every `updateGraphic()`.
  - **OSMD does not give a measure the width it asks for**: the span from one note start to the next grows with it at an undocumented slope (about 1.4 on a single staffline), not quite the same everywhere. `renderTimeline` corrects each measure by the secant method from the last two renders, the natural layout being the first point, until every span is within half a pixel (usually two renders). The natural positions are read once, right after the first whole-piece render at load (`measureNaturalLayout`).
  - **Downbeats are read off the layout, not `calculateXPositionFromTimestamp`** (`timelineDownbeats`), which follows a staff entry's own box (a centred whole rest, a displaced notehead) and was off by up to 60ms where the notes themselves were exact. `playheadX` then interpolates between them.
  - The staffline gets a screen of blank margin on either side, so the first note can come in from the right and the last one go out past the line. Notes are drawn normally (no fading): the due event turns yellow as its window opens, then takes its result's colour.
- **Earlier attempts, for the record**: a band moving over ordinary engraving was either off mid-measure notes (constant speed per measure, up to 400ms at 50 bpm) or sped up and slowed down (note to note); fading notes in over the beat before they are due, with no line, was the next try. Both lost to the layout above.
- **Every cursor move ends a run** (`goToEventIndex` calls `stopTempoRun`), and so does everything behind the busy overlay (`runWhileBusy`): a run is timed from where it started. The loop is the one exception, deliberately: it stops with `keepGrid`, jumps back, and counts the next pass in by one bar starting at the previous one's end time, so the clicks and the score stay on one grid. With the click off, a loop pass is muted only up to its end (`setSilentFrom(from, until)`), so every pass's count-in is heard. Sudden death stops at the first missed or wrong note, with the same card; Retry starts a new run.
- **Notes while idle are ordinary Wait Mode**: only a running (or counting-in) run routes notes to `handleTempoNote`. A key touched during the count-in before the first note's window is ignored.
- Stats: settled events feed the usual counters (combo, errors, missed notes, first-try accuracy over `eventsWithErrorsRef`) plus `TempoStats` (on time / early / late / missed, mean offset), stored on the record as `tempo` and shown on the End screen. A tempo run records no reaction times.

### Busy overlay (`ScoreBusyOverlay.tsx`, `runWhileBusy` in `Practice.tsx`)

Loading a score, a mode or hand switch, a loop range change and "back to start" block the main thread for up to several seconds on a phone (OSMD render, see `bench/`). They now run behind an overlay over the score instead of an unexplained freeze. Three things it depends on:
- **The overlay must be painted before the work starts.** `runWhileBusy` sets the label, then runs the work from a timeout queued inside a `requestAnimationFrame`, i.e. after the next paint. Setting it in the same task as the work would never reach the screen. The handlers are therefore split into `handleX` (guard, pending selection, overlay) and `selectX`/`changeX` (the old synchronous body).
- **Nothing in it runs JavaScript.** The spinner and the delayed fade-in are CSS `transform`/`opacity` animations (`.score-busy-*` in `index.css`), which Chromium drives on the compositor thread while the main thread is blocked. Verified with a CDP screencast: hundreds of distinct frames during one 18s blocked task. The 200ms fade-in delay keeps a fast switch from flashing it.
- **A page <-> scroll switch keeps it up until `handleReady`** (`WAIT_FOR_READY`), since its cost is the PianoScore remount, not the handler. `handleReady` and `handleLoadError` both end it. While busy, a second request is dropped, MIDI notes are ignored, and the header selects show `pendingSelection` so a controlled `<select>` does not snap back for the duration of the freeze.

The automatic loop restart (from the note handler) and `jumpToMeasure` are not wrapped. Because a request arriving while busy is dropped, nothing may commit per keystroke: `LoopRangeBar`'s number fields commit on Enter or blur (typing "12" per keystroke would otherwise stop at 1).

### Navigation jumps ("Back to start", "Go to measure", long press on the staff)

**`jumpToMeasure` (`Practice.tsx`) is the single path for every measure-addressed jump** -- desktop's "Go to measure" box and mobile's long press -- so the two can never disagree. In Scroll loop a target outside the loop is refused with a message (see above); everywhere else the jump never changes the crop.

**Mobile repositions the cursor by pressing and holding on the staff** (`handleScoreTouchStart`, `LONG_PRESS_MS`), since the one-row phone header has no space for a measure input. Deliberately a long press, not a tap: the scroll-mode staff is horizontally draggable and a tap-to-jump would fire on every accidental brush of the screen mid-practice, so any finger movement past `LONG_PRESS_MOVE_TOLERANCE_PX` cancels the pending press. `PianoScore.measureAtClientPoint()` resolves the pixel position via `GraphicalMusicSheet.GetNearestStaffEntry` -- *nearest*, not a strict hit test, so a press in the white space above or below the staves still answers. Two things it has to get right: the origin is the **rendered SVG's own `getBoundingClientRect()`** rather than the container's `offsetLeft/offsetTop` (what OSMD's own demo code uses), because the container's padding, scroll mode's `scrollLeft` and the `marginTop` from `applyStableVerticalOffset` each shift the sheet relative to the container; and the answer is the measure's **sequential index in `Sheet.SourceMeasures` + 1**, not `SourceMeasure.MeasureNumber` (the printed number, which a pickup measure makes differ), matching how every other measure number in the app is counted. Granularity is the measure, not the individual note, since `ExpectedEvent` carries no timestamp to resolve finer -- the jump lands on the first playable event of the pressed measure. The touch handlers live on a wrapper `<div>` in `Practice.tsx` rather than inside `PianoScore`, which stays free of gesture handling; `select-none` plus suppressing the context menu keep Android from opening its text-selection popup on top of the press. The mobile screen renders `sectionMessage` floated over the score (loop restarts, long-press jumps).

`PianoScore.goToEventIndex()` does a full pass resetting every position in the piece to yellow before recoloring the target -- resetting only the pre-jump position would leave positions skipped by the jump stuck in whatever color an earlier attempt left them (this was a real bug). Jumps are an infrequent user action, so the O(n) full-piece pass is an acceptable cost; note-on handling is not.

### Testing without physical MIDI hardware

**By hand, under `npm run dev`**: `o` plays every expected note not already held (a whole chord at once) and `k` plays one note that is not expected, on every screen that listens to MIDI (the practice screen in every mode, and the chord drill's `play` step). One helper (`engine/devNoteKeys.ts`) owns them; each screen only says what it expects right now. In a tempo run that is the `TempoEngine`'s first unsettled event, not the `WaitEngine`'s, which stays on an event after it has been played. They feed the note handler exactly as a MIDI note would, so in a tempo run `o` is judged on when it is pressed. They are ignored while typing in an input or select, and compiled out of the production build (`import.meta.env.DEV`). Chrome's device toolbar gives the mobile layout.

There's no MIDI test harness checked into the repo, but the pattern used during development (not committed) is worth knowing: stub `navigator.requestMIDIAccess` in a Playwright `page.addInitScript` with a fake `MIDIInput` whose `onmidimessage` is exposed on `window`, then dispatch `Uint8Array([0x90, pitch, velocity])` note-on messages through it. This drives the real `useMidi` -> `Practice` -> `WaitEngine` -> `PianoScore` pipeline end-to-end, including reaching the End screen, without a keyboard. When scripting multiple notes of a chord this way, send them back-to-back (or within `chordToleranceMs`), not spaced out with `waitForTimeout` between each, or the tolerance window resets and the chord never completes.

## Changelog

Shipped work and the decisions behind it go in `CHANGELOG.md` (newest first, `## <Title> (YYYY-MM-DD)`).
Do not add per-feature history or "recent completions" to this file: it describes the current state only
(architecture, commands, conventions). Update it only when one of those changes.
