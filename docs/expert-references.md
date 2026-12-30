# Expert Reference Library and VRS importer

Admin > Expert References (`/admin/expert-references`): expert reference laps from Virtual Racing School (VRS), imported from a file, checked, previewed, stored privately and usable as the importing Admin's Target Lap. This is phase 1 of the plan below; phases 2–5 are described with what each still needs.

## Who can see what

- **Admins only.** The page and every route under `/api/admin/expert-references/` answer 404 to anyone else (`referenceAdmin()` in `src/lib/expertReferences/routes.ts`).
- **Expert Laps.** Make Public (`is_public`, off by default) lets signed-in members find a full lap by simulator, track and car and copy its CSV and weather into their Target Lap. This is separate from Admin visibility. Only the owner can publish, confirming redistribution permission if not already authorized. The listing and Set Target both check publication and eligibility in SQL. Make Private, archiving, losing eligibility or deleting the reference prevents new copies without removing targets already set.
- **Private by default.** A reference belongs to the Admin who imported it (`owner_user_id`). Its visibility is `private` (only them) unless they set `admins` (every Admin can view and analyze it). Only the owner can change, revalidate, archive, delete or download it. This is enforced in SQL by every read (`VISIBLE` in `store.ts`: `owner_user_id = $viewer OR visibility = 'admins'`), not just in the page.
- **Files** are in the private telemetry R2 bucket under `expert-references/u{ownerId}/{referenceId}/…` and are only ever read by the server and streamed to an allowed Admin (`GET …/[id]/files/[kind]`). No signed URL or storage credential reaches a browser.
- **Never stored or logged:** VRS passwords, cookies, session tokens or request headers. The importer takes only the response body. The URL parser keeps a URL's host, path and identifiers and never fetches it.
- **Account deletion** cascades to the owner's references, conditions and import history, and a trigger queues every stored object in `"TelemetryObjectCleanup"`, which the existing cleanup worker deletes (`telemetryCleanup.ts` knows these keys). Listed in the privacy inventory under `uploadsAsCoach`.

## Architecture

Pure modules (no I/O, tested by `scripts/expert-references.test.mjs`):

| File | Does |
|---|---|
| `gwtRpc.ts` | Parses a GWT RPC response (`//OK[...]` / `//EX[...]`) with its own JSON-like scanner: joins `"a"+"b"` string fragments, enforces size, depth and value limits. Never `eval`/`Function`. |
| `vrsProvider.ts` | Detects the format (GWT RPC text, decoded JSON, CSV), finds the telemetry datasets in it, de-duplicates them by content (never by index), keeps distinct ones, parses VRS URLs. |
| `channels.ts` | The channel registry: provider name, canonical name, kind (continuous / discrete / boolean), data type, source and normalized units, conversion (named, from this file only), validation status, description and evidence, simulators. |
| `normalize.ts` | Raw → normalized telemetry (raw values kept), lap time estimate, chart and line series. Discrete channels are never linearly interpolated. |
| `validation.ts` | The checks shown in the preview and stored as `validation.json` (required channels, coverage, monotonic distance/time, duplicates, resolution, unit cross-checks such as speed integrated over time against distance, steering range, yaw rate against heading). |
| `lapCsv.ts` | A full lap as a 60 Hz CSV in the collector's format, so it can become a Target Lap. Resampled by time; the CSV says so. |
| `features.ts` | Braking zones and corner features (brakepoint, entry/min/exit speed, peak brake, trail, throttle point, gear, steering) for the analysis tab and, later, the coaches. |
| `conditions.ts` | Weather, track and session conditions, each field nullable with its own provenance, and the comparability assessment. |
| `selection.ts` | Which reference to recommend for a lap, with reasons; never by lap time alone. |
| `providers.ts` | The provider interface and resolution presets. |
| `mapping.ts` | Track suggestions (length and location), shown, never applied. |

