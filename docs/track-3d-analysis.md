# 3D Track Analysis

Lap Compare's satellite-based 3D view of both laps: CesiumJS in the browser, Esri World Imagery through the site's own tile proxy, optional Cesium World Terrain and (later) Google Photorealistic 3D Tiles. Built in phases behind a feature flag (`canUseTrack3dAnalysis` in `src/lib/roles.ts`: Admins only until phase 7 sets access per membership level).

Lap Compare's existing 3D view (`TrackLineMap3D`, deck.gl, per focus area) is unchanged. This section is the whole lap on the earth; the two may share more later (cars, playback), not replace each other.

## Status

| Phase | What | Status |
|---|---|---|
| 1 | Review, CesiumJS, Esri imagery, optional terrain, both laps' lines, outline, basic camera | **Done** (this document's Phase 1) |
| 2 | Track Map Manager, `TrackMapConfigurations`, verification, calibration tools | **Done** (below) |
| 3 | Telemetry walls, dual-line comparison, hover/click | **Done** (below) |
| 4 | GLB cars, playback (elapsed time and track distance), camera modes | **Done** (below) |
| 5 | Synchronized charts, elevation profile and gradient, corners | **Done** (below) |
| 6 | AI Race Engineer "Show on 3D Map" | **Done** (below) |
| 7 | 3D Map Services Admin, per-tier access, usage and cost, Google tiles | Not started |

## What phase 1 does

