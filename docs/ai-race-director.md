# AI Race Director

Turns an iRacing race into an edited highlight video: record what happened, find the moments that matter, drive the replay's cameras, film it, cut it. This is the plan, the reference and the progress record. Update it with every change.

## Status

Three words are used strictly here. **Tested**: covered by automated tests that ran. **Documented**: iRacing's SDK says it, nobody has seen it work with this code. **Verified**: seen working against a real iRacing replay on Windows. It was all built on a Mac without iRacing; what one real replay has verified is under [Replay](#verified-on-a-real-replay), and nothing else is.

| Phase | State |
| --- | --- |
| 1 Race event timeline | Built and tested on simulated races. The owner recorded a real race live on 2026-12-30 and found its timeline correct |
| 2 Replay integration | Commands verified on one real replay, except long jumps to a session time. Matching verified on another. Analyzing failed with 1.146.0 as the replay never got to the race (`session`); 1.146.1's jumps by frame await a retry |
| 3 Highlight selection | Built and tested on simulated races. AI story sequencing isn't built |
| 4 Automated camera direction | Built for previewing scenes, tested against the stand-in. Switching cameras and drivers verified; previews await a real replay |
| 5 Capture and editing | Verified on 2026-12-31 with collector 1.147.0: a test clip and a storyboard's video, with good sound and no jumps. Its slow-motion films, and the first film after iRacing starts, came out too short; 1.148.0 films slow motion at normal speed and slows it down, and throws a first short film away. 1.150.0 still lost the end of a 52 s scene, as iRacing's films are whole seconds long, up to 1.13 s less than it filmed for, and couldn't slow a real film down, for a reason it didn't log; 1.151.0 films 1.8 s past each scene's end and reads more kinds of MP4. Not yet seen: those, Film missing scenes, waiting for the driver to leave the car |
| 6 AI commentary | Built. The writing was tried with the real model on a simulated race, the rest tested. The mix and slow motion render on real Windows in CI; **nobody has heard the mix over a real race yet**: steps 11 and 12 of the checklist |
| 7 Broadcast graphics | Built in collector 1.149.0. Whole videos with them, landscape and vertical, are made on real Windows in CI from a simulated race and a test film, and were looked at. **Not yet seen over a real race**: step 14 of the checklist |
| 8 AI incident review | Built: the page, the assessment and, from collector 1.150.0, the viewpoints' graphics. The assessment was tried with the real model on simulated incidents in six languages and read. **Not yet seen over a real race**: step 15 of the checklist. Angles follow one another; there's no split screen |
| 9 Video library and sharing | Built, with collector 1.151.0: uploading from the collector, the Videos page, links, and export presets. Tested against stand-ins for storage and the site; the presets' encoding runs on real Windows in CI. **No video has gone to the real bucket yet**, and none of the presets has been tried on its service: step 16 of the checklist |
| 10 Administration | Built, with collector 1.152.0: every control and figure under [Administration](#administration). Tested against a local database and stand-ins; the mark is drawn on real Windows in CI. **Not yet tried with a real collector and site together**: step 17 of the checklist |

Videos are made in the collector's AI Race Director tab, not on the website, which plans them and keeps those the driver uploads.

## Architecture

```
iRacing (live) → collector: sampler → recorder → chunks on disk → uploader ──┐
iRacing (replay, no timeline) → ReplayAnalyzer → the same recorder ──────────┤
                                                                             ▼
website: chunks (R2 or Postgres) → detectRace (rules, no AI) → events → the driver's edits → buildStoryboard
                                                                             │
collector: match the replay → calibrate its clock → preview scenes, or film and edit them ◄┘
```

- **Detection is only on the website**, in TypeScript. The collector records positions, never decides what an event is, so better rules reach old races by analyzing them again
- **AI writes the commentary and an incident's assessment, nothing else.** It gets the storyboard's events and the race's results, or a few dozen figures measured round one incident, never telemetry
- **iRacing only.** ACC and AC give no field or replay control
- Live recording, replay analysis and replay control are separate; a replay's samples never reach the lap recorder's uploads, race results or Live Racing

| Part | Where |
| --- | --- |
| Recording | `collector/RacingCoach.Collector.Core/RaceDirector/` (no SDK or WPF; tested on any OS), glue in `RacingCoach.Collector/RaceDirector.cs` |
| Replay control, diagnostics, matching, cameras, analysis | `.../RaceDirector/Replay/`, glue in `RaceDirectorReplay.cs`, tab in `MainWindow.RaceDirector.cs` |
| Filming, editing, graphics | `.../RaceDirector/Video/`, `.../RaceDirector/Graphics/`; `WindowsVideoTools.cs`, `GraphicsPainter.cs` |
| Format, model, rules, storyboards, what graphics show | `src/lib/raceDirector/` (pure except `store.ts`, `access.ts`, `collectorRoute.ts`, `pageRoute.ts`) |
| Video library | `videoRules.ts` (pure), `videoStorage.ts`, `videoStore.ts`; `VideoTarget.cs`, `VideoUploader.cs` in Core |
| Pages | `/race-director`, `/race-director/videos`, `/watch/[token]`, `/race-director/[id]`, `/race-director/[id]/incidents/[eventId]`, `/admin/race-director`; `src/components/raceDirector/` |
| Text | `raceDirectorText*.ts` in the dictionaries; `director.*` in the collector's `Loc.cs`, `LocFrenchItalian.cs` |

**Reused**: the collector's SDK connection, upload key and settings; the telemetry bucket, its cleanup queue and Postgres fallback; Track Data's outlines, focus areas and lengths; Live Racing's map and car colors; the privacy inventory, export and erasure; `abuseGuards`. **New dependencies**: none; from 1.147.0 the collector targets Windows 10 1809 or later's own APIs, which makes it 6 MB bigger.

## Race timeline format (RDT1)

`timelineFormat.ts` reads what `RaceTimelineFormat.cs` writes; `scripts/fixtures/race-timeline-v1.json` is the shared fixture. Change the three together, with a new magic if old files would be misread.

A chunk is the letters `RDT1`, then records: a kind byte, the milliseconds since the record before (from 0 for the first, so a chunk stands alone), and a body. Numbers are variable-length unsigned integers, 7 bits a byte.

| Kind | Body |
| --- | --- |
| 1 field | Car count; per car its CarIdx, a mask of what changed since its last record in this chunk, and each changed value as a zigzag difference: lap position (millionths), lap, laps completed, position, class position, surface and pit road, gap to the leader, last and best lap |
| 2 player | Speed, incidents, team incidents, yaw rate, lateral and longitudinal acceleration, in-car and stall bits. 0 is missing, else the value plus 1 |
| 3 session | iRacing's flags, session state, time and laps remaining, the same way |
| 4 marker | JSON with a `kind`: `gap`, `weather`, `driver`, `resume` |

What iRacing didn't give stays missing, never 0. A file cut off mid-record is read up to there.

**Sampling**: frames are taken at 10 Hz and kept car by car: every 500 ms normally, 200 ms for cars within 1 s of each other, every frame for a car in trouble and those near it, from 6 s before to 6 s after (frames wait 6 s before being written). Before the field moves, every 2 s. A chunk closes after 3 minutes or 512 KB, is gzipped, and is on disk before it's uploaded.

**Never in the way of telemetry**: the telemetry handler copies one frame into a bounded queue (256) and returns. When it's full the frame is dropped and a `gap` marker says so. Everything else is on a background task, and any failure ends the recording, not the collector.

## Event detection

`detectRace` (`detect.ts`, thresholds in `RULES`) over a grid of half-second steps (`raceModel.ts`): each car's laps driven, so the order on the road follows from position, not from iRacing's scoring, which updates later. `DETECTOR_VERSION` is saved with each analysis: raise it when results would change.

- **Overtake**: two cars change order on the road and it lasts 3 s, not while one is in the pits, being towed, or has finished. Confidence 0.78, more when iRacing's official order then agrees, less when it doesn't. Changes under caution, or while a car wasn't seen, are position changes, not overtakes. Passing another class, or a car already in trouble, are their own subtypes and count for less
- **Attempt** (possible): ahead for less than 3 s, or within 0.12 s and then back past 0.4 s
- **Battle**: class neighbours within 1.0 s for at least 12 s, allowed 6 s of up to 2.0 s; pairs sharing a car join up, six cars at most. "Possibly side by side" is a gap under 0.08 s for 1.5 s: there's no lateral position in telemetry, so it can't be known
- **Incident**: off track for 0.4 s; slower than 45% of the class's usual speed there for 1.5 s; rolling backwards, or the driver's own yaw rate over 1.8 rad/s; a tow; the driver's own incident points. Trouble within 5 s and 3% of a lap is one incident. **Contact, spins and near misses are always "possible"**: iRacing reports no contact, and nobody else's incident points
- **Pit stops**, possible strategy gains, start, first and final lap, lead changes, fastest laps, flags, cautions, restarts, finish and close finish

Every event has its time, cars, places before and after, `evidence`, `confidence`, `importance`, a clip window and a suggested camera. Importance is fixed rules in `importance.ts`.

**The driver's edits** (`edits.ts`) are kept apart from what was detected: time, clip, note, bookmark, right or wrong, in or out of the highlights, preferred car, events of their own. Analyzing again matches new events to old ones and never changes an edit; an edited event that's no longer found stays, marked as gone. Verdicts feed the page's detector check and `review.ts`.

## Highlight scoring

`buildStoryboard` (`highlights.ts`), fixed rules:

1. Keep the events the preset and the choices allow (kinds, my race or the field, driver, class, confidence). Included or excluded by the driver always wins
2. Score: importance, +15 bookmarked, +15 for someone else's race the video is about; coaching raises being passed and incidents
3. Join clips of the same cars that overlap or are within 2 s
4. Forced ones first, then the start and finish, then the best that fit the target length. Each repeat of the same cars costs 7. Footage never goes backwards or shows twice, except on purpose:
5. With alternate angles or slow motion, the best overtakes and incidents are shown again (3 s before to 2.5 s after)

The server checks every storyboard the page sends (`sceneProblem`, `optionsProblem`).

## Replay

### What the SDK gives

From `SVappsLAB.iRacingTelemetrySDK` 2.5.0's API and documentation.

| Can | Cannot |
| --- | --- |
| Tell a replay is showing, its frame, session, time and speed | Open a replay file: the driver opens it |
| Seek to a frame or a session time; search laps and incidents | Say whether a command worked: commands are fire and forget |
| Play at 0 to 16x, forward or back, and slow motion | Say what a slow-motion number means exactly; the diagnostics measure it |
| Switch camera group and the car followed | Say which cameras suit a corner; free camera moves |
| Give the field's positions while playing | Give other cars' pedals or steering |

iRacing's documentation says replay and camera commands only work out of the car. `EraseTape`, which would delete the session's replay, is never used. Replay files are never read, uploaded or changed.

### Verified on a real replay

The diagnostics of 2026-12-30: one replay file, 19 drivers, 36 minutes, collector 1.146.0.

- Pause, 1x, 4x and 16x play at those rates. Slow motion n plays at 1 / (n + 1): 1 is 0.5x, 3 is 0.25x (`SlowMotionOffset` 1, now the default)
- Jumping to a frame is exact; to a session time close by, within 0.1 s, settled in 0.25 s. Lap and incident searches move
- All 22 camera groups and another car answered
- **A jump of 5 minutes by session time didn't arrive.** Unknown whether session 0 was simply over by then. Analyze existing replay then failed on the same replay: the log says it never got to the race's session
- Race positions and gaps weren't reported, and the flags were 0. Unknown whether that's replays or that moment: from 1.146.1 the diagnostics read them during the race session

So `SeekAsync` tries the session time for 6 s, then looks for the moment by frame, halving the tape (`FindAsync`), and the analysis finds the race's first frame that way.

### Control

`ReplayController.Take()` gives one holder at a time a `ReplayHold`. Before **every** command it checks that iRacing is connected, a replay is showing and the driver isn't in the car, else it throws and sends nothing. After each command it watches telemetry for the result. Letting go puts back the time, camera and speed, unless the driver has got in the car. Nothing is sent until the driver presses a button.

### Matching and synchronization

1. `ReplayMatcher`: certain only with the same subsession, session number and track and at least half the drivers in common; otherwise it's listed as possible
2. The site picks 4 well-spread moments and gives every car's lap position round each (`/calibration`)
3. `ReplayCalibration` seeks to each, reads where the cars are, and finds the clock offset (up to 15 s either way) that puts them on the timeline
4. Accepted within 25 m and with the moments agreeing to 0.4 s. Moments that disagree mean an edited replay, which is refused rather than guessed at

### A replay with no timeline

Analyze Existing Replay plays the race through at up to 16x, slowing down when samples come more than 0.3 s of race apart, into the same recorder. A replay can never replace a live timeline. The race's date is when it was analyzed, as a replay doesn't say when it was driven. Whether a replay reports the driver's incident count, the flags and the session state is unknown: the diagnostics say.

## Video

Phase 5, all on the driver's PC and only from their button. Code: `.../RaceDirector/Video/` in Core (tested), `WindowsVideoTools.cs`, `RaceDirectorReplay.cs`, `MainWindow.RaceDirectorVideo.cs`.

Measured on the first real films: iRacing started 0.06 s after it was asked, and an MP4 of 6.00 s came of 6.32 s, so a cut can be up to 0.3 s off. The picture was **1920x336 at 57.8 frames a second**: iRacing films its whole window at most 1920 wide, so a very wide window gives a thin strip, which the video keeps. For a normal 16:9 video, run iRacing on one 16:9 window while filming.

```
Make video → for each scene: hide iRacing's controls → seek, camera, settle → iRacing's capture on → play → capture off
           → find the film, check it, move it to the job's folder → next
           → in the background: cut, join, fade, encode → check the length → the driver's folder
```

### Capture

| | For | Against |
| --- | --- | --- |
| **iRacing's own** (chosen): the SDK's `VideoCapture.Start/Stop`, seen in `VidCapEnabled`, `VidCapActive` | Only ever films iRacing: no window or notification can get in. Nothing to install, no third party | On in iRacing's settings; 1080p at 60 at most, so **no 1440p or 4K**; encoder, bit rate and start delay are iRacing's |
| Windows Graphics Capture of the window, with its process's sound | Any size, our timing | Much more code, a border round the window, exclusive full screen unproven. What 1440p would need |
| OBS over obs-websocket | Good encoders | Another program to install and set up, which films whatever its scenes hold |

- `ClipCamera` starts it, waits for `VidCapActive`, and always stops what it started, even once the driver is in the car: the one command sent unchecked. A recording already running is the driver's and is left alone
- iRacing doesn't name the file, so it's the one that appears in `Documents\iRacing\videos` meanwhile. Two, and none is taken
- **Where to cut**: the film's clock starts when `VidCapActive` turns true; the scene's start and end are when the replay's clock passed them. Any lag between that flag and the first picture shifts every cut by as much: the test clip measures its length, and eyes on the result the rest
- iRacing's settings are read from `app.ini`'s `[Video]`, never written: `videoCaptureMic` on refuses to film, as the microphone would be in it. The names come from [public](https://github.com/wopian/iracing/blob/master/app.ini) [copies](https://github.com/CraigLager/iRacing/blob/master/app.ini) of the file, not iRacing's documentation
- Each film must be readable and as long as its scene; a bad one is deleted and filmed up to twice more, then left as missing while the rest goes on. Film missing scenes does only those
- **Films that come out short** (2026-12-31, 1.147.0, two runs): every film of iRacing's own 0.5x replay (4 of 4), and the first film after iRacing starts (2 of 2), were over 0.35 s short of the scene's end, all others fine. Why isn't known; the log now gives each film's length. So the replay is always filmed at normal speed, and 2 s are filmed and thrown away first
- Free space is checked before each scene: 2 GB and 6 MB for each second still to film

### Editing

Windows' own `Windows.Media.Editing`: part of Windows, so nothing is bundled or licensed. FFmpeg isn't used: an LGPL build would do, but those with libx264 are GPL. It trims, joins, fades and writes H.264 and AAC in MP4, using the graphics card's encoder (NVENC, AMF, Quick Sync) when Windows picks one; it doesn't say which it used. The films' own size and rate, never made bigger. Windows N needs the Media Feature Pack.

- `EditPlan` (pure) is the cut. Slow motion is filmed at normal speed and slowed by `SlowFilm`, which rewrites the times in a copy of the MP4's index: the same pictures, 30 a second at 0.5x and 15 at 0.25x, and no engine sound, as it wouldn't fit. One that can't be slowed is used at normal speed, and the log says why; from 1.151.0 it also takes a film written in pieces, tried on real Windows with one Windows wrote itself (`film-in-pieces.mp4`), which gives only the whole film's length and 0 for each track (fragmented MP4), each with an index of its own. Fades open and close the video and set off second looks at a moment; they're steps of black, as this API has no transitions. If they fail, the video is made without
- `VideoEditing` makes one at a time in the background, never while the driver is in the car. One cut off starts again
- The result must be as long as the plan, then goes to the driver's folder (`Videos\RacingCoach` unless changed), never replacing a file
- **Shape**: as filmed, 16:9 or 9:16 (`VideoFrame`). A film of another shape is laid over a dark background, enlarged and cut at the sides: 1.35 times in a vertical video, 1.6 in a landscape one. Windows can't crop, but takes a picture placed past the edges
- **Make again with the choices above** edits the same films with another style, shape, quality or the latest commentary, for the 3 days they're kept
- **Not there**: other transitions

Films are in `%LOCALAPPDATA%\RacingCoach\RaceDirectorVideo`, a folder a job with its `production.json`, deleted 3 days after the video is made, 14 when it never was, or with Remove from list. Finished videos and iRacing's replays are never deleted. Nothing is uploaded unless the driver presses Upload to RacingCoach, and nothing is ever published.

**Before publishing a video**, see [iRacing's terms](#iracings-terms).

## Commentary

A saved storyboard's commentary, by the Race Announcers: `commentary.ts` (pure), `commentaryWriter.ts` (the AI), `commentaryStore.ts`, `Commentary.tsx`, and `SoundMix.cs` in the collector's Core.

```
saved storyboard → planScene (rules: who, when, how long) → AI writes the words → each line checked → the driver edits
                 → each line spoken and measured → placed on the footage → the collector mixes it over the engines
```

- **Rules decide, the AI words it.** `planScene` gives each scene its lines: the Lead calls a pass as it happens, the Color adds to it and takes second looks, the Reporter has the pit stops. Nobody speaks over 72% of a scene, nor is a long one silent for more than about 14 s. The AI may leave a line empty
- **Facts** (`raceFacts`): the scene's events with how certain each is, places at the start and now, earlier battles and incidents, and the result for the last scene only. An event the driver marked wrong isn't told
- **Checks** (`lineProblem`, the Race Broadcast's `checkLine` and more): names and numbers that weren't given, a place on the track, contact the detector didn't suspect, a fastest lap that wasn't, and English in other languages. One rewrite, then the line is left out. The checks can't tell a true number used wrongly, nor always catch a driver's gender guessed in a language that has them: that's why the page asks the driver to read it
- **Languages**: a script stays in the language it was written in until it's all written again
- **Voices**: the driver's own Lead, Color and Reporter voices, pronunciations and Spanish accent. A clip is kept by what it says and how (`"RaceDirectorSpeech"`), so only changed lines are made again; one unused for 30 days goes at the next run. Its length is measured from the MP3
- **Fitting** (`placeScript`): by the real lengths, never overlapping. A line that doesn't fit is left out and says so, with Make it shorter. When a scene's times or car change, its lines wait for It still fits or a rewrite
- **Who**: `canUseVoiceAi`, as for the Race Announcers, and Enable AI Features. AI Model Control and rate limits: `raceDirectorCommentary`, and `raceDirectorVoice` for each clip
- **Mix** (`SoundMix`): with commentary, the films' sound and the voices are decoded to WAV by Windows and mixed by us: engines down to 22% under a voice with smooth ramps, voices at one loudness. Without commentary nothing changes: the films keep their own sound
- **It never stops a video.** If the engines or voices can't be read or mixed, the video is made without commentary and the list says 0 of n lines. Make again with the choices above edits from the same films, for the 3 days they're kept

## Graphics

```
website: timeline + events + results + the driver's own laps → raceGraphics (what is true at each moment, in their language and units)
collector: → GraphicsDirector (which card, where, when) → GraphicsPainter (PNGs) → Windows lays them over the films
```

| Style | Has |
| --- | --- |
| Minimal | Title, driver's name and place, events, replay and slow-motion marks |
| Professional broadcast (default) | Also the running order (12 cars) with gaps, headed Lap n of x (a timed race's x is what its winner did, else its time over the fastest qualifying lap), the track map with the cars and corner names, classification and race summary |
| Telemetry analysis | Also the driver's speed, gear, rpm, throttle, brake and steering |
| Cinematic | Title, driver's name, replay and slow-motion marks |
| Social media | As Professional without the map, bigger, 5 cars |

- **Nothing is made up.** Order, gaps and places come from the recorded timeline, the grid and classification from iRacing's results (marked provisional until they're official). A gap that can't be worked out is blank. An inferred event keeps its "possible" name
- **Inputs are the driver's own, measured, or not there.** Only in scenes that follow them, from their uploaded laps, and only while the lap's place on the track agrees with the timeline to 0.4% of a lap. Never another driver's
- **Countries** come from the replay's session info while filming. iRacing's logo isn't used, as agreed
- **The scenes sent are the ones filmed**, so a storyboard changed since doesn't put the wrong names on the footage
- **Places**: clear of the edges and of where captions go; in a vertical video under and over the film, above what phone apps put at the bottom and left of their buttons. One layer never overlaps another, which the tests check for every style and shape
- **The title is over the first scene**, so the commentary stays where it was timed. Classification (6 s), summary (5 s) and the closing title (3 s) come after the last film, in silence
- **They never stop a video.** Without the race's data, or if drawing or laying them fails, it's made without, as filmed, and the list says the graphics couldn't be made
- The map moves 5 times a second and the inputs 10, less in long videos, so Windows never has more than a few thousand pictures: 2,400 in a 2-minute video took 37 s to make in CI, 300 took 33 s

## Incident review

`/race-director/[id]/incidents/[eventId]`, from Review this incident on an incident or a moment the driver marked. `incidentReview.ts` (pure, rules, no AI), `incidentAssessment.ts` (pure: the AI's facts and checks), `incidentWriter.ts` (the AI), `reviewStore.ts`, `IncidentReview.tsx`.

- **Measured**, 10 s either side, worked out again at each visit: each car's place and speed (the driver's own measured, others' estimated from their positions), the gap along the road, the order things happened in, the driver's own pedals and steering from their uploaded laps, and their braking and speed there against up to ten laps around it. All of it moves on one slider
- **The other car** is the one the event names, else the nearest within 40 m, said to be only near. The driver can pick another
- **Said to be unknown, every time**: how far apart cars were across the track, so room; whether they touched; what anyone saw or meant; anyone else's pedals. Within 5 m along the road they *may* have been side by side
- **Viewpoints**: trackside, this car's cockpit, the other car's, behind, above, slow motion. Each is a scene of the same seconds, so they line up on the incident, one after another. Saved as a storyboard (preset `incidentReview`), it's matched, filmed, edited and exported like any other
- **Graphics**: a card with the angle, seconds from the incident, both speeds, the gap and the driver's pedals; a map of that stretch with the cars; and "Not a stewarding decision". No running order or classification
- **Assessment** (when asked for; AI feature `raceDirectorReview`, rate limited; Silver, Gold and Admins): how it developed, overlap, braking, what may have contributed, whether it may have been avoidable, alternatives, what to practice, and what would change its mind
- **Never a ruling**: blame, fault and penalties are refused in six languages, and so are contact nothing suggests, numbers or names it wasn't given, and places on the track. One rewrite, then the part is left out. Avoidable is always "can't tell" without the driver's own inputs. The page and the video say it isn't a stewarding decision
- One assessment an event, kept with it. Changing the event marks it out of date

## Video library and sharing

Phase 9. The old Broadcast Video Library was removed before this, so it's new, on the general private object store (`BROADCAST_VIDEO_S3_*`), under `race-videos/u{user}/{video}.mp4`.

- **Only from the driver's button**: Upload to RacingCoach beside a finished video. The file on the PC stays where it is
- **Straight to storage**: the site checks the video's details and the driver's space, then signs an address for each 16 MB part, good for that part's size only and a short time. `VideoUploader` sends them one at a time, waits while the driver is in the car, and carries on after a lost connection or a restart. The upload key never goes to storage. The site joins the parts, checks the size and that it's an MP4, and only then lists it. It can't check the picture itself, or the file's SHA-256, which it only uses to know the same file sent twice
- **The Videos page**: watch, download, rename, delete, share. Watching and downloading go through the site, which checks whose it is and answers with a signed address, good for 15 minutes to 2 hours. Making it again with other choices is in the collector, where the films are
- **Links**: one a video, for 7 days (the default), 30, or until stopped, with downloading only if the driver allows it. `/watch/<token>` needs no account, says nothing about whose it is, and asks search engines and referrers for nothing. New address makes the old one stop. Turning AI Race Director off for a driver stops their links. **An address already given out by storage works up to 2 hours after stopping**, which the page says
- **Limits** (Admin > AI Race Director): 10 GB a driver and 2000 MB a video by default, 500 videos, kept until deleted unless a number of days is set. Unfinished uploads count against the space and go after 48 hours
- Deleting a video, a privacy erasure and Delete Account queue its file by trigger, as with chunks. A race's deletion leaves its videos
- **Nothing is posted anywhere.** There's no connection to YouTube, Instagram, TikTok or Discord

### Export presets

Made for, in the collector, sets the shape, the most lines and the size (`VideoTarget.cs`), and warns before making one that's too long. It doesn't shorten a video: pick a shorter storyboard. The services change their limits, so check these before relying on them. Read on 2026-12-31:

| | Shape | At most | From |
| --- | --- | --- | --- |
| YouTube | 16:9 | | |
| YouTube Shorts | 9:16, 1080 wide | 3 min | [Google](https://support.google.com/youtube/answer/15424877) |
| Instagram Reels | 9:16, 1080 wide | 3 min | [Buffer](https://buffer.com/resources/instagram-reels-length). Sources disagree, and Instagram's own page wasn't seen |
| TikTok | 9:16, 1080 wide | 10 min | [Hootsuite](https://blog.hootsuite.com/social-media-video-length/). Uploads may be longer. TikTok's own page wasn't seen |
| Discord | 16:9, 720 lines | 20 MB, so 2 min is advised | [Discord](https://support.discord.com/hc/da/articles/25444343291031), without Nitro |

Discord's video is encoded for its size, and again smaller up to twice when it comes out too big. One still too big is kept, and says so.

## Camera selection

`CameraDirector`: a scene asks for a kind of camera (`tv`, `tvWide`, `overhead`, `chase`, `rearChase`, `onboard`, `pit`). Tracks name their camera groups differently, so each kind is a list of names tried in order, then any group but Scenic, which follows no car. A group that doesn't answer isn't asked again. No shot is under 3.5 s; long starts go from wide to following after 10 s; battles alternate 9 s of television and 4.5 s on board. `ShotPlayer` seeks 1 s early, switches, waits 1.2 s for the scene to load, then plays.

## API

Collector routes take the upload key, page routes the session; every query is by that user's ID, and another user's race is 404.

| Route | |
| --- | --- |
| `POST /api/collector/race-director/races` | Start or update a race; answers the chunks already stored |
| `GET /api/collector/race-director/races?subsession=` | Races a replay could be |
| `PUT .../races/[id]/chunks/[seq]` | A gzipped chunk, checked by SHA-256, safe to send again |
| `POST .../races/[id]/finalize` | The race is complete: analyze it |
| `GET .../races/[id]/calibration`, `POST .../replay` | Moments to check a replay against, and the result |
| `GET .../races/[id]/storyboards` | Moments and storyboards to preview |
| `POST .../races/[id]/graphics` | `{ storyboard?, scenes }` as filmed: what graphics over them show; the storyboard's ID says when it's an incident's review |
| `/api/race-director/races`, `/[id]`, `/field`, `/analyze`, `/events`, `/events/[eventId]`, `/storyboard`, `/productions`, `/productions/[productionId]` | The pages |
| `GET /api/collector/race-director/speech/[id]`, `GET /api/race-director/speech/[id]` | A clip's MP3, for its owner |
| `/api/race-director/races/[id]/productions/[productionId]/commentary`, `/voices` | Read, save, write (8 scenes a request) and delete the script; make its voices (8 a request) |
| `/api/race-director/races/[id]/events/[eventId]/review` | GET (`?other=`) an incident's review; POST `{ other }` has the AI assess it; DELETE the assessment |
| `POST /api/collector/race-director/productions` | A video about to be filmed, or how one turned out; `422 productionLimit` when no more may be made |
| `GET`, `POST /api/collector/race-director/videos` | The driver's space; start an upload, or go on with one |
| `POST .../videos/[id]/parts`, `/complete`, `DELETE .../videos/[id]` | Addresses for up to 8 parts; join and check them; give up an upload |
| `/api/race-director/videos`, `/[id]`, `/[id]/file`, `/[id]/share` | List; rename and delete; watch or download (a redirect); make, change and stop its link |
| `GET /api/watch/[token]/file` | A shared video, for anyone with the link |
| `GET /api/collector/me` | Also `raceDirector`, and `raceDirectorLimits`: `recording`, `maxSeconds`, `maxLines`, `branding`, `diagnostics` |
| `/api/admin/race-director` | Settings and figures, Admins only, 404 otherwise |

The collector is told `410` for a race the driver deleted (it stops sending it) and `403` when the feature isn't theirs. The site never sends the collector work to do: everything on the simulator PC starts there.

## Storage and privacy

- Tables `"RaceDirectorRaces"`, `"RaceDirectorChunks"`, `"RaceDirectorEvents"`, `"RaceDirectorProductions"`, `"RaceDirectorScripts"`, `"RaceDirectorSpeech"`, `"RaceDirectorReviews"` (an event's assessment), `"RaceDirectorVideos"` (uploaded videos and their links), `"RaceDirectorRenders"` (each video a collector made: size, length, times and outcome, never its name or the video), `"RaceDirectorDeleted"` (`raceDirectorSchema.ts`, made by `ensureUserSchema`; additive only), all `ON DELETE CASCADE`; and `"RaceDirectorDaily"`, counts by day with no driver in them
- Chunks in the private telemetry bucket (`race-director/u{user}/{race}/...`), or in the row without one or when it fails. Deleting a row queues its object by trigger
- Commentary clips the same way, under `race-commentary/u{user}/{race}/`
- Videos in the general object store, `race-videos/`; see [Video library and sharing](#video-library-and-sharing)
- Limits in `RACE_LIMITS`: 2 MB a chunk, 200 MB a race, 1000 races a driver, and hourly request limits; a driver's timeline space is an Admin's setting, 2 GB by default
- Privacy category `raceResults`: exported, erased, and deleted with the account
- On the PC: `Documents\RacingCoach\RaceDirector`, a folder a race. Chunks go once the site has checked them all; the race's `race.json` 30 days later. Nothing the site doesn't have is deleted
- **Other drivers' names and iRacing IDs are stored**, as session info lists them. The Privacy Policy must say so, and that videos can be uploaded and shared by link, before this opens to anyone but Admins
- Names from iRacing are untrusted text: length-capped, control characters removed, only ever rendered as text

## Administration

Admin > AI Race Director (`/admin/race-director`, Admins only, 404 otherwise), saved in `"SiteSettings"` key `race_director` (`settings.ts`, pure). The defaults are what was so before there were settings.

| Setting | Default | Enforced |
| --- | --- | --- |
| Who has it: nobody, Admins, and Gold, and Silver, everyone | Admins | Site, every request; the collector hides its tab |
| Record races as they're driven | On | The collector records nothing; the site refuses new live races. Races there stay, and a replay can still be analyzed |
| Timeline space a driver, 1-50 GB | 2 | Site |
| Delete races, and videos, after so many days | Never | Site, hourly. Shortening it deletes the older ones for good |
| Longest video, 1-30 min | 30 | Storyboards on the site, before filming in the collector, and at upload. Scenes may come to a tenth more |
| Largest picture, 720p or 1080p | 1080p | The collector, and at upload |
| Videos in 30 days | No limit | Asked just before filming. One counts once a scene is filmed; Film missing scenes and Make again don't count again. **A site that can't be reached never stops a video** |
| RacingCoach.app's mark: none, a closing card, or that and a small mark throughout | None | The collector, whatever graphics the driver picked. When it can't be drawn there's still a video, without it, counted |
| Video space, largest upload | 10 GB, 2 GB | Site |
| Write commentary; assess incidents | On | Site. Off, scripts stay but videos are made without them |
| Voices: all, all but ElevenLabs', no new ones | All | Site |
| Detailed collector logs | Off | The collector logs every replay command and editing step, which Collector Logs shows |

- **The model** for commentary and for assessments is picked in AI Model Control, as for every AI feature; the page says which and links there
- **Opening it to members** is the first setting: `hasRaceDirector` is the only place that decides. AI commentary and voices keep their own Silver and Gold rule. Prices, Stripe and billing aren't involved. First: the Privacy Policy (see [Storage and privacy](#storage-and-privacy)), and a look at cost
- **A collector** gets its limits with the account's preferences, at start and about every minute, and keeps the last ones for when the site is away (`DirectorLimits.cs`). Collectors before 1.152.0 know none of them: what the site checks still holds, the mark and the 30-day limit don't. They rely on the collector's word in any case, as the video is made on the driver's own PC
- **Figures**, over 30 days: races, events, timeline space, uploads refused and failed, replays matched, videos started, made, failed and unfinished with why, their length, filming and editing time, AI calls and tokens (`"AiUsage"`), voices made, and video space. Counted in memory and written once a minute (`metrics.ts`), so a restart can lose a minute. Why something failed is the collector's or the site's code; [Troubleshooting](#troubleshooting) has them
- **Reports** (`ProductionReporter.cs`): each video of a race, once each time it's settled, tried again until taken. Test clips aren't reported

## Configuration

- Settings: see [Administration](#administration)
- Videos need `BROADCAST_VIDEO_S3_*`, which the site already has for car models. The collector sends to it directly, not from a browser, so no CORS rule. Without it, everything but uploading works
- The collector's AI Race Director tab: Record race timelines (on by default, saved as `recordRaceTimelines`), which does nothing for an account without the feature
- No new environment variables

## Measured

On a Mac (Apple silicon) with **simulated** races. A sim PC under load will differ, which the checklist measures.

| Race | Timeline | Read | Detect | Events |
| --- | --- | --- | --- | --- |
| 20 cars, 20 min | 0.5 MB | 18 ms | 33 ms | 154 |
| 40 cars, 45 min | 2.0 MB | 33 ms | 102 ms | 731 |
| 60 cars, 60 min | 3.8 MB | 59 ms | 176 ms | 1843 |
| 60 cars, 180 min | 11.1 MB | 148 ms | 327 ms | 1938 |

At most 54 MB of memory. The analysis is synchronous and one at a time, so it holds up the server for that long.

| Recorder | Timeline | Upload | CPU | Telemetry handler |
| --- | --- | --- | --- | --- |
| 20 cars, 20 min | 0.60 MB | 4.2 kbit/s | 0.008% of a core | 2.1 µs a frame |
| 40 cars, 45 min | 2.84 MB | 8.8 kbit/s | 0.012% | 3.0 µs |
| 60 cars, 60 min | 5.91 MB | 13.8 kbit/s | 0.021% | 2.5 µs |
| 60 cars, 6 h | 35.54 MB | | 0.009% | 1.7 µs |

No frame dropped. `npm run race-director:benchmark` reruns the first table.

**Coarser samples**: a 20-car simulated race sampled at 10, 3.75 (a replay at 16x) and 2 Hz gives the same 104 overtakes and the same count of every event type. The simulation is smoother than real cars, so this says only that the rules don't depend on the rate.

## Known limitations

- Thresholds were set on simulated races. Real ones will show which are wrong; the page's verdicts are there to measure it
- Contact, spins by others, and side by side are inferred, never known
- A car iRacing stops reporting (over 3 s) has unknown laps in between
- Joining a race late records from then on, and the timeline says so
- Team races follow the driver changes iRacing reports; team incidents only for the driver's team
- The collector's window has been compiled, never seen running

## Windows and iRacing checklist

An Admin account, collector 1.152.0, about two hours. Send back the copied report and `collector.log`.

1. **Recording.** AI Race Director tab: Record race timelines on. Drive a race of 20 or more cars. The tab says Recording and the samples climb; laps, overlays, beeps, radio and Live Racing behave as before. In Task Manager, note the collector's CPU with recording on and off
2. **Timeline.** Afterwards View race timelines opens the race. Compare five overtakes, two battles and every incident of yours with the replay, and mark each right or wrong
3. **Interruption.** In another race, unplug the network for a few minutes, and close and reopen the collector once. The race still arrives, with the gap marked
4. **Diagnostics.** Get out of the car, open the race's saved replay in iRacing, press Run diagnostics (about two minutes), then Copy report. This settles most of what's only documented
5. **Safety.** During a preview, get in a car (in a session, not a replay file): it must stop, and nothing more move
6. **Match.** Match replay: the offset, and cars within 25 m. Try a different race's replay: it must refuse
7. **Preview.** Preview an overtake, an incident and a battle. Is the moment on screen, the right car followed, the camera sensible, the scene loaded when it starts? Stop puts the replay back
8. **Analyze.** With a replay the collector never recorded, Analyze existing replay. Note the speed it settles on and how long it takes, then compare its timeline with the race
9. **Test clip.** In iRacing's settings turn video capture on and its microphone off, and restart iRacing. With any replay open, Film a test clip: about 5 seconds, in Videos\RacingCoach. Is it iRacing's picture and sound only, without the replay controls, with a short fade at each end? Copy the report
10. **Video.** Match a race, pick a storyboard, Make video. Does each scene start and end on its moment, are slow motion and second looks right, are there jumps, black or frozen pictures, or lost sound? Then: Stop partway and Film missing scenes; get in a car while it's being made (it must wait)
11. **Test clip again.** The report now has Read the film's sound, which commentary needs, and Slow the film down, which slow motion needs. Both should say Works
12. **Commentary.** On the website, open a saved storyboard, Write commentary, read it, Make the voices. In the collector press Refresh, pick the storyboard, tick Commentary, Make video. Are the voices clear over the engines, do the engines go down and come back smoothly, are passes called as they happen, is the engines' sound still in time with the picture? The list says how many lines are in it. Then change a line on the website, make its voice, and press Make again with the choices above: nothing should be filmed
13. **Tab.** In each language, at 100% and 150% scaling: nothing cut off or overlapping

14. **Graphics.** Make a video with Professional broadcast. Are the order, gaps, places and lap right beside the replay's own, do events show as they happen, are the cars where the map says, are names and flags right, does anything hide the racing? Then change Graphics to Telemetry analysis and press Make again with the choices above: do speed, gear and pedals move with the car? Once more with Format Vertical 9:16, looked at on a phone. Note how long each took
15. **Incident review.** On the website open one of your own incidents, Review this incident, and scrub it beside the replay: are the gap, the speeds, the order of things and your pedals right? Is anything said that isn't so? Assess this incident, and read it the same way. Then Save as a storyboard, Refresh in the collector and Make video: does the incident come at the same second on the card in every viewpoint, are both cockpits the right cars, does the map agree with the picture?
16. **Library.** Press Upload to RacingCoach beside a finished video. While it goes, close and reopen the collector, and get in a car: it must carry on, and wait. On the website, AI Race Director > Videos: play it, skip through it, rename it, download it. Share it, open the link on a phone that isn't signed in, then Stop sharing: the link must stop. Then pick Made for Discord and press Make again with the choices above: is it under 20 MB, does it still look good enough, and does Discord take it? Do the same with YouTube Shorts and open it on a phone. Delete one on the website: the file on the PC must stay
17. **Administration.** On Admin > AI Race Director set the longest video to 1 minute, the largest picture to 720p, the mark to A card at the end and a small mark, and Detailed collector logs on, and Save. Wait a minute with iRacing running, or restart the collector: a longer storyboard's Make video must be off and say why. Make a short one: is it 720 lines high, is the small mark there without hiding anything, does it end with the card? Does Collector Logs show the replay commands? Set Videos in 30 days to 1 and try to film another: it must film nothing and say so. Turn recording off: the tab must say so. Then put everything back, and check that The last 30 days on the page has the videos you made

## Troubleshooting

| Seen | Why, and what to do |
| --- | --- |
| No race on the page | The feature is off for the account, recording is off in the tab, the session wasn't a race, or it hasn't uploaded: the tab counts what's waiting |
| Failed | The page says why. Analyze again after a fix |
| Recording gap | The collector was closed, iRacing disconnected, or the PC couldn't keep up |
| Match says the cars aren't there | Another race's replay, or another split |
| Match says the clock differs | An edited replay. Use the original |
| A preview used another camera | The track has no group of that name, or iRacing didn't answer |
| Didn't start filming | Video capture is off in iRacing, or iRacing wasn't restarted after turning it on |
| The video couldn't be made | `collector.log` has Windows' reason. Windows N needs the Media Feature Pack |
| The video has no commentary, or too little | None is written until Write commentary and Make the voices are pressed for a saved storyboard; the collector says so before filming. Lines without a voice or that don't fit are left out: the website marks them. Otherwise `collector.log` says why |
| The video has no graphics | The site couldn't be reached or Windows couldn't draw them: `collector.log` says which. Make again with the choices above |
| No speed, gear or pedals | The driver's laps of that race aren't on the site, or the scene follows another car |
| An upload stopped | The list says why: no space, too large, or the site couldn't be reached. Press it again to go on where it was |
| Nothing moves | You're in the car, or no replay is open |
| Make video is off, or nothing was filmed | An Admin's limit: the tab says which |
| The mark is missing | Windows couldn't draw the pictures (`collector.log`), or a collector before 1.152.0 |

Codes in the Admin page's figures:

| Code | Means |
| --- | --- |
| `captureOff`, `captureBusy`, `captureStart` | iRacing's capture is off, already running, or didn't start |
| `captureFile`, `captureShort` | Its film can't be found or read, or ended before its scene |
| `seek`, `camera`, `speed`, `ended` | The replay didn't get there, no camera followed the car, it didn't play, or it stopped |
| `car`, `space` | A scene's car isn't in the replay, or the disk is full |
| `edit`, `cancelled` | Windows couldn't make the video, or the driver stopped it |
| `recordingOff`, `productionLimit`, `videoTooLong`, `videoTooSharp`, `videoTooLarge`, `libraryFull` | A setting above refused it |

## Next phases

All ten are built. What's left:

- The checklist's steps nobody has done yet, and putting right what they find. Detection thresholds above all: they were set on simulated races
- Before it opens beyond Admins: the Privacy Policy, iRacing's approval in writing, and a race or two's real cost
- Ideas, not promised: 1440p (another way of capturing), angles side by side, AI ordering of a storyboard's story

## iRacing's terms

Read on 2026-12-30. The owner says iRacing has since approved AI Race Director, and confirmed with them on 2026-12-31 that **their logo isn't needed**. The approval hasn't been seen in writing here; keep it on file before this is sold.

- The [Broadcast Policy](https://ir-core-sites.iracing.com/members/pdfs/20210405-iRacing_Broadcast_Policy_dated_Apr_02_2021.pdf) (April 2021) defines "TV style" production, with overlays, commentators and several cameras, as **broadcasting**, not streaming. That's what this makes. It asks for iRacing in the title, and **an approved iRacing logo in a corner throughout, replays included, at least 185 x 45 px on a 1920 x 1080 picture**. iRacing has waived the logo for us, as above
- It allows only the broadcaster's own channels, no traditional television without permission, and no coverage of races iRacing broadcasts officially
- The policy is written for broadcasts of streams. It doesn't mention software sold to make highlight videos, or paid membership features. The current Terms of Use and EULA weren't read in full. Both are questions for iRacing

## Decisions

| Decision | Why |
| --- | --- |
| Detect on the website | One implementation, better rules for old races, tested without Windows |
| Rules, not AI, for events and storyboards | Repeatable, free, and says what it's based on |
| A binary format | A 60-car hour is 6 MB with changes only |
| "Possible" event types | iRacing doesn't report contact or anyone else's incident points |
| iRacing's own capture first | Can't film anything else on the PC, and needs nothing installed |
| Windows' own editing | Nothing to bundle or license |
| Mix the sound ourselves | Windows' editing sets one volume for a whole clip; this turns the engines down smoothly, and is tested without Windows |
| An incident's angles one after another | Each at full size, with what's already filmed and tested. A split screen would need the picture composed differently |
| No opinion on racing room | iRacing gives apps no car's place across the track |
| Calibrate on car positions | A replay's clock isn't promised to be the race's |
| Upload straight to storage, in parts | A video of 2 GB would otherwise pass through the web server, and start again when the network drops |
| Links with a random address, not a public page | The driver chooses who gets it, for how long, and can stop it |
| Files for each service, no posting | Asked for. Posting would need each service's approval and the driver's account there |
| The 30-day limit gives way when the site can't be reached | A driver's evening matters more than a count |
| No retention limit by default | Nothing is deleted without someone choosing it |

## Tests

- `npm run test:race-director`: format, detector, storyboards, edits; the database part with `RACE_DIRECTOR_TEST_DATABASE_URL`
- `npm run test:collector-core`: recorder, store, uploader, filming, editing's plan and queue, uploading videos, graphics (`GRAPHICS_PREVIEW=<folder>` draws them as SVG to look at), and replay control against `FakeSim`, a stand-in with its own clock that ignores commands, answers late and loses cameras when told to
- `.github/workflows/collector-video.yml`: slow motion, the mix and whole videos with graphics on real Windows; its videos and pictures are kept a week
- `scripts/fixtures/race-graphics.json` is what both sides' graphics tests read; `UPDATE_FIXTURES=1 npm run test:race-director` makes it again
- `e2e/race-director.spec.ts`
