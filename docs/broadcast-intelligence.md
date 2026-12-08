# Motorsport Broadcast Intelligence Engine

The layer that makes the Race Announcers (the Lead and Color broadcasters of the Live Racing page and TV Broadcast
Mode) sound like a professional broadcast team: a vocabulary library retrieved by context, race intelligence over
time, storylines with a lifecycle, shared race memory, anti-repetition with one regeneration, 1-10 intensity,
distinct personalities, structured output, and an Admin section with a live monitor and a testing lab.

It is **off by default** behind a feature flag (Admin > Broadcast Intelligence > Overview: Off, Admins only,
Everyone). Off, the Race Broadcast is exactly as before: same Director, same prompt, same queue.

## 1. What already existed (inspected before building)

| Piece | Where | Kept as is |
| --- | --- | --- |
| Lead and Color announcers, the RaceAnnouncer agent and prompt | `src/lib/raceAnnouncer.ts` | Yes; its prompt is the base of the engine's |
| The Commentary Director (priority P0-P4, intensity 1-5, formats, AI budget, coverage) | `src/lib/broadcastDirector.ts` | Yes; gained optional per-event priority/expiry overrides |
| The field-wide tracker: passes, battles, pit stops, field incidents, storylines, per-car stats | `src/lib/broadcastTracker.ts` | Yes; the engine reads it |
| Fixed wordings for routine moments, phrase memory | `src/lib/broadcastPhrases.ts` | Yes |
| The factual line check (names, numbers, track positions, instruction echoes, English) | `src/lib/broadcastValidation.ts`, `validateLines` in `raceAnnouncer.ts` | Yes; shared by both engines |
| One shared broadcast per race (Channel), viewers, voices | `src/lib/announcerCommentary.ts` | Yes; a Channel now carries the engine's state when on |
| ElevenLabs/Chirp/OpenAI speech with 1-5 intensity delivery | `src/lib/coachVoice.ts`, `src/lib/elevenLabs.ts` | Yes; the engine maps 1-10 to 1-5 |
| The audio queue (priority, expiry, replaceQueued, no overlap) | `src/lib/tvAudio.ts` | Yes; gained `pauseAfterMs` |
| Local/cloud LLM routing and fallback, rate limits, AiUsage tokens | `chatModel` in `src/lib/aiModels.ts`, `src/lib/rateLimits.ts` | Yes; every engine call goes through them |
| Languages (en, pt-BR, es with Latin American/Spain accent, de, fr, it) | `src/lib/i18n/` | Yes |
| Broadcast metrics | `src/lib/broadcastMetrics.ts` | Yes; the engine adds its own (`monitor.ts`) |

No Redis exists; the Race Broadcast already keeps per-race state in server memory (one instance on Render). The engine
does the same, beside the Channel.

## 2. Telemetry limitations (what the broadcast can and cannot know)

`src/lib/broadcastIntel/capabilities.ts` is the capability matrix; retrieval and the prompt both use it.

- **iRacing**: every car's position, class position, laps, lap times, pit road and off-track (CarIdx telemetry);
  gaps are worked out from lap position and lap time. A gap of a tenth or less is reported as "within about a car
  length" (calculated) — the only basis for side-by-side language. Incidents of other cars are inferred from speed or
  surface, never confirmed contact.
- **ACC**: the driver alone — no battles, passes, gaps or field incidents.
- **Assetto Corsa**: no live broadcast.
- **Never available today**: contact between cars, other cars' damage, tire wear or temperatures, fuel, sector times
  or speed traps, any car's pedal or steering inputs, championship standings. Vocabulary needing them is kept in the
  library (for later) and never retrieved; the prompt lists them under `noDataFor`.
- Technical vocabulary (braking, traction, aero…) is tagged **interpretation** and only offered when a measured
  trend (a closing gap, a pace change) supports it; the announcers must hedge it.

## 3. Architecture

```
collector live update → recordLiveUpdate → tracker + detectRaceEvents  (unchanged)
page/TV asks → commentate (announcerCommentary.ts)
   ├─ engine on? → refreshIntel: Race Intelligence Engine (intelligence.ts) + Storyline Manager (storylines.ts)
   ├─ Commentary Director (with the Admin's priority/expiry overrides)
   ├─ gateDecision: storyline cooldown / driver focus / fact cooldown (P0-P1 always pass)
   ├─ fixed wording → checkFixedLines (another wording once, else held back; P0 never)
   └─ AI → writeIntelLines (engine.ts)
         retrieval.ts: 10-25 vocabulary entries + transitions for this moment
         prompt.ts: base RaceAnnouncer prompt + personas + 1-10 bands + engine rules; structured output
         validateLines (facts) → checkRepetition → one regeneration with feedback → drop, or P0 fixed fallback
   → speech (1-10 → 1-5) → commitIntel (memory, storylines, usage) → monitor
```