- **Section**: under Lap Compare's focus area table, for Admins, after Analyze Laps. Nothing heavy loads until **Open 3D view**: then the page loads CesiumJS (`/cesium/<version>/Cesium.js`, copied from the npm package by `scripts/copyCesium.mjs` at `predev`/`prebuild`, never bundled by Next.js), asks `GET /api/track3d/config` what it may use, and fetches imagery and terrain.
- **Modes**: 2D Satellite, 3D Satellite (the default), Engineering (dark ground, no imagery, the laps' own altitude). Photorealistic 3D is shown disabled.
- **Lines**: the Target lap blue and the Compare lap red, as everywhere in Lap Compare (`BASE_LAP_COLOR`, `COMPARE_LAP_COLOR`), from each lap file's own Lat/Lon/Alt (`lapLine3D`, `src/lib/track3d/geometry.ts`), downsampled for drawing only: a point every 3 m and at every pedal or gear change, at most 4000 per line. The lap's own samples are never moved or changed. The picked focus area's stretch is drawn wider with a white edge. Track Data's outline (`/api/live/outline`) is drawn dashed when the track has one.
- **Heights**: one reference for both laps (the lowest altitude of either), times Elevation ×1-3, which only changes the drawing. With terrain, that reference is put on the ground by the median of terrain minus the laps' altitude along the lines (`groundOffset`), so a few bad terrain cells don't lift or sink the track; where a line still dips under the coarse terrain it stays visible, fainter (`depthFailMaterial`).
- **Camera**: Whole track, Overhead, Focus area (from behind, looking the way the cars drive through it; a newly picked area is framed); Cesium's own mouse controls for free look. A mode change never resets the camera except between 2D and 3D, which morphs the scene.
- **Panel**: track, both lap times, the difference (Compare minus Target, negative is time gained), the focus area and where the heights come from. Collapsible. Fullscreen and S/M/L heights.
- **Fallbacks**: no WebGL, no track positions in either lap (with what gives them), one lap without positions, no imagery, no terrain, terrain failing, CesiumJS failing to load: each said in the user's language (`track3d` in the dictionaries).
- **Resources**: Cesium's `requestRenderMode` (no GPU use while still), one viewer for the section's life, `viewer.destroy()` on unmount (checked: no canvas is left after leaving the tab).

## What phase 2 does: the Track Map Manager

Admin > Track Map Manager (`/admin/track-maps`, `src/components/track3d/TrackMapManager.tsx`; Admins only, 404 otherwise) lines each Track Data track up with the imagery, per simulator.

- **What a calibration is** (`src/lib/track3d/calibration.ts`, pure): a display transform, a 2D similarity in the local East-North-Up plane of an origin (WGS84 through ECEF, exact at any latitude): rotate (clockwise) and optionally scale about the origin, move east/north, plus an altitude offset. Rigid unless an Admin ticks Allow scale (0.95-1.05), as a scale changes the drawn length. Limits: 500 m offset, 200 m altitude (`transformInBounds`): it corrects imagery, never moves a track. It's applied to the drawn copy of the outline and lines (`calibratedLine`); no lap, and no figure measured from one, ever changes.
- **One transform per simulator track**: iRacing laps carry WGS84; ACC and AC laps are placed by `"SimulatorTracks".world_alignment` (the coordinate axes, mirror, turn and move, `worldAlignment.ts`), which is fitted to the iRacing outline. The calibration is only the last step onto the imagery, so ACC and AC use iRacing's calibration until they have their own (`trackMapForLaps`).
- **Editing**: the outline (yellow) over Esri imagery in 2D Satellite (or 3D / Engineering); tools Navigate, Move (drag the outline), Rotate (drag round it) and Add points (click a recognizable place on the outline, then the same place in the imagery: a control point). Nudge buttons and number boxes for east, north, rotation and altitude (steps 0.1/0.5/2 m). Fit to points is the least-squares best fit (Umeyama's closed form). Each point's residual is drawn (green ≤ 1 m, amber ≤ 2 m, red above) and listed, with the RMS and largest error.
- **Verification**: at least 3 points (`MIN_CALIBRATION_POINTS`) spread round the circuit (spanning 40% of its extent and not on one line, `pointsSpread`), RMS ≤ 2 m and every point ≤ 4 m (`VERIFY_MAX_RMS_M`, `VERIFY_MAX_ERROR_M`). The server works these out from the saved points itself (`trackMapStore.ts`), never from the browser's figures.
- **Statuses** (`trackMapStatus`): Not Configured (no row), Calibration Required, Calibrated (meets the tolerances, not yet verified), Verified, Enabled (verified and switched on), Disabled (switched off by an Admin). A change to the transform or points is a new calibration version and loses its verification and enabling; the camera and provider settings don't.
- **Precise lines** (`preciseLinesAllowed`): Admins always (the panel shows the track's alignment status and RMS); anyone else only on a verified and enabled track, otherwise the labelled approximate visualization: each sample placed on the (calibrated) centerline by lap position, dashed (`approximateLine`). A lap without positions is drawn that way for everyone, instead of not at all.
- **Also per track**: the default camera (Use current view: heading, pitch and range, used by Whole track), imagery (Esri or none) and terrain (Cesium World Terrain or none), and a recorded lap drawn over the imagery with the calibration (the 15 latest clean laps of that track and simulator with positions).
- **Storage**: `racingcoach."TrackMapConfigurations"` (`trackMapSchema.ts`, run by `ensureUserSchema`, additive only): one row per track (a Track Data layout) and simulator: center, origin, offset, rotation, scale, altitude offset, coordinate source, control points (JSONB), default camera, providers, RMS and largest error, calibration version, revision (stale-write check, 409), verified/enabled (a CHECK refuses enabled without verified), who last changed and verified it (`ON DELETE SET NULL`; the privacy inventory's `uploadsAsCoach`). Deleted with its track.
- **Routes**: `GET /api/admin/track-maps`, `GET`/`PUT /api/admin/track-maps/[trackId]` (`action` save, verify, unverify, enable, disable), Admins only; `GET /api/track3d/config?trackKey=&simulator=` adds the track's `trackMap` and `precise`.
- **Field names**: the specification's `LayoutId` is the track itself (Track Data rows are layouts), `CoordinateAxisConfiguration` is `coordinate_source` (`wgs84`, or `simulatorWorldAlignment` pointing at the existing fit), and `DefaultCameraAltitude` is the camera's range from the track's middle.

## What phase 3 does: telemetry walls and line comparison

Still Admins only. Under the map toolbar, a Telemetry row picks what the walls show, with Telemetry walls on or off and a Display panel.

- **Walls** (`src/lib/track3d/telemetryWalls.ts`, pure; drawn by `Track3DViewer` as one Cesium `Primitive` of `WallGeometry` pieces per wall, a piece per run of one color, `PerInstanceColorAppearance`, translucent): each stands on a lap's drawn line, and each drawn point's height and color come from that lap's own recorded sample at the point (`LapPoint3D.index`), never an interpolation between laps. The line's simplification already keeps every pedal and gear change, so braking and throttle transitions survive. With terrain, each wall's foot is lifted to the terrain sampled under its points (plus 0.3 m) where the ground is higher, so it never sinks into it.
- **Modes** (`WALL_MODES`): Pedals (green throttle, red brake, height 0-100%), Throttle, Brake, Speed (height and a cool-to-hot gradient), Time delta (on the Compare lap: green gaining, red losing, height the rate in s per 100 m, scaled to the 90th percentile; delta is Compare minus Target at the same lap position), Steering angle (height; violet left, amber right), Gear (a low band colored by gear), RPM, ABS (amber where `ABSActive`), Front and Rear slip and Car balance (Lap Compare's own estimates for a typical GT3, `lapChannels.ts`; blue understeer, red oversteer), Longitudinal G (green accelerating, red braking; `LongAccel` is negative under braking, checked on real laps), Lateral G (violet left, amber right; `LatAccel` is positive to the left, as `YawRate`), Elevation (height above the lowest point, colored by the gradient worked out from the lap's own Alt and positions over ±15 m). **Traction control is never available**: no simulator's lap files have it. A mode no shown lap has is listed "(not available)" with the reason (`modeAvailability`); a lap missing it gets no wall and a note.
- **Scales**: both laps share one per mode (`sharedScale`): 0-100% for pedals and ABS, the range of both laps for speed, RPM and elevation, and 0 to the 99th percentile of the magnitude for signed channels, so one spike doesn't flatten the rest. The legend gives the scale in the user's units.
- **Display** (`TelemetryWallControls.tsx`, kept for the page's life, nothing stored in the browser): wall height (m at 100%), wall opacity, line thickness and opacity, color intensity, smoothing (a centered average of ±0.05-0.5 s; never gear or ABS), vertical offset, and show Target / Compare / walls / corner labels / reference points. Track boundaries (Track Data has no track edges) are shown disabled with the reason. They change only the drawing.
- **Line comparison**: corner labels (each focus area's name at its middle); reference points (`referencePoints`: each lap's brakepoint B, turn-in T, apex A and throttle pickup P in every focus area, from Lap Compare's own `lapEvents.ts`, in the lap's color). Colors stay the site's (Target blue, Compare red) rather than the specification's cyan and amber, as the specification says to keep established conventions.
- **Hover** (`TrackHoverTooltip.tsx`): the viewer finds the drawn point nearest the pointer on screen, on a line or a wall's top (within 14 px), and the tooltip gives that lap's driver, lap time, lap distance, elapsed time, speed, throttle, brake, steering, gear, RPM, delta, elevation, gradient and focus area, each as recorded (— when the lap has none), and the line separation in the user's units (`lateralOffset`: signed distance from the Target line, left positive, only between two precise lines). A marker shows the same place on both laps.
- **Click**: picks the place: a yellow marker on both lines, and Lap Compare opens that focus area's charts with the crosshair locked there (`cursorRequest` through `PedalTraces` to `TelemetryCursor`). A place outside every focus area is said so. Phase 5's own charts, under the view, move with it both ways.

## What phase 4 does: cars, playback and cameras

Still Admins only. Under the Telemetry row, a playback bar drives both cars, with the camera mode beside it and a Camera & cars panel.

- **One clock** (`src/lib/track3d/playback.ts`, pure; `usePlayback.ts`, `PlaybackControls.tsx`): seconds on the reference lap's timeline (the Target lap, or the Compare lap when the Target lap has no line). Play/pause, restart, previous/next corner (the focus areas, by when the reference lap reached their start), step back/forward 0.1 s, a scrubber, loop the lap, loop one corner (an area over the start/finish line runs from its start to the end of the lap), and 0.25×-8×. The readouts are the reference lap's elapsed time, lap distance (Track Data's length) and progress, and the gap between the cars.
- **Elapsed time sync**: both laps from their own first sample together, each at the clock's time into its own lap: the gap is lap distance (+ Compare ahead). A lap that ends first waits at its end, marked finished.
- **Track distance sync** (the default): the clock gives the reference lap's lap position, and each car is put where its own lap was at that position, by its own unwrapped LapDistPct (`timeAtPct`), never the sample index or the distance driven (a wider line drives further to the same place): the gap is time (+ Compare behind). The start/finish line is handled by the unwrapped positions (a lap starting just before the line counts from below 0, `unwrapInto`); in the pit lane the cars are matched by iRacing's own lap position there; a lap that doesn't reach the position (incomplete) is held at its nearer end, faded, and the page says so.
- **Cars** (`Track3DViewer`'s `cars`): each lap's approved GLB from the existing car model system (`useCarModel` by car path, else exact name; the lighter `?lite=1` copy from R2 through `/api/car-models/[id]/file`), loaded with `Cesium.Model.fromGltfAsync` with Cesium's glTF axis correction turned off (`upAxis: Z`, `forwardAxis: X`) so the version's own normalization (`normalizationMatrix`) brings it into the canonical car frame, then east-north-up at the car's position, turned to its heading, pitched, scaled. Tinted with the lap's color (MIX) and outlined. Without an approved model (or while it loads, or if it fails) a GT3-sized stand-in box in the lap's color, and the page says which. The model's author's credit is shown. Positions are the drawn line's (calibrated for display), so a car sits on its line; on terrain a car is never under the ground loaded there (a line without altitude, the approximate one, puts its car on the terrain).
- **Heading, pitch, roll**: the heading is the lap's own Yaw (`lapHeadings`, so a slide shows as the nose off the line) turned by the display calibration's rotation, on a precise line; on the approximate line, the direction of travel. Lap files have no Pitch or Roll: a car is pitched only by its drawn line's slope (the lap's own altitude, times the exaggeration) and never rolled, and the panel says so.
- **Display** (Camera & cars): cars on or off, driver labels, speed labels (Preferred Units), trails (the last 4 s of each car's line), and the car size: true size, or 2-20× drawn bigger, labelled amber in the panel and over the view whenever it isn't 1.
- **Cameras** (`src/lib/track3d/cameraRig.ts`, pure; driven by the viewer every frame, easing towards the mode's view so changes are smooth): Free Look (the user's own controls; the View buttons, Whole track, Overhead and Focus area, switch back to it), Overhead (north up), Chase, Helicopter, Trackside (a spot outside the corner the clock is in, looking at the car; along the track when there's no corner), Comparison (frames both cars, further away the further apart they are), Driver (in the seat, looking where the car points and up or down its slope; that car isn't drawn) and Corner Focus (the corner the clock is in, else the next). Follow Target, Compare or both; distance (×), height, pitch and heading adjustments; Reset camera. The chase and comparison distances grow with the car size. In the 2D view the camera modes are off (it's always seen from above). Changing the telemetry mode, walls or display never moves the camera. Fullscreen is phase 1's.
- **Preferred settings**: Save as my preferred settings keeps the camera, car display, speed and sync mode in this browser (`localStorage` `track3d.preferences`, `viewPreferences.ts`, in the cookie inventory as strictly necessary, written only when pressed) and they're the starting settings next time.
- **Not yet**: Live Racing's cars (phase 6).

## What phase 5 does: charts, elevation and corners

Still Admins only. Under the view, three cards on the same clock as the cars: Telemetry charts, Corner analysis, and Elevation and gradient. The floating panel gains the rest of the specification's fields.

- **One pipeline**: everything is measured from the `LapChannels3D` the walls use and Lap Compare's own `areaStats` and `lapEvents` (`src/lib/track3d/lapAnalysis3d.ts`, pure); no second telemetry pipeline, no new table, nothing stored. Lap Compare's per-focus-area charts (`PedalTraces`) are unchanged: these are the whole lap.
- **Charts** (`Track3DCharts.tsx`): throttle, brake, speed, steering, gear, RPM, time delta, ABS, traction control, front and rear slip, balance, lateral and longitudinal G, elevation and gradient; time delta, speed, throttle, brake, steering and elevation shown at first, picked with Charts (kept for the page's life). A channel neither lap has is listed "(not available)" with the walls' reason (traction control always). Both laps share one scale per chart (`chartScale`: 0-100% for pedals and ABS, symmetric for signed channels). Each plot is thinned to 500 columns keeping every column's lowest and highest sample (`chartPath`), so a one-sample spike survives. Each chart can be expanded.
- **One cursor**: the reference car's lap position, white; in Elapsed time sync the Compare car's too, dashed red. Playing, stepping and scrubbing move it; a click or drag on any chart (or the arrow keys on it) moves both cars there (`timeAtPct` of the reference lap); a click on a 3D line does the same. The readouts are each lap's value at its own car. Delta is Compare minus Target at the same lap position (+ Compare behind, losing time), as in phase 3.
- **Rendering during playback**: the plots are memoized (not re-rendered while playing, checked) and on their own compositor layers, and the cursors move by `transform`, so playback never repaints a plot: in the browser check, playback with every chart showing went from 5 to 47 frames a second (software WebGL).
- **Corner analysis** (`CornerAnalysis.tsx`): pick one of Track Data's focus areas (the same rows, never a copy). It switches the camera to Corner Focus, highlights the area on the lines (phase 1's focus highlight), zooms the charts to it (±1% of the lap), loops playback through it, and makes it the panel's corner even where focus areas overlap. Both laps through it: time and the delta (Compare minus Target), entry, minimum and exit speed, peak brake, brakepoint, turn-in, apex and throttle pickup (each where the lap was, the Compare lap's also as earlier or later than the Target lap's; a click moves the cars there and marks it with the yellow marker), and the gradient at each lap's brakepoint, labelled braking uphill, downhill or on the level (±1.5%). Track-out isn't measured (no lap event measures it); sector boundaries and pit entry and exit aren't in the lap files or Track Data; the card says so. The start/finish line has its own marker with the corner labels.
- **Elevation and gradient** (`ElevationAnalysis.tsx`, `elevationProfile`): from the lap's own altitude (the Target lap's, else the Compare lap's), the simulator's: never the terrain, which is only the 3D view's picture, and never the exaggeration, which changes only the drawing; the card says so. Highest and lowest (clickable), range, total climbed and descended (every 5 m), the altitude and gradient at the car and its height against the start/finish line; uphill and downhill sections (steeper than 1.5% for 40 m or more, with the rise and steepest gradient); crests and compressions (the gradient changing by 2.5 points or more across ±30 m), each clickable. Lap files have no camber or banking and none is worked out from the terrain.
- **Panel**: track, both drivers and lap times, the overall difference, the delta at the cars now, the corner, playback time and sync mode, simulator, car (each lap's when they differ), the focus area, and a collapsible Side by side of speed, throttle, brake, gear, RPM, steering, elevation and gradient at each car. Green is the Compare lap ahead (gaining), red behind (losing).
- **Limits**: a corner over the start/finish line is shown only up to the end of the lap in the charts (the lap positions don't wrap), and said so. Laps without altitude (Garage 61 exports) get no profile and "—" for their gradients.

## What phase 6 does: the AI Race Engineer's Show on 3D Map

- **Findings first, measured, never the AI's** (`src/lib/track3d/findings.ts`, pure): Analyze Laps measures, in every Track Data focus area, what differs between the two laps beyond a threshold (`THRESHOLDS`): time lost (≥ 0.05 s), early or late braking (brakepoint ≥ 5 m apart, `areaStats`' as in the table), long trail braking (braking after turn-in ≥ 10 m longer, `lapEvents`), ABS working for ≥ 10 points more of the area (laps that record `ABSActive`), minimum speed (≥ 2 km/h), understeer and oversteer (the estimated balance from turn-in to the apex ≥ 1° apart, labelled estimated), more steering (≥ 5° and 10%), early or late throttle (pickup ≥ 5 m apart) and the driving line (Lap Compare's own `measureDrivingLine`, ≥ 1 m, only where the Compare lap was slower). Each finding has an ID (F1, F2, ... by time lost), its area, the stretch to highlight, the telemetry wall and chart, the highlight type, the camera mode and where each lap did it. Traction control is never a finding: no lap file has it. `findingReference` gives the specification's structured reference (track and layout ID, which are iRacing's one track key; focus area and corner ID, which are one thing in Track Data; lap IDs; start and end distance; metric; highlight; camera).
- **The AI Lap Summary** (Lap Compare's Provide summary): for users 3D Track Analysis is open to (`canUseTrack3dAnalysis`, checked by `/api/lap-summary`, which ignores findings from anyone else), the request carries the findings as one English line each (`findingFacts`: distances only relative to the other lap, never a place on the track), and the model answers as paragraphs, each with its focus area and the IDs of at most 3 findings it's based on. `checkedReferences` (`findingSchema.ts`, server only, as it uses zod) keeps an ID only when it was sent, belongs to that area and the paragraph names the area (so "T12" is never "T1-2"); IDs written into the text are taken out (`withoutFindingIds`). Without findings the summary is unchanged.
- **Show on 3D Map**: under each paragraph, a button per referenced finding; and in the 3D section a Findings list with every finding. Pressing one opens the section (loading CesiumJS if it wasn't), picks the corner (Corner Focus camera, corner loop), highlights the finding's stretch (the braking zone, the turn-in to apex, the apex to the throttle, or the whole area), shows both laps' walls in its metric, adds and zooms its chart, marks where each lap did it (each lap's own line and color), moves both cars to the stretch's start and shows the measurement in a banner over the view. Picking another corner, or the banner's ×, clears it.
- **Not yet**: the Debrief Coach, the In-Car AI Coach and the Race Engineer don't link to the 3D view (they aren't on Lap Compare's page with two laps loaded); track-out, sector and pit findings (not in the data).

## Providers

`src/lib/track3d/mapServices.ts` (server: what's offered) and `src/components/track3d/providers.ts` (browser: builds them). A provider can change without touching the viewer.

- **Imagery: Esri World Imagery through `/api/map-tiles`**, the proxy Lap Compare's maps already use (`SATELLITE_TILE_URL`, ArcGIS key on the server). The per-user and daily tile budgets and the 24-hour cache apply, and the 3D view only requests tiles inside the laps' bounds plus about 3 km (`IMAGERY_MARGIN_DEG`), so tilting to the horizon doesn't spend the budget on the world. No new imagery credentials.
- **Terrain: Cesium World Terrain**, only when `CESIUM_ION_TOKEN` is set. Cesium ion streams terrain straight to the browser, so that token reaches the browser: it must be a token restricted to asset 1 (Cesium World Terrain) and the site's domains, never the account's default token. No default ion token is ever used (`Ion.defaultAccessToken` is the configured one or empty), the viewer has no base layer, geocoder or base layer picker, so nothing else reaches Cesium ion.
- **Emergency stop**: Site Settings' Paid AI, speech and map services switch off offers neither.
- **CSP**: the report-only policy's `connect-src` allows `https://api.cesium.com https://assets.ion.cesium.com`. Cesium's workers and assets are the site's own (`/cesium/...`).

## Telemetry available per simulator

From `simulators/capabilities.json` and the lap CSV format (`LapCsvFormat.cs`, `src/lib/lapData.ts`).

| | iRacing | ACC | AC |
|---|---|---|---|
| Latitude/longitude | Yes, from the `.ibt` after the stint (live laps have none until then) | No: `WorldX/Y/Z` placed on the earth by the server's fit to the mapped iRacing track (`worldAlignment.ts`, rigid: mirror, turn, move, never scale; refused above 10 m rms) | Same as ACC |
| Altitude | `Alt`, from the `.ibt` | World height (y) | World height (y) |
| Lap distance / % | Both | % only | % only |
| Heading (Yaw) | Yes | Yes (zero found from positions) | Yes |
| Pitch, roll | In the SDK, **not collected** | Not collected | Not collected |
| Velocity (car frame) | Yes | Yes | Yes |
| Lat/long G | Yes (`LatAccel`/`LongAccel`, read into `LapSamples` from phase 3) | Yes | Yes |
| ABS active | Yes (`ABSActive`, true/false) | Yes (0/1) | **No**: AC's `abs` is the setting, not ABS working |
| Traction control active | **No channel** | No | No |
| Garage 61 exports | Lat/Lon, no Alt | | |

So: the coordinate conversion the specification asks for already exists for ACC and AC and runs on every lap read; iRacing's positions are geographic already and line up with Esri's imagery to about the width of the curbs. Phase 2's calibration is therefore mostly verification and a visual-only offset where imagery is off, not a second transform. Cars can't pitch or roll from data until the collector records Pitch and Roll (phase 4 pitches them only by their line's slope, never rolls them); the TC wall can't exist without a channel, and AC's ABS wall can't either (shown disabled with the reason).

## Implementation plan (remaining phases)

1. **Reuse**: `lapData.ts` samples and `areaStats`/`areaTrace` (every engineering figure), `worldAlignment.ts`/`worldPositions.ts` (simulator coordinates to WGS84), `"Tracks"` and `"TrackFocusAreas"` (corners, focus areas; there is no ReferencePoints table, so reference points come from focus areas and the Target Lap's measured events, `lapEvents.ts`), `"SimulatorTracks".world_alignment`, the car model system (`useCarModel`, `/api/car-models/[id]/file?lite=1`, R2), `TelemetryCursor` (the shared crosshair for chart sync), `/api/map-tiles`, rate limits, `meteredServices`, the spend monitor.
2. **Tables**: `"TrackMapConfigurations"` (phase 2) holds only what doesn't exist: per track and simulator the verification status, enabled flag, visual offset (east/north/up meters and a heading trim, display only), default camera, provider choice, measured RMS/maximum error against imagery control points, version, who verified it and when. The coordinate transform itself stays in `"SimulatorTracks".world_alignment` for ACC/AC and is the identity for iRacing, so there is one transform per simulator track, never two. `"MapUsageEvents"` (phase 7) for sessions and tile counts.
3. **Migrations**: additive only, created on first use like the site's other schemas; none in phase 1.
4. **Dependencies**: `cesium` (1.148.1, Apache-2.0) only. No Resium: the engine is a plain component with refs, which keeps CesiumJS out of the bundle.
5. **Endpoints**: `GET /api/track3d/config` (phase 1); phase 2 `GET/PUT /api/admin/track-maps[/id]`; phase 7 `GET/PUT /api/admin/map-services`, `POST /api/track3d/usage`.
6. **Components**: `track3d/Track3DViewer` (engine), `Track3DAnalysis` (Lap Compare section), next: `TelemetryWallLayer`, `CarModelLayer`, `CameraController`, `LapPlaybackController` (shared with `TelemetryCursor`), `TrackMapManager` (Admin).
7. **Accounts**: Cesium ion (terrain, optional), Google Cloud Map Tiles API (photorealistic, optional). Esri is already configured.
8. **Limits**: see the table above; Garage 61 laps have no altitude; live iRacing laps have no positions until their `.ibt` is read.
9. **Licensing and cost**: below.
10. **Risks**: tile spend (bounded by the imagery rectangle and the existing budgets); Cesium ion licence (production terrain needs a paid plan); Google's policies (attribution, no caching, objects must not be derived from the tiles); 13 MB of CesiumJS static files (loaded only when opened); weak GPUs and no WebGL (requestRenderMode, fallbacks); terrain's coarse cells under a racing line (median offset, depth-fail drawing; the laps' altitude stays the engineering truth).

## Licensing and cost

- **CesiumJS**: Apache-2.0, free.
- **Cesium ion** (terrain): the Community plan is free for personal and non-commercial use and evaluation; RacingCoach is a paid service, so terrain in production needs a commercial plan (listed at $149/month for one user, check the current price). Optional: without it the 3D view uses the laps' own altitude on a flat ground, which is what engineering figures use anyway. [Pricing](https://cesium.com/platform/cesium-ion/pricing/)
- **Esri World Imagery**: the existing ArcGIS Location Platform key and its per-tile pricing, within the existing tile budgets.
- **Google Photorealistic 3D Tiles** (phase 7, optional): billed per root tileset request (a "session", good for about 3 hours of tiles), Enterprise SKU; Google Maps attribution and the data credits must show; tiles may not be cached beyond Google's terms or stored in R2; overlaid objects must not be derived from the tiles. [Policies](https://developers.google.com/maps/documentation/tile/policies), [billing](https://developers.google.com/maps/documentation/tile/usage_limits), [3D tiles](https://developers.google.com/maps/documentation/tile/3d-tiles)

## Configuration

### Required: nothing new for phase 1

With `SATELLITE_TILE_URL` already set (it is in production and locally), 3D Satellite works with flat ground.

### Optional: terrain (Cesium ion)

1. Create an account at <https://ion.cesium.com/signup> (Community, for evaluation; a commercial plan before turning terrain on for customers).
2. Access Tokens > Create token: name it `racingcoach-terrain`, scopes **assets:read** only, **Selected assets: Cesium World Terrain (1)** only, Allowed URLs `https://racingcoach.app` and `http://localhost:3000`.
3. Put it in `.env.local` and in Render's racingcoach service as `CESIUM_ION_TOKEN`, and restart. The 3D view says "Terrain isn't set up" until then.

### Optional, later: Google Photorealistic 3D Tiles (phase 7)

A Google Cloud project with billing, the Map Tiles API enabled, a key restricted to the Map Tiles API and HTTP referrers `https://racingcoach.app/*`, and a daily quota cap on root tile requests in APIs & Services > Quotas, plus a billing budget alert.

### Cloudflare and R2

No changes for phase 1. Imagery and terrain are never stored in R2 (Esri's and Cesium's terms; Google's forbid it).

### Calibrating and verifying the first track

1. Admin > Track Map Manager, pick the simulator (iRacing first), search for the track and open it. A track needs an outline (made from its first clean iRacing lap with positions).
2. Compare the yellow outline with the track in the imagery (2D Satellite, zoom in on the start/finish line, a hairpin and the far end). If it already sits on the track, the calibration is the identity.
3. Otherwise pick **Add points** and add at least three points spread round the lap: click a recognizable place on the yellow outline (the apex curb of a corner, the pit lane entry line), then the same place in the imagery. Then **Fit to points**. Check the residuals: green or amber lines, RMS ≤ 2 m.
4. Optionally choose a recorded lap under "Recorded lap over the imagery" to see a real line on the imagery, set the camera with **Use current view**, and choose the imagery and terrain.
5. **Save**, then **Verify** (refused, with the reason, until it meets the tolerances), then **Enable**.

### Testing locally

`npm run dev` (copies CesiumJS to `public/cesium` first), sign in as an Admin, My Sessions > Lap Compare, load two laps with track positions (collector laps from Debrief Coach's Compare, or Garage 61 exports), Analyze Laps, then **Open 3D view**. `npm run test:track3d` tests the geometry, the calibration (ECEF/ENU round trips, the fit recovering a known transform, residuals, spread, statuses), the walls (channels from a lap file, availability, delta sign, shared scales, smoothing, runs, line separation, reference points) and the guards, then the store against a local Postgres when `TRACK3D_TEST_DATABASE_URL` is set (`scripts/track3d-db.test.mjs`: saving, the server's error figures, stale saves, verify/enable rules, the CHECK, ACC falling back to iRacing's calibration, deletes).

### Deploying

Merge after CI; nothing to configure. Only Admins see the section and the Track Map Manager. Phase 2 adds one table, created on first use; rollback is reverting the merge, which leaves the table unused (drop it by hand only if wanted). Phase 3 adds no table, route or setting.
