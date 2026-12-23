# Visual Coaching & Interactive Lesson Engine

Status: **Phases 1-7 built; for Gold members and Admins by default**, set per membership level in Admin > Visual Coaching (`src/lib/visualCoaching/entitlements.ts`; see Membership below). First track: Circuit Paul Ricard (Grand Prix, `paulricard gp`), the Lamborghini Temerario GT3 against its VRS expert reference.

The nav bar's Visual Coaching (`/visual-coaching`) turns a driver's own lap and an expert reference lap into short animated lessons, one per focus area. A lesson is **data**: a lesson definition validated against a fixed schema and action registry, then played by a deterministic engine on one master clock. Neither AI nor a person ever writes code that runs in the player.

## Phase 0: what was already in the repository

| Need | What exists | Used as |
|---|---|---|
| The driver's laps | `"CollectorLaps"` (R2), `listCollectorLaps`/`readCollectorLapCsv` in `collectorLaps.ts`, `LapViewer` rules, retention filter | Read as they are; no new lap path |
| Expert telemetry | Expert Reference Library (`expertReferences/`): VRS laps, Admin-owned, `pickLiveReference` ranks one for car, layout and conditions; `readReferenceFile(..., 'csv')` gives a 60 Hz lap CSV | The reference lap, through the same visibility check |
| Parsing | `lapSamplesFromText` (NaN for missing values, unwrapped LapDistPct) | Both laps |
| Corners | Track Data focus areas (`readTracks`, `findTrackByKey`), track length | Segment boundaries; one lesson per area |
| Measurements | `areaSpan`, `areaStats`, `detectLapEvents` (turn-in, apex), `withoutThrottleBlips` | Reused inside `evidence.ts` so numbers match Lap Compare |
| Conditions | `compareConditions`, `conditionDifferenceFacts`, `conditionsFromRecordedLap` | The lesson header's comparability |
| Driving line maps | Lap Compare's `TrackLineMap`, 3D views | Not reused: the player needs its own clock-driven SVG; geometry conventions kept (north up, meters) |
| Units, languages, themes | `useUnits`, dictionaries in six languages, site color tokens | Everything the player shows |
| Voices | ElevenLabs (`elevenLabs.ts`), Chirp, rate limits | Narration (Phase 4) |
| AI | `chatModel`, `aiRateLimit`, answer checks | The AI Lessons tab (Phase 3) |

Not available, so never drawn or claimed: **track edges and curbs** (Track Data has a centerline outline only; the "Track edges & curbs" layer is shown disabled with the reason), lateral position for laps without Lat/Lon, steering for files without it. VRS laps are resampled to 60 Hz on import, which the lesson header says.

## Phase 1: what was built

```
src/lib/visualCoaching/
  segment.ts       one focus area (plus lead-in/out) of one lap: distance, time, channels, x/y, availability, quality
  align.ts         distance- and time-aligned frames, shared grids, time delta; gear never interpolated
  evidence.ts      measured evidence with stable ids (ev-area-time, ev-peak-steering, ev-reversals, ...)
  lessonSchema.ts  the approved schema: templates, scenes, layouts, channels, markers, actions; validateLesson
  timeline.ts      lessonStateAt(def, ms), chapter navigation, PlaybackClock (play, pause, rate, seek, step, loop)
  pocLesson.ts     the Steering Comparison template: picks the finding by fixed thresholds, builds 7 chapters
  payload.ts       what the browser gets (segments packed, NaN as null)
  lessonSource.ts  server: picks the laps, builds and validates lessons
src/app/api/visual-coaching/{recommended,lesson}/route.ts   Gold members and Admins, 404 otherwise, no-store
src/app/visual-coaching/page.tsx                            Gold members and Admins, 404 otherwise
src/components/visualCoaching/   VisualCoaching (tabs, dashboard, cards), LessonCard, VisualLessonPlayer,
                                 CornerMap, SteeringWheels, TelemetryCharts, playerTypes
```

### Data rules

- **Driver lap**: the Admin's own iRacing laps at the track and car, clean only (no pit road, pit out, off track or incidents), with track positions; the fastest of the latest eight, or one picked by `lap`.
- **Reference**: `pickLiveReference` for the same car and layout, through the reference's visibility check. No reference, no lesson (`noReference`), never a substitute.
- **Segments**: the focus area plus 150 m before and 60 m after, cut from each lap by lap position and measured in meters from the same start line, so both laps share one distance axis. Positions are projected onto one origin, so both lines share one map. A channel below 95 % coverage is unavailable, and the lesson can't use it.
- **Two comparisons, never mixed**: distance-aligned (both cars at the same place) and time-aligned (each car at the same elapsed time). The player labels which one it's in.
- **Evidence**: every number the lesson shows or says has an evidence id and comes from the samples. Wheel direction changes use 3° hysteresis and count only above 5° of lock (`steeringReversals`). The steering rate is a ±2-sample difference.

### Lesson definition and validation