Server: `schema.ts` (tables, triggers, seeds), `objects.ts` (R2 or `EXPERT_REFERENCE_DEV_STORAGE_DIR`), `store.ts` (preview, import, library, analysis, edits, revalidation, Target Lap, providers, diagnostics), `routes.ts`. UI: `src/components/expertReferences/`, text in `expertReferencesText*.ts` (six languages).

### Database (`racingcoach` schema, created on first use, additive)

- `"TelemetryProviders"`: provider, enabled, decoder version, capabilities, import methods.
- `"TelemetryChannelMappings"`: the registry per provider; seeded from `channels.ts`, an Admin's validation status and notes survive reseeds.
- `"ExpertReferenceLaps"`: one row per reference: owner, provider, simulator, Car Data car, Track Data track, expert driver, source identifiers and URL, lap time (official or estimated, with its source), track length, sample count, spatial resolution, channels, object keys, SHA-256 content hash (unique per owner), validation status, visibility, permission scope and notes, redistribution status, preferred and archived flags.
- `"ExpertReferenceConditions"`: the conditions JSON for a reference (one row).
- `"ExpertReferenceImports"`: every preview and import: file, method, format, status, sample and dataset counts, warnings, error code, duration, decoder version.

Telemetry arrays are never in Postgres: they're the six objects per reference (`raw.txt`, `decoded.json`, `normalized.json`, `lap.csv.gz` when a full lap, `conditions.json`, `validation.json`).

### Import flow

1. The file is uploaded (multipart, at most 32 MB) to `POST /api/admin/expert-references/preview`, which decodes, validates and returns the preview, logging a `previewed` import row. Nothing is stored.
2. The Admin picks the dataset (when the file has distinct ones), car, track, driver and conditions, then imports (`POST /api/admin/expert-references`), which decodes again from the same file (the server never trusts the preview), checks for a duplicate by content hash (409), writes the objects, then the rows in one transaction. A failed database write deletes the objects; a failed storage write saves nothing.
3. Car and track are always the Admin's choice. Suggestions (a layout within 1.5% of a full lap's distance, or a track within 5 km of the lap's geographic reference) are only shown. A lap from the browser extension (from 0.3.0) comes with iRacing's car and track IDs, which pre-select the car and track when they're known (see Car and track from VRS); the Admin can still change them.

### Car and track from VRS

- **Where the IDs are**: VRS's lap key (Driver / Platform / CarTrack / Session / Lap) carries the car and track in its CarTrack key's id, a GWT long that is iRacing's car ID × 2^32 + its track ID (seen 2026-12-11: `JwAAAGy` = 670014898610 = 156 · 2^32 + 434, the Car ID and Track ID VRS's session page shows for Watkins Glen). The extension sends it as `meta.carTrack`; `vrsCarTrackIds` in `iracingIdRules.ts` (pure) decodes it.
- **Matching** (`racingcoach."IRacingIds"`, `iracingIds.ts`; no user, `NON_PERSONAL_TABLES`): one row per kind and iRacing ID with the car folder or track key collectors saw beside it in session info (`DriverInfo.Drivers[].CarID`/`CarPath`, `WeekendInfo.TrackID`/`TrackName`, sent with live updates from collector 1.125.0 as the field drivers' `carId` and the update's `trackId`), and the Car Data car or Track Data track an Admin picked for that ID in an import (saved with every import that has the IDs, and wins). `resolveCar` / `resolveTrack` match exactly: the Admin's pick, else the one Car Data car whose name `carPathForName` gives that folder, or the Track Data track with that key; never a similar name. The catalog route sends the rows; the page says what it filled in, or which one isn't known yet (picking it once fills it in next time). The IDs are also kept in the reference's `source_identifiers`.

### The setup from VRS