Files (all in `src/lib/broadcastIntel/`): `types.ts`, `vocabulary/` (seed), `store.ts` (tables, cache, CRUD,
settings), `retrieval.ts`, `repetition.ts`, `memory.ts`, `storylines.ts`, `intelligence.ts`, `intensity.ts`,
`capabilities.ts`, `settings.ts`, `prompt.ts`, `engine.ts`, `monitor.ts`, `evaluation.ts`, `simulation.ts`,
`scenarios.ts`, `lab.ts`, `csv.ts`, `discipline.ts`, `adminAuth.ts`. Pure modules have no I/O and run under
`node --test`.

## 4. Vocabulary library

- **Table** `racingcoach."BroadcastVocabulary"` (created on first use, additive; not in `ensureUserSchema`; no
  personal data): id, language, locale, category, subcategory, phrase, definition, original example, intent, event
  types, required evidence, disciplines, role, min/max intensity (1-10), race phases, certainty, cooldown, weight,
  enabled, source (seed/admin/import), seed version, usage count, last used, created/updated.
- **Seed**: 1,712 entries (en 549, pt-BR 230, es 238 incl. es-ES/es-419, de 235, fr 230, it 230) across 51
  categories including broadcaster transitions. Each language was written in its own broadcast idiom, not translated;
  examples are original with invented names. Category metadata comes from `CATEGORY_DEFAULTS` in
  `vocabulary/build.ts`, so a category behaves alike in every language.
- **Seeding**: written by id when `SEED_VERSION` (`vocabulary/index.ts`) rises; rows an Admin edited or imported are
  never overwritten, and a seed row an Admin disabled stays disabled. Raise `SEED_VERSION` when a seed file changes.
- **Cache**: the live broadcast reads a 5-minute in-memory cache, falling back to the seed in memory if the database
  fails. Usage is counted in memory and written at most once a minute in one statement.
- **Known weakness**: in English part 2 and the later categories of the other languages some examples are short
  (often the phrase in a sentence). They're never read aloud; improve them through the Admin page or the seed.

## 5. Retrieval

Metadata filtering first (language and Spanish accent, event type or the moment's categories, every required
evidence present and supported by the simulator, role, intensity window, race phase, discipline from Car Data,
per-broadcast cooldown), then a score (event and category match, facts before interpretations, unused in this
broadcast, global usage, Admin weight, seeded jitter). At most 4 per category and `maxInterpretive` interpretations;
10-25 per request (Admin-configurable). Transitions are retrieved separately by the exchange's need (question,
follow-up, disagreement, callback, return, interruption).

**No embeddings.** Metadata already narrows each moment to a few dozen candidates; an embedding call per request
would add 100-300 ms to a live line for no measured gain. The schema could take a `REAL[]` embedding column like the
Race Engineering knowledge base if testing ever shows a need.

## 6. Race Intelligence Engine

`intelligence.ts`, at most every 2 s per broadcast, from the tracker: gap trends between class neighbours over a
90-second rolling window (closing fast, pulling away, in seconds per lap), trains of three or more cars within a
second, cars within a car length, pace trends (last three clean laps vs the three before), consistency (standard
deviation), progress through the field, fastest recent pace in class, neighbours on different numbers of stops
(offset strategy). Every insight carries a certainty — **fact**, **calculated**, **interpretation** (hedged) or
**prediction** (conditional) — and the evidence it rests on.

Not built, for lack of data: sector-time comparisons, tire degradation as a fact (a fading pace is reported with
causes as possibilities), traffic affecting leaders (lapped-car proximity isn't in the tracker's public view yet),
championship implications.

## 7. Director, storylines, memory, repetition

- **Director**: the existing Commentary Director, plus Admin overrides of each event type's priority and freshness,
  whether major (not only critical) moments may replace queued lines, and the pause between speakers. The engine's
  gate holds back P2-P4 moments that would repeat: a storyline commented within its cooldown with no meaningful
  development, the same driver beyond the focus limit, or facts unchanged within the fact cooldown.
- **Storylines** (`storylines.ts`): the tracker's (recovery, charge, long battle, leader under pressure) plus battles
  and trains from insights, each emerging → developing → intensifying → climax → resolved, with importance, the
  metric at last comment and the last three things said. A meaningful development (a new state, or the metric moving
  its step) always allows a revisit.