A `LessonDefinition` has chapters (back to back, covering the duration), timed actions from `ACTION_REGISTRY` (animate, hold, layout, visibility, highlight, marker, measurement, annotation, zoom, emphasis), narration segments (not overlapping) and a practice exercise. `validateLesson` refuses:
- unknown templates, scenes, layouts, channels, markers, anchors or actions
- unknown fields
- meters outside the segment
- evidence that wasn't measured
- channels a lap doesn't have
- text with markup, `javascript:` or control characters
- anything over five minutes

A lesson that fails isn't shown. Phase 3's AI generator writes the same definitions through the same validator.

### Steering Comparison template

The finding is chosen by fixed thresholds (`FINDING_THRESHOLDS`): corrections (2 or more extra direction changes), abrupt (25 % and 30°/s faster peak rate), more or less lock (10 % and 5°), or similar.

| # | Chapter | What it shows |
|---|---|---|
| 1 | Overview | Both lines on the map |
| 2 | Approach | Real-time run to the key moment, distance-aligned |
| 3 | Key moment | Frame held, both wheels, the measured numbers |
| 4 | Detail | The steering trace, zoomed, with markers |
| 5 | Replay | Time-aligned at half speed |
| 6 | Result | Area time and speeds, with the caveat that the time difference has more than one cause |
| 7 | Practice | The practice exercise |

Difficulty is fixed at intermediate until Driver Rating feeds it.

### Player

- One `requestAnimationFrame` loop on `PlaybackClock` pushes each frame to the panels, which move SVG through refs. React re-renders only when the chapter, layout, overlays, caption, mode, holding or playing state changes.
- Controls: play/pause, restart, chapters, ±1 frame, 0.25–2×, loop chapter, captions, fullscreen, a seekable timeline, and layer toggles.
- Keys: Space/K, ←/→, [ ], F, C, R and Esc.
- Reduced motion snaps the zoom. Narration was captions only until Phase 4.

### Security and cost

- No AI calls, so no rate limiting and no spend.
- No new tables, cookies or storage, so nothing in the privacy inventory, export or cookie inventory changed.
- The routes read through the existing visibility rules and never return the raw CSVs.
- Lesson text comes from the dictionaries and measured values only.

### Tests

- `npm run test:visual-coaching` (in CI): synthetic laps exercise the engine's arithmetic, including segments, wrap, alignment, evidence, the validator's refusals, the timeline, the clock, packing and dictionary keys.
- `e2e/visual-coaching.spec.ts`: access rules, and the page and player in a real browser, with the lesson routes answered by the engine over synthetic laps.
- Real laps live in R2, so real lessons are checked on the live site.

## Phase 2: what was built

All five templates are implemented (`LESSON_SCHEMA_VERSION` 1.1), and the Lesson Library tab lists every lesson the laps make.

```
src/lib/visualCoaching/
  format.ts               measured values as shown: units, language, brake to 5 %, places in whole m or 5 ft
  lessonWriter.ts         TemplateInput, TemplateModule (assess, build), LessonWriter: the chapters every template shares
  pocLesson.ts            Steering Comparison (on LessonWriter)
  racingLineLesson.ts     Racing Line Comparison
  brakeThrottleLesson.ts  Brake/Throttle Comparison
  trailBrakingLesson.ts   Trail Braking
  timeLossLesson.ts       Corner Time-Loss breakdown
  templates.ts            TEMPLATES in preference order, assessTemplates: the recommended one per corner
```

### Evidence added

