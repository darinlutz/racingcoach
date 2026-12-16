# Trackside & Pit Lane Reporter

The Race Broadcast's third voice, beside the Lead (play-by-play) and Color (analyst) announcers: an experienced
trackside and pit lane journalist who reports strategy, tires, fuel, weather, mechanical trouble and the stories
developing through the field. Exactly three personalities; one reporter covers both the track and the pit lane.

## Compatibility

- **Rollout** (Admin > Broadcast Intelligence > Trackside Reporter > General): Nobody, Admins only (the default), or
  everyone who may hear the Race Announcers (`canUseVoiceAi`). With it off, nothing changes: no desk runs, the
  speakers, prompt and `channelKey` are exactly the two-person broadcast's.
- On top of the rollout, each listener has a Reporter checkbox beside Lead and Color on the Live Racing page
  (`liveRacing.reporter`) and a Reporter button on the TV (`tv.reporter`), on until turned off.
- Reporter segments always go through the classic writer (`raceAnnouncerLines`), even when Broadcast Intelligence
  is on; the intel engine never writes reporter lines.

## Pipeline

`commentate` → `produce` (`src/lib/announcerCommentary.ts`):

1. `observeDesk` feeds the race's new events, the tracker, the weather and the followed car's fuel and damage to the
   **desk** (`src/lib/reporter/desk.ts`, pure), one per Channel.
2. The desk's triggers queue reports (`ReportEvent`, type `report`): pit stops (undercut, overcut, long stop against
   the class median, alternative strategy), closing gaps, multi-car battles, restarts after cautions, pace
   degradation, consistency, fresh-tire pace, post-incident pace, faster than the leaders, outperforming the grid,
   fuel shortage / saving / pit window and suspected damage (the followed car only, as only its telemetry is sent),
   track temperature, rain and wind changes, final laps. `REPORT_TRIGGERS` (`settings.ts`) lists every trigger the
   specification asked for with its availability: detected, estimated (hedged, with a confidence) or unavailable
   with the reason (pit lane speeding, corner time loss, unusual braking, sector improvements: the live data has none).
3. **Stories** have stages: initial, followUp (refers back to `story.previously`) and conclusion; a follow-up or
   conclusion is only queued for a story the reporter actually told.
4. `reportCandidates` gates each report (`reporterGate`): category on, AI budget, minimum interval (scaled by
   frequency, shorter in quiet spells), category cooldown, on-track action (medium and low reports wait 30 s after
   action), and speaking shares (Lead 50 / Color 30 / Reporter 20 by default, measured over 15 minutes). Reports
   expire (90 s, 60 s for high priority); duplicates are suppressed for 5 minutes.
5. Ready reports are offered to the Commentary Director as events (kind `report`, never P0). The Director picks
   formats `reporter`, `leadReporter` (a Lead handover), `reporterColor` (the Color replies) or
   `leadReporterColor`; the reporter can also **join** a moment the announcers call (`joinCategory`, `joinFormat`)
   with the pit lane or strategy angle. Not every voice speaks on every segment.
6. `raceAnnouncerLines` writes the segment with `reporterPrompt` (`prompt.ts`) and the `raceReporter` AI feature
   (or the reporter's own model, then its fallback once), offering a few library phrases (`pickPhrases`). Lines go
   through the same factual checks; a reporter line too similar to a recent one is dropped
   (`similarityThreshold`). Major moments (P0-P1) interrupt; one line plays at a time.
7. Every report made or held back is in the activity log (`log.ts`, server memory, the last 400).

## Accuracy

Each report answers what, why and what next, and speaks as its `confidence` says: confirmed, calculated, estimated
(hedged) or inferred (hedged). It never invents team radio, interviews, damage seen, tire wear, other cars' fuel,
race control decisions or penalties. A pit stop never says which tires went on.

## Voice

ElevenLabs role `pitReporter` (Admin > Eleven Labs Voice Management, one per language), `"Users".announcer_reporter_voice`
picked on the Account page's Race Announcers (shown only while the rollout gives the account the reporter), volume
`reporterVolume` in the Race Broadcast preferences.

## Admin

Admin > Broadcast Intelligence > Trackside Reporter (`src/components/TracksideReporterAdmin.tsx`, text
`reporterAdmin` in the dictionaries; routes `/api/admin/broadcast-reporter/*`, Admins only, 404 otherwise):

- **General**: rollout, name, personality, extra direction, style, enthusiasm, technical depth, frequency, longest
  report, speaking shares, minimum interval
- **AI configuration**: model, fallback, temperature, output tokens, AI budget, context, phrases per report, phrase
  cooldown, similarity threshold
- **Categories**: enabled, priority, cooldown and threshold each
- **Triggers**: availability table
- **Vocabulary**: `racingcoach."ReporterVocabulary"` (no personal data), browse, search, filter, add, edit,
  enable/disable, remove, bulk import, Generate with AI (`siteAiCall('reporterLab')`, proposals the Admin picks),
  phrases offered most often and in the last hour
- **Activity log**
- **Testing Lab**: 14 scenarios (`scenarios.ts`, invented drivers) written in any language with any model, and voiced
  in the Admin's own announcer voices

Settings are in `"SiteSettings"` key `broadcast_reporter` (cached 30 s); the vocabulary seed is versioned by
`SEED_VERSION` (key `reporter_vocabulary_seed`).

## Tests

`npm run test:reporter`