- **Memory** (`memory.ts`), per Channel (one driver's session, language, preferences): recent statements (50),
  every normalized sentence of the race, distinctive phrases (100), vocabulary used, facts with values, driver focus,
  predictions, open topics, a compact race summary. Bounded; never written to the database.
- **Repetition** (`repetition.ts`): identical sentence (whole race), semantic similarity, filler openings (every
  language), distinctive-phrase cooldown, the same sentence shape three times running, no new facts. Similarity is a
  content-word cosine plus character trigrams with names and numbers removed; lines about different drivers count at
  60%. **Calibration**: on this measure paraphrases score 0.58-0.95 and distinct points 0.00-0.18, so the default is
  **0.60** rather than the 0.85 first suggested (0.85 would only catch near-copies; a real Spanish run let a 0.6
  paraphrase through at 0.65).
- A failing AI line triggers **one regeneration** with the reasons and the similar earlier line; if it still fails it
  is dropped (with the lines that answer it); a critical (P0) moment falls back to its concise fixed wording.

## 8. Intensity, personalities, conversation

- 1-10 from the Director's 1-5 (`intensity.ts`): decisive and critical start/lead/win moments reach 9-10, routine and
  statistics never pass 6, incidents 8, the listener's Maximum Commentary Intensity caps it (doubled). Bands change
  sentence length and words (`BAND_WRITING`), not punctuation. Speech gets `toFive` so ElevenLabs settings are as
  before.
- Personas: an experienced play-by-play Lead and a former-driver technical analyst Color, each with Admin sliders
  (technical depth, excitement, humour, sophistication, average words, style) and extra direction.
- Conversation: the Director's formats still decide who speaks; below critical moments the Color answers only as
  often as the Admin's interaction setting; transitions come from their own library with a 10-minute cooldown;
  filler acknowledgements are refused.

## 9. Structured output

Each line: speaker, text, spoken, intensity (1-10), category, eventIds, storylineIds, drivers, confidence,
supportingFacts, vocabularyUsed, newFacts, followUp, estimatedSeconds, claims. Ids not offered are discarded; only
lines that pass the factual and repetition checks reach text-to-speech. Expiry is the Director's (`expiresAt`).

## 10. Audio scheduling

Existing: priority queue, expiry, replaceQueued (never cutting a playing line), no overlap, one broadcast per race,
duplicate text suppression. Added: `pauseAfterMs` between speakers of one commentary (Admin, default 350 ms), and
"major moments may replace queued lines". Event-to-audio-ready latency is measured per commentary (monitor).
Playback acknowledgement per statement isn't wired yet: statements are recorded as `sent`.

## 11. Admin > Broadcast Intelligence (`/admin/broadcast-intelligence`)

Admins only (404 otherwise). Tabs: **Overview** (feature flag, library by language and category, generated/held back,
rejection rate, similarity, latencies, 24 h model cost from AiUsage, ElevenLabs estimate, recent lab scores),
**Vocabulary Library** (search, filters, add/edit/enable/disable/delete, JSON/CSV import and export, duplicates,
usage), **Broadcaster Personalities**, **Broadcast Director**, **Repetition Controls**, **Live Broadcast Monitor**
(per broadcast: storylines, each decision's topic, insights, vocabulary, lines with similarity, held-back lines and
reasons, model, latencies), **Broadcast Testing Lab** (12 simulated scenarios, language/accent/model/intensity/voices,
both engines side by side, scores, optional AI judge and ElevenLabs playback; the site's own calls,
`siteAiCall('broadcastLab')`, at most 12 per engine per run, one run at a time). Routes under
`/api/admin/broadcast-intelligence/`.

## 12. Evaluation

`evaluation.ts` scores a transcript: unique words, library expressions used, repeated 4-grams per 100 lines,
repeated facts, lines with new information, unsupported claims, stale lines, driver coverage, filler openings,
similarity to recent lines, opening diversity, intensity fit, latency, cost; rolled into 0-100 dimension scores. The
Testing Lab adds a model judge for authenticity, insight, continuity, personality, naturalness, intensity and
language quality. `npm run test:broadcast-intelligence` replays whole simulated races (fixed wording, no model) with
and without the engine; with fixed wordings the two are at parity (the phrase memory already varied them), so the
engine's AI-path gains are measured in the Testing Lab with real models. Replaying recorded real races needs stored
live telemetry, which the site deliberately doesn't keep.

## 13. Cost and performance

No model call per telemetry frame: the tracker and intelligence are deterministic and the Director picks at most one
moment per request. Each AI commentary is one call, two with a regeneration (both inside the same rate-limit units
and AiUsage row; the regeneration isn't counted against the listener's live limit). Context is bounded: 10-25
vocabulary entries, 5 insights, 5 storylines, 12 recent lines, a 12-item race summary. The library is cached; usage
is flushed once a minute. Broadcasts are isolated by Channel key, which now includes whether the engine is on.

## 14. Rollout and rollback

1. Deploy (flag Off): nothing changes for listeners. Run the Testing Lab in each language.
2. Set **Admins only** and watch live races in the monitor.
3. Set **Everyone**.

Rollback: set the flag to **Off** — effective within 30 s on each server (settings cache), no deploy.

## 15. Tests

`npm run test:broadcast-intelligence` (pure: library, retrieval, repetition, memory, storylines, intelligence,
intensity, settings, capabilities, CSV, evaluation, every scenario, whole-race comparison, Admin text in six
languages; then the database part with `BROADCAST_INTEL_TEST_DATABASE_URL`). `npm run test:broadcast` and
`npm run test:tv` still cover the Race Broadcast it builds on.