- **Pedals** (`pedalEvidence`): Lap Compare's own events (`detectLapEvents` in meters, `eventsIn`):
  - places: brakepoint, brake release, throttle pickup, full throttle (unit `position`, only ever shown against the reference's: "12 m earlier than the reference")
  - values: peak brake, brake at turn-in (unit `pct`)
  - derived: coasting between release and pickup, braking while turning (brake ≥ 5 % and lock ≥ 5°), and the time from peak brake to release
- **Line** (`lineEvidence`): the driver's distance from the reference's line at the reference's turn-in, apex and the end of the area, and where they were furthest apart (unit `offset`, + towards the inside of the corner).
  - The corner's direction comes from the reference's heading change (`cornerDirection`).
  - The offset is the signed distance to the nearest point of the reference's line within ±40 m (`leftOfReference`).
  - No positions, or a corner that doesn't turn (under 0.2 rad), gives no line evidence, so no line lesson.
- **Phases** (`phaseEvidence`): each lap's time through the reference lap's own phases (`cornerPhases`: brakepoint to turn-in, to apex, to full throttle), or the area's thirds when the reference doesn't brake into an apex there.

### How a template is chosen

Each template's `assess` reads the evidence against fixed thresholds and gives a finding and a strength (0–1). `assessTemplates` sorts by strength; ties go to the earlier template in `TEMPLATES` (brake/throttle, steering, trail braking, racing line, time loss). Recommended Lessons shows the strongest per corner; the Library shows every one that validates, the recommended one badged. A lesson that fails `validateLesson` is logged and left out.

| Template | Findings | Thresholds (minimum, strong) |
|---|---|---|
| Steering | corrections, abrupt, more/less lock, similar | as Phase 1 |
| Brake/Throttle | brakeEarly/Late, brakeHarder/Softer, throttleLate/Early, coasting, similar | brakepoint 5/20 m, peak brake 10/30 %, pickup 10/30 m, coasting 10/30 m |
| Trail Braking | noTrail, releasedEarly, heldLong, abruptRelease, similar | brake at turn-in 10/30 %; noTrail when the driver brakes while turning under 5 m and the reference 15 m or more (strong at 40); abrupt when the release takes under 70 % of the reference's and 0.25/0.6 s less |
| Racing Line | inside, outside, similar | 1.5/5 m at the key point (the largest of turn-in, apex and exit) |
| Time Loss | the phase losing most, or gain | strength 0.3 when 0.05 s or more slower, else 0.1: the fallback |

### What the lessons don't claim

- **Track edges**: not recorded, so the line is only ever compared with the reference's line, never with the track. Differences under 1.5 m aren't counted, as two recordings can differ by that much; the lesson says so.
- **Reference pedals**: VRS's Brake, Throttle and Gear are observed, not yet verified (`channels.ts`), so the brake/throttle and trail braking lessons say so in their result.
- **No cause**: time-loss lessons say where the time went, not why.

### Player additions

- Each lesson names its charts (`charts`, 1–4 of steering, speed, brake, throttle, time delta, line offset). A chart a lap can't draw is refused by the validator.
- Brake and throttle bars under each wheel, behind the Pedals switch.
- Places and lines are shown only against the reference's.

### Tests

- `npm run test:visual-coaching`: each template builds a valid, deterministic lesson for every finding in all six languages, and the recommended template is the strongest finding.
- `e2e/visual-coaching.spec.ts`: Library filters, the Recommended badge, and a brake/throttle lesson in the player.

## Phase 3: what was built

The AI Lessons tab (shown while Enable AI Features is on): the driver picks a corner and a lesson type, or lets the AI choose, and the Visual Lesson Generator writes a lesson in the background. The lesson is saved and listed with its status, and the driver can play it or delete it.

### What the AI may and may not do

- **It chooses, it doesn't build.** The server runs the Phase 2 templates on the corner (`cornerCandidates` in `lessonSource.ts`) and gives the AI only the candidates that validate: each one's finding, strength, evidence and chapters. The AI picks one and writes words into fixed slots: title, why this lesson (the rationale), up to 3 captions per chapter, up to 3 annotations on the map or wheels, a practice exercise, difficulty and priority (`generatorRules.ts`, `applyGenerated`). It never writes actions, scenes, times, markers or channels.
- **No numbers.** AI text may hold no digit except those in the track, car and focus area names, such as "T1-2" or "GT3" (`allowedNumbers`, `unsupportedNumbers`). Differences are described in words, such as "brakes earlier than the reference lap". Every measured number stays the template's own, from the evidence.
- **Measured chapters are locked.** A chapter whose template captions state a measurement, such as the result chapter's time difference, keeps its template wording (`lockedChapters`). The AI is told those chapters are kept as written. This was added after a live German run wrote "0,28 s weniger" (0.28 s less) for a driver who was slower.
- **Checked, then one rewrite.** The answer is checked for unknown templates or chapters, locked chapters, numbers, anchors, evidence ids, lengths and enums (`answerProblems`), and for track positions and English words in other languages (`answerFeedback`). The model gets one rewrite with what was wrong. Anything still wrong falls back to the template's wording and is recorded in `dropped`. The result goes through `validateLesson` like every lesson, and fails rather than showing anything invalid.
- **Untrusted until validated.** The answer is zod-parsed data, never code. The prompt says not to name the reference driver, claim what the data doesn't show, or give setup advice.

### Generation and storage

- `POST /api/visual-coaching/generate` `{ track, car, area, template | null }` (Admins only like the page, 404 otherwise; 403 `aiOff` while Enable AI Features is off). The same lap, reference, area, template, language, units and evidence fingerprint reuse a ready lesson (200 `reused`). One still being written answers 409. Otherwise `aiRateLimit(..., 'visualLessonGenerator')` (weight 2) runs, a `queued` row is inserted, and the answer is 202. Generation runs after the response (`runGeneration` in `generatedLessons.ts`, inside `limit.track`). An AI failure is refunded.
- `racingcoach."VisualLessons"` (`visualLessonSchema.ts`, created by `ensureUserSchema`): the user (cascade), the driver's lap (cascade), the reference id, corner, templates, language, units, status (`queued`, `generating`, `ready`, `failed`), error (`interrupted`, `invalid`, `aiFailed`, `notAvailable`), evidence fingerprint, definition, rationale, dropped, model, rewrites and timings. `expires_at` is copied from the lap, so a lesson goes with its lap's retention. A pending row older than 5 minutes counts as `interrupted`, for example after a restart.
- `GET /api/visual-coaching/generated?track=&car=` lists the user's lessons (expired rows are deleted first). `GET /api/visual-coaching/generated/[id]` rebuilds the payload from the lap and reference again. It answers 409 `stale` when the evidence has changed since the lesson was written, and validates the stored definition again. `DELETE` removes it.
- AI Model Control: feature `visualLessonGenerator` (default gpt-6-luna), with output and timeout caps in `aiCallLimits.ts`.
- Privacy: in the `debriefs` category of the inventory, the export (`coaching/visual_lessons.json`) and erasure.

### Player additions

A generated lesson shows an AI badge and its "why this lesson" under the header (`data-testid="generated-lesson"`).

### Tests

- `npm run test:visual-coaching`: the generator's rules: a good answer is applied, numbers and locked chapters are refused, invalid anchors and evidence ids are dropped, and anything left falls back to the template.
- `e2e/visual-coaching.spec.ts`: the routes' guards against the database, and the tab's generate, wait, play flow with the generator's answers stubbed.

## Phase 4: what was built

Lessons are narrated in the driver's own coach voice, the one voice of the RacingCoach Coach and Race Engineer (the In-Car AI Coach's, with its pronunciations), in the lesson's language. There's no separate narrator. Captions follow the audio word by word, and audio and animation share the lesson's one master clock.

