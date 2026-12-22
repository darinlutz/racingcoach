# Visual Coaching & Interactive Lesson Engine

Status: **Phase 1 (proof of concept), Admins only.** First track: Circuit Paul Ricard (Grand Prix, `paulricard gp`), the Lamborghini Temerario GT3 against its VRS expert reference.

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
| Voices | ElevenLabs (`elevenLabs.ts`), Chirp, rate limits | **Not used yet** (Phase 4) |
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
src/app/api/visual-coaching/{recommended,lesson}/route.ts   Admins only, 404 otherwise, no-store
src/app/visual-coaching/page.tsx                            Admins only, 404 otherwise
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
- Reduced motion snaps the zoom. Narration is shown as captions only.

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

## Roadmap (from the spec, not built)

| Phase | Scope | Gate |
|---|---|---|
| 4 | Narration via ElevenLabs (server only), cached audio in R2 (private), captions synced to audio | Cost review |
| 5 | Conversational control ("show me that again slower") mapped to player commands only | — |
| 6 | Progress, saved lessons, practice results, Driver Rating difficulty: tables tied to `"Users"` with `ON DELETE CASCADE`, privacy inventory and export | Schema review |
| 7 | Membership levels, 3D view, video export | Pricing review |
