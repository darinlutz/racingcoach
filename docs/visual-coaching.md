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
| AI | `chatModel`, `aiRateLimit`, answer checks | **Not used yet** (Phase 3) |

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

### Steering Comparison template (the only one implemented)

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

## Roadmap (from the spec, not built)

| Phase | Scope | Gate |
|---|---|---|
| 2 | Racing Line, Brake/Throttle, Corner Time-Loss and Trail Braking templates; Lesson Library | Track edges would need a source we don't have; Racing Line stays centerline-relative |
| 3 | AI Visual Lesson Generator: the model fills a `LessonDefinition` from the evidence list, through `chatModel`, `aiRateLimit`, `validateLesson` and the language and track-position checks | New AI feature in AI Model Control and rate limits |
| 4 | Narration via ElevenLabs (server only), cached audio in R2 (private), captions synced to audio | Cost review |
| 5 | Conversational control ("show me that again slower") mapped to player commands only | — |
| 6 | Progress, saved lessons, practice results, Driver Rating difficulty: tables tied to `"Users"` with `ON DELETE CASCADE`, privacy inventory and export | Schema review |
| 7 | Membership levels, 3D view, video export | Pricing review |