### How a lesson is narrated

- **The page names the lesson; it never sends the text.** `POST /api/visual-coaching/narration` `{ source }` takes a lesson's identity, which every payload now carries as `source`: `{ kind: 'template', trackKey, car, areaIndex, lapId, template }` or `{ kind: 'generated', id }`. The server builds that lesson again (`buildLesson` or `generatedLessonPayload`), refuses it unless it validates and is for the same lap, and speaks only its own narration segments. The route is for Admins only, like the page, and answers 404 to anyone else.
- **One clip per narration segment** (`narrationStore.ts`). The written caption becomes the spoken text with `withPronunciations`, then `spokenText` in `coachVoice.ts` (turn names, time gaps and units written out). With the ElevenLabs RaceCoach voice (Gold members and Admins), `elevenLabsSpeechWithTimestamps` calls `/with-timestamps`, and its character alignment gives each word's time (`measured`). Chirp and the OpenAI fallback give no alignment, so word times are spread over the clip by word length (`estimated`), and the player says so.
- **Real durations, never estimates.** Each clip's length is measured from its MP3 frames (`mp3DurationMs` in `narration.ts`: MPEG-1/2/2.5 layer III, ID3 and LAME Info frames skipped). A clip that can't be measured isn't used, and that segment plays as captions only. Checked against real audio: an ElevenLabs clip measured 5,616 ms (its last word ends at 5,573 ms), and Chirp's 32 kbps MP3 measured 6,048 ms.
- **Retiming** (`retimeLesson`). Where a clip is longer than its segment's window, time is added right after the window, plus 300 ms of quiet (`NARRATION_GAP_MS`). Everything later moves on by that amount. Whatever was showing at that instant stays for the added time, and an animation ending there keeps its real pace, so the cars hold rather than slow down. Each segment then ends exactly when its audio does. The retimed lesson goes through `validateLesson` again. If it fails (for example, it would run past 5 minutes), the lesson plays as built, without narration.
- **Cache.** A clip's identity is a SHA-256 of the spoken text, provider, voice, model, language, accent and `NARRATION_VERSION`. It is made once per lap and reused for as long as that lap is kept, so playing a lesson again costs nothing.

### Storage and privacy

- `racingcoach."VisualLessonNarration"` (`visualLessonSchema.ts`, created by `ensureUserSchema`) stores, for each clip:
  - the user (cascade) and the lap (cascade, so a clip expires with its lap)
  - the content hash, the narration and spoken text, the provider, voice id, model and language
  - where the audio is, its bytes and its measured duration
  - the word timings and their alignment kind
  - the characters sent to the provider (ElevenLabs bills by character) and the generation time
- **Where the audio is kept.** It goes in the private telemetry bucket when that's configured (`visual-coaching/narration/u{user}/{hash}.mp3`, a `pending` cleanup entry first, like the other objects there), else in the row.
- **Deletion.** A deleted row's object is queued in `"TelemetryObjectCleanup"` by the `visual_lesson_narration_object_deleted` trigger, so Delete Account, erasure and lap retention need no code of their own. The cleanup worker keeps an object while any row still references its key (`isNarrationObjectKey` in `telemetryCleanup.ts`). Reconciliation lists only `telemetry/`, so it never touches these objects.
- **Serving the audio.** `GET /api/visual-coaching/narration/audio/[id]` streams the MP3 only to its owner, and only while the lap it narrates is kept (owner and `expires_at` checked in SQL). No storage URL or key ever reaches a browser, and the ElevenLabs key stays on the server.
- **Privacy data.** Narration is in the `debriefs` category of the inventory, the export (`coaching/visual_lesson_narration.json`: text and timing) and erasure.

### Cost