- **Where it is**: each `getLaps` Lap carries a CarSetup key whose name is the setup file's SHA-1 (`VrsLap.setupKey`; not every lap has one). `DataStoreService.getCarSetups(Key<Session>)` (seen 2026-12-11, the session page's own call, exactly `getLaps`'s request with the method's name changed) answers an ArrayList of `CarSetups.CarSetup`: an int (1 in the one capture; meaning unknown, not used), the SHA-1, the file name as saved (e.g. `fixed.sto`), the Session's key, the setup as iRacing's session info `CarSetup` YAML, and when VRS stored it.
- **Import** (extension 0.3.0): the hook builds `getCarSetups` itself from the captured request (`sessionRequest`, which builds only `getLaps` or `getCarSetups`) after `getLaps`; one request, never retried, optional. `setupFromVrs` in `vrsLaps.ts` (pure) picks the setup whose SHA-1 is the expert lap's CarSetup key, else the session's only setup, never one of several; anything that isn't iRacing's `CarSetup:` YAML (64 KB at most) is refused. The form says which setup came, and imports send it as `meta.setup`; the server checks it again (`cleanSetup`: `setupYaml.ts` must read at least one value) and keeps it in `"ExpertReferenceConditions"` (`setup_name`, `setup_sha1`, `setup_values`; not on the laps table, so listing references never reads the values). The Analysis tab shows it by garage tab and box, exactly as written, in-car adjustments and readings marked (`referenceAnalysis`' `setup`).
- **Setup type**: a setup named exactly `fixed.sto` (any case) pre-fills the import form's Setup type as Fixed (`setupTypeFromVrsSetup`, `withVrsSetupType` in `vrsLaps.ts`, source `lapSpecific` with the name as its note), at the owner's request, as VRS gives no session flag for it; the Admin can still change it. Any other name leaves it empty. This is the only place a setup's name decides it: the live features still use the session's `IsFixedSetup`.
- **Not used yet** by the Setup Engineer or the Setups page.

## What the supplied files show (verified)

Checked against `vrs-expert-high-resolution.txt` (kept outside the repository; set `EXPERT_REFERENCE_FIXTURE` to its path to run the fixture tests):

- The response is `//OK[1,["<escaped JSON>"],0,7]`: protocol version 7, the JSON split into `"…"+"…"` fragments.
- Datasets `0` and `1` hold identical telemetry and are merged; a different second dataset is kept as its own choice.
- 4,000 samples, 19 populated channels, about 5,406 m of distance and 104.512 s of time.
- `Speed` is m/s (integrated over `time` it gives `offset` within 0.5%).
- `offsetYds` is `offset` × 3.28084: **feet, despite its name**.
- `SteeringWheelAngle` is radians, positive to the left (iRacing's convention).
- `YawRate` is rad/s: integrated, it matches the change of heading of `x`/`y`.
- `Lat`/`Lon`, when present, are degree offsets from a geographic reference (`geoDataRef`) in the response.
- The samples are evenly spaced by distance: VRS resamples the lap by distance, so these are provider-resampled values, not the simulator's 60 Hz samples, and are labelled so.

## Not verified yet

| Channel | Assumed | Status |
|---|---|---|
| Throttle, Brake | 0–1 | Observed (range only) |
| gear | whole gears, 0 neutral, −1 reverse | Observed |
| Clutch | 0–1, which end is engaged unknown | Unverified |
| LFslip, RFslip, LRslip, RRslip, FrontTiresSlip, RearTiresSlip | VRS's own slip measure, units unknown | Unverified |
| CarBalance | VRS's own balance measure, sign unknown | Unverified |
| SignedDistance, TurnRadius, BrakeABSactive, HandbrakeRaw | requested by VRS, not populated in the samples | Unverified |

Unverified channels are stored and charted (labelled "unverified units") but not used to judge handling. Mark one Validated in Provider Settings only once it's been checked against known data.

Other assumptions:

- The serialization policy identifier (`A4D700CC…`) is not hardcoded anywhere; it isn't needed to read a response.
- Which datastore key in a URL is the driver, platform, car/track, session or lap is not known; identifiers are stored as found, for provenance.
- The request's `start|end|samples` triplet (`0|2147483647|4000`) is used by the browser extension only, from the Admin's own VRS page; RacingCoach's server never sends requests to VRS.
- A partial lap (the `1767|2149|200` kind of response) can be stored and analysed, but can't be a Target Lap.

## Weather and session conditions (phase 2: done for the extension)

Found on 2026-12-10 in the Driving Analyzer's session page: `DataStoreService.getLaps(Key<Session>)` answers an `ArrayList` of every `Lap` of the session, each with its own `WeatherInfo` and `Lap$TiresData`. The telemetry response itself has no weather. `src/lib/expertReferences/vrsLaps.ts` (pure, no `eval`) reads GWT RPC's object form: the payload backwards, a type index then the fields in the order GWT writes them (by field name), negative numbers for objects read before, 0 for null. The whole answer must be read to its end, or the layout is refused, so a field VRS adds later leaves the conditions empty rather than wrong.

Checked against a Watkins Glen session and the values VRS's session page shows for it (Start date & time 2026-06-20 3:15 pm, Air temperature 83.00 °F, Humidity 63 %, Clouds PARTLY_CLOUDY, Fog 0 %, Wind 7.0 mph from W):

| Where | Field | Read as |
|---|---|---|
| `WeatherInfo` (the same on every lap: the session's settings) | air temperature (°C), CloudCover (enum; ordinal 1 = PARTLY_CLOUDY, the only one seen), fog (0-1), humidity (0-1), the simulated start date and time (`java.util.Date`, shown by VRS as stored, without a time zone), track temperature (°C), wind direction (radians, 4.712 = W), wind speed (m/s) | `sessionLevel`: `airTempC` and `trackTempC` only when the lap has none, `humidityPct`, `sky`, `windDirectionDeg`, `windSpeedMs`, `simulatedDate`, `simulatedTimeOfDay` |
| `WeatherInfo`, not identified | a Boolean (false), and three objects (null) | not used |
| `Lap` (changes slightly lap to lap) | air and track temperature (°C), fuel at the lap's start (L; falls about 3.15 L a lap), lap time, sector times, the lap's ID (the telemetry request's Lap key) | `lapSpecific`: `airTempC`, `trackTempC`, `fuelLiters` |
| `Lap$TiresData` | four `TireData`: two pressures (kPa; the first is the setup's starting pressure), three tread temperatures, three wear values | decoded, not used yet |

A lap with no `WeatherInfo` (an out lap) gets nothing. Not in `getLaps`: the session page's Track state (usage). VRS's sessions are recorded at 50 %, so every VRS lap gets `trackUsagePct` 50 as `telemetryPlanDefault` (`vrsDefaultConditions`, the site owner's rule, 2026-12-10), even when `getLaps` couldn't be read; `rubberState`, wetness, standing water and tires stay for the Admin to enter. Fog has no condition field yet. Car ID and Track ID on the same panel are iRacing's (156, 434).

How it's used: the VRS Importer extension asks `getLaps` for the expert lap's session beside the telemetry (Browser-assisted import below), and the import form fills in that lap's conditions, each with its source, for the Admin to check before Import. A dropped file still has its conditions entered by hand. Tests: `npm run test:expert-references` builds a getLaps answer in VRS's shape; `EXPERT_REFERENCE_LAPS_FIXTURE=<a saved getLaps response> EXPERT_REFERENCE_LAPS_ID=<lap ID>` also checks a real one (never committed).

## Browser-assisted import (phase 3: done)

VRS approved this for the site owner's use. The Manifest V3 Chrome extension is in `browser-extension/vrs-importer/` (install, use and its parts in its `README.md`; loaded unpacked, not in the Chrome Web Store, not part of the website's build).

1. The Admin opens the expert lap in their own signed-in Driving Analyzer. The extension's page hook (`vrs-hook.js`, Chrome's MAIN world, `https://app.vrs.racing/*` only; the Driving Analyzer is `https://app.vrs.racing/#/DrivingAnalyzer/…`) notices the page's own `getTelemetryJsonString` request and VRS's answer; from a whole-lap answer it reads the lap's length (the last `offset` value).
2. The popup shows the lap and the resolution presets (the same as `providers.ts`: `ceil(length / spacing) + 1`, at most `MAX_REQUESTED_SAMPLES`), or a custom count.
3. **Import to RacingCoach** sends the page's own request once more, from the page, with only its last three integers changed to `0|2147483647|<samples>` (the hook refuses any other body), so VRS's sign-in, limits and refusals apply as always. Then `getLaps` for the same session (from 0.2.0; VRS approved it on 2026-12-10), which the hook builds itself from the request it saw (`sessionRequest` in `vrs-hook.js`: the session page's own payload shape, the same module, strong name and key types; in the hook itself, as Chrome injects a file once per page, so a file listed for both worlds runs in only one), never from a message; then (0.3.0) `getCarSetups` the same way (see The setup from VRS). Three requests per press, never retried; when `getLaps` fails, the lap is imported without conditions, and when `getCarSetups` fails, without its setup.
4. The background worker holds the answers (the lap's, and `getLaps`'s with the lap's ID) for up to 10 minutes (in memory and Chrome's session storage, never on disk) and opens `/admin/expert-references?tab=import&vrsImport=<id>`. The extension's content script there hands it to the page once by `window.postMessage`, which the page takes only from its own window and origin.
5. The page previews it exactly like a dropped file, as `method: browserExtension` with the requested sample count, so Import History and Diagnostics show requested against returned samples, and fills in the lap's conditions from `getLaps` (`conditionsFromVrsLaps`), saying so, or that they couldn't be read. The Admin picks the car and track, checks the conditions and imports as before.

What never happens: the extension has no `cookies` permission and touches no cookie, keeps only GWT's three request headers (in the VRS page), and makes no request to RacingCoach; the lap reaches RacingCoach only through the Admin's own signed-in page. No new server routes, tables or keys.

Seen on 2026-12-10: the request is `getTelemetryJsonString(Key, Key, int, int, int, Set<String>)`, the ints `start|end|count` followed by the Set of channels asked for, so the extension finds them from the request's declared parameter types rather than at the end. If VRS's request changes shape, the popup says it doesn't recognise it and nothing is sent; a saved request payload (Network > Payload, no cookies or headers) is what's needed to adjust `vrs-rpc.js`.
## Coaching integration (phase 4)

**Use as my Target Lap** (a full lap only) replaces the Admin's own Target Lap with the reference's 60 Hz CSV, so Debrief Coach, the collector's Target Telemetry, Steering overlays and brake beeps use it with no other change.

### Lap Compare (done)

For Admins only (`expertReferences={isAdmin(user.role)}` from `src/app/racing/page.tsx` through `CoachingAnalysis`), Lap Compare has an **Expert reference** box under the Target uploader (`src/components/expertReferences/LapCompareReference.tsx`).

- **Picking**: the references the Admin may see that are full laps with a 60 Hz CSV, not archived or invalid. When the Compare lap is loaded and a reference has exactly its car (iRacing car path, else the exact name) and its track layout (Track Data key), `selection.ts` ranks them for that lap: same simulator, car and layout first, then the surface, track temperature, compound, setup type, build and the reference's quality, never the lap time. The recommended one is offered with its reasons; the list's other references stay pickable, each labelled with why it doesn't fit (other car, other track). A pick always wins.
- **Loading**: the picked reference's CSV comes from the Admin-only files route (`/api/admin/expert-references/[id]/files/csv`) and becomes the Target `LapFile` (`expertReferenceId` set), named by Track Data's track so Lap Compare's track matching, focus areas, tables, charts, maps and 3D view work on it unchanged. Replacing or removing the Target lap leaves the reference.
- **Conditions panel** (`ReferenceConditionsPanel`, `ConditionsComparison.tsx`): the reference's conditions against the Compare lap's, which only laps the collector uploaded have (`conditionsFromRecordedLap` in `conditions.ts`: iRacing's track and air temperature, humidity, wind, precipitation, track usage as the rubber state, compound type; its 0-7 wetness decides only the surface, never a wetness percentage). A comparability badge (Highly comparable / Moderately comparable / Significantly different / Insufficient conditions data) and the measured differences in the viewer's units; no lap time correction. A different car is warned about.
- **AI Lap Summary**: with Provide summary, the page sends the reference's id and the Compare lap's recorded conditions (`expertReference` in `/api/lap-summary`'s body). For an Admin the route reads the reference with its owner and sharing checks (`expertReferenceContext` in `lapCompareSummary.ts`; the reference's conditions never come from the browser, and one they may not see gives no context) and gives `summarizeLapComparison` the comparability and `conditionDifferenceFacts`: numbers and fixed choices only, free text never quoted. `EXPERT_REFERENCE_RULE` tells the coach the Target is an expert reference, and that a moderate or major difference may be mentioned once as something that may contribute, never as the cause, never as a correction; with insufficient data it says nothing about conditions.

### AI Race Engineer (done)

For an Admin driver on Driver Radio, the Race Engineer (`src/lib/raceEngineer.ts`) gets a `get_expert_reference` tool alongside the Debrief Coach's tools, once the session has laps measured in Track Data's focus areas.

- **Choosing** (`engineerExpertReference` in `engineerReference.ts`): the references the Admin may see (`listReferences`, its SQL visibility rule) that are full laps with a 60 Hz CSV, of the live simulator, exactly the live car (the driver's iRacing car path from the field, else the exact name) and exactly the live track layout (Track Data key). They're ranked by `selection.ts` for the live conditions (the collector's live weather, through `conditionsFromRecordedLap`): the preferred reference first, then surface, track temperature, compound, setup type, build and quality; never the lap time. Nothing matching, no reference.
- **Measuring**: the reference's CSV, read again through `readReferenceFile`'s visibility check, goes through `measureDebriefSession` with the track's focus areas, exactly as the driver's uploaded laps do, so the numbers are like for like. Kept in server memory for 30 minutes per reference, content and focus areas, so a race's radio calls don't each fetch it from storage. The radio route waits at most 4 s for it (the first fetch), then answers without it.
- **What the AI gets** (`engineerComparison.ts`, pure): per focus area, the driver's best run and average against the expert's time, and the best run's brakepoint and throttle pickup relative to the expert's (never a place on the track), peak brake, trail braking, minimum and exit speed, most steering and the gear at the slowest point; the biggest loss first, or one area or turn asked for. Then why the reference was chosen and how its conditions compare with the driver's now (`compareConditions`, `conditionDifferenceFacts`; none listed when they can't be compared). Never the samples.
- **Rule** (`EXPERT_REFERENCE_ENGINEER_RULE`): call it when the driver asks how they compare with the expert, where they lose time to them, or for technique help; say what differs with the numbers, then one thing to try; keep what the telemetry shows apart from causes, a condition difference only "may contribute"; never adjust a lap time; never name the expert unless asked. The answer goes through the engineer's existing track position and language checks (the expert's name counts as a name).
- **Not given**: reference channels the driver's laps don't have (tire slip, car balance, yaw rate): there is nothing of the driver's to compare them with, and they're unverified (see Channels). Questions the Race Engineer hands to the Race Strategist don't get the reference; the Setup Engineer's do (below).

### AI Setup Engineer (done)

When the Race Engineer hands a setup or handling question to the Setup Engineer (`src/lib/setupEngineer.ts`), the radio route passes it the reference the Race Engineer already chose and the session's laps it already measured, so there's no second fetch and the same Admin-only rule applies. The Setup Engineer gets them as facts, not a tool, as it answers in two or three spoken sentences without tools.

- **The question** (`readAreaForSetup`, `expertSetupFacts` in `engineerComparison.ts`, pure): is the problem the driving or the car? Per focus area, the driver's best run against the expert's, from the same like-for-like comparison:
  - **Technique signals**: brakepoint 15 ft or more away, peak brake 10 points or more apart, trail braking 0.3 s or more apart, throttle pickup 20 ft or more away (`SETUP_SIGNAL_THRESHOLDS`).
  - **Balance signals**: at least 5° and 10% more steering lock for the same or less minimum speed (consistent with understeer, or a tighter line), or as much less for the same or more speed (consistent with more rotation, or a wider line).
  - **Reading**: technique signals only, look at the driving first; balance signals only (the pedal work matches), the car's balance is the likelier place to look; both, the telemetry can't tell; neither, they match.
- **What the AI gets**: the reference's conditions against the driver's now; the expert's setup type against the driver's, or that it isn't known (the live session's fixed or open type is now part of the live conditions too, so selection prefers a reference of the same type); and up to four areas where the driver's best run loses 0.05 s or more, biggest first, each with what differs and what it points at. It's always told a different line is possible (live laps have no track positions) and that the slip and balance channels aren't used. Never the expert's name, never a place on the track.
- **Rule** (`EXPERT_REFERENCE_SETUP_RULE`): judge driving or car before suggesting a change; where the driving differs, the driving change first, and a setup change may not be needed; where it can't tell, say so; never call the expert's setup better or say to copy it (its values aren't known); a difference in conditions only "may contribute". Everything else is the Setup Engineer's as before: the Rotation Model's understeer and oversteer, the knowledge base, the fixed-setup rules and the setup answer guard.
- **Limits**: steering lock against minimum speed is a weak signal without positions or the expert's line. The Rotation Model can't run on the reference: it needs channels VRS doesn't give (lateral acceleration, the car's velocities). The Setups page's workbench doesn't use references yet.

### Target Telemetry overlay (done)

An Admin can have the collector's live target come from the expert reference of exactly what they're driving, instead of their Target Lap, without setting it as their Target Lap. The Reference Library tab's **Live target** switch turns it on, each Admin for themselves (`"ExpertReferenceSettings".live_target`, off by default, deleted with the account; `GET`/`PUT /api/admin/expert-references/live-target`, Admins only, 404 otherwise).

- **Where it applies**: the three collector routes the live target comes from, `GET /api/collector/track` (the overlay's Brake Point, Brake Pressure, throttle pickup and Max Wheel° targets), `GET /api/collector/brake-beeps` and `GET /api/collector/target-lap` (the Target Telemetry and Steering windows' traces and gear changes, and Brake Practice). Each now asks `collectorLiveTarget` (`src/lib/expertReferences/liveTarget.ts`) for its lap and answers `targetSource`, `targetLap` or `expertReference`. Nothing else changes: the routes measure the reference's CSV exactly as they measure a Target Lap. Debrief Coach, Lap Compare, the In-Car AI Coach's focus area targets and the website's track names still use the Target Lap.
- **Which reference**: the one the engineers pick (`pickLiveReference` in `engineerReference.ts`, shared): visible to the Admin (`listReferences`), a full lap with a 60 Hz CSV, exactly the live simulator, car and Track Data layout, ranked for the live conditions (the preferred reference first; never the lap time). To pin one, mark it preferred.
- **The car**: collectors from 1.122.0 send `car`, `carPath` and `sim` with these three requests (`TrackKeys.CarParam` in `RacingCoachApi.cs`, set from session info), so the reference is known as soon as the track loads. Older collectors fall back to the live update, which only exists once Live Racing has heard from the collector; until then, the Target Lap.
- **Alignment** (`liveTargetRules.ts`, pure): every target is placed by LapDistPct alone, so a reference is refused, and the Target Lap used, when it's archived, invalid or not a full lap, when Track Data has no length for the layout, or when the length it was imported with or its lap's distance is more than 1% from Track Data's length now (`LIVE_TARGET_LENGTH_TOLERANCE`). The reason is logged.
- **Downloads**: the collector fetches a target once per track (and on Target); the brake beeps every 2 minutes. The server keeps each reference's CSV in memory for 30 minutes (4 at most), and reads its visibility again every time. Any failure means the Target Lap, never no target.
- **Limits**: the reference's start/finish line is VRS's distance 0; nothing checks it against iRacing's other than the lengths, as VRS laps have no iRacing positions to compare. Its file name says it's the expert's lap; the collector's window has no separate label for it yet.

### In-Car AI Coach (done)

Two parts, both for Admin drivers only.

- **Debrief Coach** (`readDebriefKnowledge` in `src/lib/debriefKnowledge.ts`, Admins only): the same tool for a debrief of recorded laps, picked for the newest lap's car, car folder, track key, simulator and recorded conditions, waiting at most 6 s; dropped files have no reference. `EXPERT_REFERENCE_DEBRIEF_RULE`: the driver's own brakepoint verdicts still decide, and the expert's name is never given to the model.
- **Lap callouts** (`inCarCoachCallouts` in `src/lib/inCarCoach.ts`): the callouts agent gets `get_expert_reference`, the Race Engineer's tool, alongside the Debrief Coach tools once the session has measured laps. The reference is the one the engineers pick, for the session's newest lap's car, car folder, Track Data key and simulator (`sessionExpertReference` in `engineerReference.ts`, with the live conditions when the driver is live). The route waits at most 4 s for it (the first fetch of its lap in a session), then coaches that lap without it.
- **Rule** (`EXPERT_REFERENCE_CALLOUT_RULE` in `engineerComparison.ts`): call it once, after the Debrief Coach tools; use it to choose or sharpen a callout when it agrees with the driver's own laps, or when they show nothing clear; one change and one number; call it "the reference lap", never name the expert; never say a condition caused anything or adjust a time for conditions; prefer the driver's own laps when the conditions are significantly different. The brakepoint verdicts, cold-tire rule, line-advice, track position, language and repeat checks apply as before, and a callout that names the expert anyway (whole name, or a part of 4 letters or more: `namesExpert`) is dropped for the spare.
- **Focus area targets** (`measureCollectorSession` in `collectorSession.ts`, now given the driver's role): for an Admin with Live target on, the areas' brakepoint, brake pressure and throttle targets come from the same lap as the overlay's (`collectorLiveTarget`), so the coach's brakepoint verdicts and the overlay agree; otherwise the Target Lap, as before. This applies to the Race Engineer's measured laps too, as the radio route shares the function. The lap rows now carry `carKey` (iRacing's car folder) and `simulator` for it (`readCollectorLapsByClientId`).
- **Not given**: the rule plan (`inCarCoachPlan`), which turns the driver's instructions into rules, knows nothing of references.

### Still to do

The Setup Engineer's use of the reference's slip and balance channels, once verified; the Setups page's workbench; Multi-Lap Analysis on the website.

## Operations

- **Storage**: the telemetry bucket (`TELEMETRY_S3_*`). Locally, `EXPERT_REFERENCE_DEV_STORAGE_DIR` (a folder) stands in; never on the live server. Without either, imports answer `storageNotConfigured` and previews still work.
- **Diagnostics tab**: storage and database status, decoder versions, counts, and each recent import's response size, sample counts, channels, duplicates, unit checks and error.
- **Revalidate** re-reads the stored raw response with the current decoder and validator, so a decoder fix applies to old imports.
- **Tests**: `npm run test:expert-references` (pure; then the database tests with `EXPERT_REFERENCES_TEST_DATABASE_URL`, a local Postgres the tests empty).
- **Private fixtures**: the VRS files are never committed (`/vrs-*.txt` is git-ignored). The tests build small synthetic responses instead.

## Limitations

- VRS's response format can change without notice; a change shows up as `malformed` or `noTelemetry` in Import History, and the raw response is kept so it can be revalidated after a fix.
- Lap times are estimated from the time channel extended to the line unless an official time is entered.
- Positions are placed on the earth only from the provider's Lat/Lon, or by fitting `x`/`y` to the track's outline (full laps, rejected above 10 m rms).
- iRacing is the only simulator mapped for VRS.