- Rate limited as `visualLessonNarration` (weight 1), one unit per clip to make, against the level's limit. A clip already made costs nothing. The call is refunded when no clip could be made. `assertMeteredServicesOn` (the emergency stop) applies to every provider call.
- A typical lesson has 6-10 segments of 60-200 characters, so about 1,000-1,500 characters per lesson the first time, per lap, voice and language. Each row's `characters` records exactly what was sent, and `elevenLabsCharacters()` counts it too.
- **Gate:** the roadmap's cost review comes before this is offered beyond Admins.

### Player

`NarrationSync` (`narrationSync.ts`) keeps one `<audio>` element on the master clock. Every frame it plays the clip due at the clock's time, from the clock's offset into it and at the clock's rate, and is silent otherwise.

- **Sync.** Pausing, seeking, restarting, stepping, looping a chapter and speed changes carry the audio with them. Drift past 150 ms is corrected, and clips never overlap, so there's never more than one voice.
- **When the narration arrives.** The page asks for it when the player opens; a spinner shows meanwhile. When it arrives the retimed lesson replaces the one built, carrying on from the start of the same chapter.
- **Narration switch.** The speaker button, or **N**, turns narration on and off. With it off, captions carry on and the clock is unchanged.
- **Autoplay.** Sound starts from inside the Play click. When the browser still refuses (`NotAllowedError`), a "Turn sound on" button appears.
- **Missing or failed audio.** A clip that fails to play is left silent, never requested again each frame. A lesson whose narration can't be made plays with captions only, and the player says so.
- **Captions** light up word by word as the voice says them, mapping the spoken words onto the written ones.
- **No talking over the radio.** The narration plays at the `coaching` level of `audioComms`, so it's silenced under the Race Engineer.

### Tests

- `npm run test:visual-coaching`:
  - MP3 frame measurement: padding, Info frames, ID3 and junk refused
  - retiming: each segment lasts exactly its audio, no overlap, still valid, animations keep their pace, short clips change nothing
  - words and caption mapping, and `narrationAt`
  - `NarrationSync` with a stand-in element: play, pause, seek, rate, restart, the end of a clip, narration off, autoplay refusal and unblock, a broken clip not fetched again
  - source guards: no text from the request, audio owner checks, no provider key in browser code
- `e2e/visual-coaching.spec.ts`:
  - a narrated lesson in Chromium with a real (silent) MP3: the voice plays from the clock's place, pauses with it, follows the speed and turns off
  - captions only when narration fails
  - the real route refusing text and unknown lessons
- Checked by hand against the e2e database: clips stored in a bucket (an in-memory one) and in Postgres, reused on the second request, refused to another user, and deleted with their lap, with the objects queued for cleanup.

## Phase 5: what was built

The Coach on the Visual Coaching page: the driver types or holds to talk ("show me that again slower", "only the expert", "why is that faster?"), or asks over Live Radio, and the same Coach answers and drives the player. The AI never writes code or actions: it picks commands from a fixed list, and the page runs them through the player's existing controls.

### Commands

- **A fixed list** (`commands.ts`, pure): play, pause, restart, replayChapter, seekChapter, setSpeed (one of `PLAYBACK_RATES`), loopChapter, showOnly (driver, reference, both), setLayer, zoomCorner, emphasizeChannel, captions, narration, closeLesson, openLesson, generateLesson and showLibrary. `parseCommand` rebuilds each command field by field, so nothing else gets through.
- **Checked against what's open** (`validateCommands`): a chapter, chart or layer must be the open lesson's; a lesson to open must be one the server offered; a corner must be a Track Data focus area. At most 4 commands, no duplicates, and `generateLesson` only while Enable AI Features is on. Each refusal has a reason (unknown, invalid, noLesson, notOffered, driving, aiOff, tooMany, duplicate).
- **Not while driving.** While the driver is on track or on pit road (`readEngineerSnapshot`), anything that would start the lesson moving (play, restart, replayChapter, openLesson, generateLesson) is refused, and the Coach says it'll be ready when they're back in the garage.
- **Quick requests cost nothing.** A message that is only a playback request ("pause", "slower", "next chapter", "only me"), in any of the six languages, is matched by `quickCommands` and runs at once, with a fixed reply from the dictionaries and no AI call.

### Answers

- **The page names the lesson, never its text.** `POST /api/visual-coaching/coach` takes `{ message (≤300 characters), via, speak, track, car, lesson: { source, narrated, ms, rate, playing } }`. The server rebuilds the lesson from its source (`lessonFromSource` in `src/app/api/visual-coaching/source.ts`, shared with the narration route), retimed to its narration when narrated, so the Coach sees exactly the frame on screen.
- **Facts** (`coachRules.ts`, pure): the track and car, whether the driver is driving, the corners, the lessons offered (recommended and saved AI lessons), the open lesson's chapters and charts, what's on screen at that instant (`frameFacts`: chapter, caption, measurements, markers, highlights, zoom, emphasis), its evidence, practice exercise and speeds.
- **Checked** (`coach.ts`, AI feature `visualCoachingCoach`, default gpt-6-luna, weight 1, 2 units when spoken): the reply may state only the facts' numbers (`allowedNumbers`), never a place on the track, no markup or code, at most 400 characters, in the driver's language. One rewrite, then a fixed reply. Only commands that pass `validateCommands` reach the page.
- **Spoken** in the driver's coach voice (`synthesizeSpeech`, MP3) when asked from the page. `POST /api/visual-coaching/coach/voice` turns the Hold to Talk recording (WAV, `transcribeRadio`) into text. Both routes are for Admins only, like the page, and answer 404 to anyone else.

### Interruptions

- A question (anything that isn't a quick request) pauses the lesson and its narration first. The Coach's reply plays alone, then its commands run. The lesson carries on only when the commands say so (`afterAnswer`: play, restart or a replay; or only a change of view while it was playing). Otherwise it stays paused, with a note, until the driver presses Play. Never two voices at once.
- While Live Radio is connected the narration is silent and the captions carry on, as the Race Engineer speaks there.

### Live Radio

- The Live Radio agent gets a client tool, `control_visual_coaching` (`{ request }`, at most 300 characters), offered only to Admins and only once the agent has it (`npm run live-radio:agent -- --apply`, with the owner's approval).
- The radio and the Visual Coaching page are separate tabs, so they talk over a BroadcastChannel (`radioBridge.ts`): the radio announces itself while connected, the page answers the tool's request with the same `ask` the page uses (not spoken there, as the agent says the reply), and the tool says when no Visual Coaching page is open.

### Tests

- `npm run test:visual-coaching`: commands and their checks, the driving gate, quick requests in six languages, `afterAnswer`, the Coach's facts and reply checks, the radio bridge round trip, and route source guards.
- `e2e/visual-coaching.spec.ts`: the Coach slowing the lesson, showing only the expert, moving to a chapter and emphasizing a chart; a question pausing a playing lesson until Play; the Coach opening a named lesson playing and filtering the Lesson Library; the real routes' checks.

## Phase 6: what was built

My Progress and Saved Lessons, practice exercises measured against a baseline, and Driver Rating choosing how lessons are pitched. The routes follow the page's access (Gold members and Admins, 404 otherwise). There are no new AI calls, and nothing in Visual Coaching ever writes Driver Rating.

### Schema (for review)

Phase 6 adds two tables. Both are additive, live in `src/lib/visualLessonSchema.ts` and are created by `ensureUserSchema`.

| Table | Holds | Tied to | Retention |
|---|---|---|---|
| `"VisualLessonProgress"` | One row per driver and lesson (`lesson_key`): the lesson's `source` (how the server rebuilds it), title, corner, kind and difficulty, last position, completion (only ever goes up), views and the bookmark | `user_id` cascades with the account; `generated_lesson_id` cascades with an AI lesson | Rows neither saved nor played for 365 days are deleted by the hourly privacy sweep (`purgeVisualCoachingProgress`). Bookmarks stay until the driver removes them |
| `"VisualCoachingPractice"` | One practice exercise: the measured value it follows (`metric`, `evidence_id`, `unit`, `goal`, always against `reference_id`), the plan, the baseline (each lap's id, time, value, conditions and setup match, no samples), the latest evaluation, the Driver Rating when it started, and its status (`active`, `achieved`, `stopped`). A partial unique index allows one active practice per lesson | `user_id` cascades with the account | `expires_at`, a year after the last evaluation; reads filter it and the sweep deletes it |

- **Lesson identity:** a corner's lesson of one kind for one car, `t:<track>|<car>|<corner>|<template>`. It isn't tied to a lap, because each opening rebuilds the lesson from the driver's fastest lap. An AI lesson's key is `g:<id>`.
- **Privacy:** both tables are in the `debriefs` category of the inventory, the export (`coaching/visual_lesson_progress.json`, `coaching/visual_coaching_practice.json`) and the erasure statements.
- **Not added:** the spec's `VisualLessonTemplates` and `VisualLessonGenerationJobs`.
  - Templates are code with fixed thresholds, and lessons are data checked by `validateLesson`. Storing templates in a table would let a row change what a lesson may contain.
  - Generation status is already `"VisualLessons".status`.
- **No raw telemetry in Postgres:** a practice stores only one value per lap. Each re-measure reads the laps through `collectorLaps.ts`, with its retention and visibility checks.

### Teaching level from Driver Rating

- **Level bands:** `levelFor` maps the driver's displayed Driver Rating to one of the five levels (`DEFAULT_LEVEL_BANDS`: 1.0, 3.0, 5.0, 7.0, 8.5).
  - Admins change the bands in My Progress' Teaching levels panel (`PUT /api/visual-coaching/levels`, `"SiteSettings"` key `visual_coaching_levels`).
  - A driver without a rating, or with Driver Rating off for them, has no level, and nothing is assumed.
- **Lesson difficulty:** each lesson's difficulty is its technique's place in the spec's progression (`lessonLevel`). Brake-to-throttle, racing line and steering are Developing; trail braking is Intermediate; corner time-loss is Advanced. Steering corrections and coasting are Foundation.
- **What the level changes:**
  - Cards show "Your level" or "Next step".
  - The next lesson is ordered by fit.
  - The practice plan follows the level: more laps and a bigger share of the gap at higher levels (`PRACTICE_PLANS`).
  - The AI lesson writer is told how to pitch its words (`LEVEL_GUIDANCE`) and never to mention the level.
- **What it never changes:** whether a lesson is offered. No lesson is hidden by level.

### Practice

1. **Start practice** (`POST /api/visual-coaching/practice`, `{ source }`) rebuilds the lesson.
2. The value to follow is the lesson's own `practiceExercise.successMetric`. Of the evidence items with that metric, it takes the one furthest from the reference (for phase time, the phase losing most).
3. The baseline is that value measured on the driver's last 5 clean laps of the car with track positions before now (`measurePracticeLaps`), each measured exactly as a lesson measures it and against the same reference.
4. My Progress measures the laps since the practice started (`evaluateActivePractice`, at most once a minute per practice).
5. `evaluatePractice` compares the medians of the gap to the reference:
   - One lap is never enough: the plan's lap count must be reached.
   - A change counts only past the unit's floor and half the laps' spread.
   - The verdict is collecting, no change, improving, target reached or further away.
   - Confidence drops for few baseline laps, inconsistent laps, different conditions (`compareConditions` against the newest baseline lap) or a different setup.
   - The practice is marked achieved only at medium or high confidence.
6. The card shows:
   - before and now, with lap counts and date ranges
   - the share of the gap closed and the confidence, with its caveats
   - the Driver Rating when the practice started
   - a note that a change after a lesson isn't proof the lesson caused it

### Next lesson and the dashboard

- **Next lesson** (`nextLesson`):
  - While a practice isn't achieved, it stays the focus.
  - Once one is achieved, the next lesson is a harder one at the same corner, else another corner.
  - Otherwise it's the driver's level first, completed lessons last, then the biggest time loss.
- **My Dashboard:** Gold members and Admins get a Visual Coaching card beside Driver Rating (`VisualCoachingDashboardCard`) with:
  - the current practice
  - the latest measured improvement
  - Continue Lesson (`/visual-coaching?tab=progress`) and View All Lessons
  - The card reads stored rows only, never a lap file.

### Playback and bookmarks

- **Progress:** opening a lesson posts `open`, which rebuilds the lesson before anything is recorded. While it plays, its position is posted every 5 s, and again on close (`POST /api/visual-coaching/progress`). Played past 90% counts as complete.
- **Bookmarks:** Save is on lesson cards and in the lesson's action bar (`POST /api/visual-coaching/saved`). Removing one is by key (`DELETE ?key=`), so it works after the laps are gone.
- **Reopening:** Saved Lessons and My Progress open a corner's lesson rebuilt from the driver's current laps.

### Not yet

- Incident frequency isn't part of a practice's result. Only clean laps are measured, and the share of clean laps isn't shown.
- Lesson duration and the number of chapters don't change with the level. The template lessons are the same for everyone, and only the AI lessons' wording changes.
- There's no Explain This Visually in Lap Compare, no lessons on the Track pages, and no Session Debrief link yet.

### Tests

- `scripts/visual-coaching-progress.test.mjs` covers:
  - keys, bands and levels
  - practice judgement on medians, noise and caveats
  - the next lesson and formatting
  - the generator's level guidance
  - that nothing writes Driver Rating
  - the route guards
  - the tables' cascades and privacy coverage
- `scripts/visual-coaching-db.test.mjs`, with `VISUAL_COACHING_TEST_DATABASE_URL`, runs the store against Postgres: progress, bookmarks, practice uniqueness and ownership, the dashboard summary, retention, account deletion and the level bands.
- `e2e/visual-coaching.spec.ts` checks the My Progress and Saved Lessons tabs.

## Phase 7: what was built

Production hardening: entitlements per level, cost controls, an admin area, keyboard control of the player, and tests.

### Entitlements (`entitlementRules.ts` pure, `entitlements.ts` server)

- Saved as JSON in `"SiteSettings"` key `visual_coaching`, cached 30 s on `globalThis` (Next.js gives pages and route handlers separate copies of a module, and an Admin's save must reach both at once). A bad or missing field falls back to its default (`parseVisualCoachingSettings`); a read failure uses the defaults.
- Per level (Bronze, Silver, Gold): Access, AI Lessons with a monthly count, Narration with a monthly clip count, the Coach, and how many lessons may be saved. Empty means unlimited. Without Access, nothing else applies.
- Defaults (`DEFAULT_SETTINGS`): Bronze and Silver nothing; Gold everything, 60 AI lessons and 1,500 narration clips a month, 500 saved lessons. This is what Phase 6 gave Gold, with limits added. Admins always get everything, unlimited (`ADMIN_ENTITLEMENT`).
- Templates: each of the five can be turned off for everyone (`enabledTemplates`); an off template is left out of recommendations, the library and the AI Lessons' choices (`lessonSource.ts`). At least one must stay on.
- Months are calendar months in UTC (`monthWindow`). Usage is counted from the rows Visual Coaching already keeps (`readMonthUsage`): AI lessons that didn't fail, narration clips made and their characters, and the AI cost of `visualLessonGenerator` and `visualCoachingCoach` from `"AiUsage"` at `AI_MODEL_PRICES`. No new table.

### Cost controls

- Site-wide caps, all optional: AI lessons a month, narration characters a month, and an AI cost limit in USD a month (narration is added at the price per 1,000 characters when one is set).
- `refusalFor` checks in order: not included (403), the member's monthly limit, the site's cap, the cost limit (429, each with its own message in the six languages, `limits` in the dictionaries). Admins are refused only for a feature that is off. When usage can't be read, members are refused (`siteLimit`) rather than let through uncounted.
- Checked before any AI or speech call: `generate` (before `aiRateLimit`), `narration` (only when clips are missing), `coach` and `coach/voice` (before transcription). Saving a lesson past the saved limit answers 409 `savedLimit`, unless it's already saved.
- These are on top of the site's own rate limits, the emergency stop and the spend monitor, which are unchanged.

### Admin > Visual Coaching (`/admin/visual-coaching`, Admins only, 404 otherwise)

- `VisualCoachingAdmin.tsx`, `adminReport.ts`, `GET`/`PUT /api/admin/visual-coaching`, `GET /api/admin/visual-coaching/lessons` (`?failed=1`) and `/lessons/[id]`. Linked from the Admin page's Visual Coaching section.
- **Overview:** this month's AI lessons (ready, failed, generation time, drivers), lessons opened and completed by template, narration clips, characters and providers, stored narration, practices started, achieved, stopped and active, and the AI cost against the limit.
- **Entitlements:** each level's settings, the site caps and prices; Save checks them (`settingsProblems`, 400 with the problems), Restore defaults.
- **Templates:** a switch per template.
- **Lesson Inspector:** recent AI lessons, failed ones first on request, each with its definition, validation result and narration timing. It shows the account number, never a name or email, and only unexpired lessons.

### Player keyboard (`playerKeys.ts`)

Space or K plays and pauses, Home restarts, J and L go to the previous and next chapter, the left and right arrows step. Ignored while typing in a field or with a modifier key; the buttons carry `aria-keyshortcuts`.

### Not yet

- The spec's Configuration tab's model choice stays in AI Model Control, where it already is.
- No testing sandbox, no editing of the templates' thresholds or descriptions, and no setting for how many lessons generate at once.

### Tests

- `scripts/visual-coaching-entitlements.test.mjs`: the rules (defaults, parsing, refusal order, Admins, months, costs), the player keys, and source guards (every route checks before its AI call; the admin routes are Admins only).
- `scripts/visual-coaching-db.test.mjs`: settings saved and read, monthly usage, refusals, the overview and the inspector against Postgres.
- `e2e/visual-coaching.spec.ts`: the admin area is Admins only, and turning Silver on lets a Silver member in.

## Membership

Visual Coaching is for **Gold members and Admins** by default (the owner's decision of 2026-12-22). Since Phase 7 what each level gets is a setting, not code: Admin > Visual Coaching > Entitlements (see Phase 7). `canUseVisualCoachingNow(user)` and `visualCoachingEntitlement(user)` in `src/lib/visualCoaching/entitlements.ts` decide it. The page, every `/api/visual-coaching/*` route (through `visualCoachingViewer` in `guard.ts`), the nav link, the My Dashboard card and Live Radio's `control_visual_coaching` tool all use them. A level without access gets 404, as before. No price changed.

- **Expert references:** a member never reaches the Expert Reference Library.
  - Their lessons compare only with references an Admin published (Make Public) with redistribution authorized. This is `PUBLIC_LAP`, the same rule Expert Laps' Set Target uses.
  - The references are read through `listCoachingReferences`, `getCoachingReference` and `readCoachingReferenceCsv` in `src/lib/expertReferences/store.ts`.
  - An Admin still sees exactly what the Library shows them, so their lessons are unchanged.
  - The Race Engineer, the In-Car AI Coach's references and the Live target still use the Library's own readers, which stay Admins only.
  - With no published reference of the car and layout, a member's lesson says none is available (`noReference`).
- **Only for Admins:** the teaching levels' editor (`PUT /api/visual-coaching/levels` answers anyone else 403, and the panel is hidden), the Admin preview badge and Admin > Visual Coaching.
- **AI and speech:** the AI Lessons, the narration and the Coach count against the member's own AI limits, as before (`aiRateLimit`), and also against Visual Coaching's own monthly limits (Phase 7).

## Roadmap (from the spec, not built)

| Phase | Scope | Gate |
|---|---|---|
| 8 | 3D lessons, video export | Licensing of exported telemetry and references |
