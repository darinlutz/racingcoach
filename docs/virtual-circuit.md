# 3D Virtual Circuit

### Automatic racing line

`planRacingLine` runs once per circuit build, including Track Studio previews. It uses the same signed corner detection as the AI Track Builder, weights apex locations by curvature, and connects outside approach and exit points around the closed lap. Close opposite corners link directly from apex to apex. The planner narrows the usable corridor ahead of width changes, reserves 1.8 m from the road edge for the car center, and smooths across start/finish. No per-track points, model inference, downloads or database writes are needed. Without identifiable corners the original path is retained.

The generated path shares the road's lap percentages, not its arc length. It follows banking and supplies the vehicle pose, wheel travel, demo speed profile, replay, camera targets and asphalt wear. Track geometry and timing still use the original reference line. This is a plausible shared path, not an optimal-lap solver, measured lateral telemetry or a simulation of passing.

### Phase 6B — vehicle presentation

Use Orbit for a low rear-quarter view and Chase for a closer, grade-aware follow shot. Driver colors and contrast stripes are broadcast graphics, not imported team liveries. Generic GT cars show supplied numbers on the doors and tail, brighter headlamps at dusk and brake lamps from the watched driver's brake channel or the simulated speed profile. The lighting is decorative, not a feed of actual headlight switches.

Wheel rotation uses the signed distance between rendered positions on the line, not the driver's reported speed. This works for lap wraps, half-speed replay, pauses and field cars with only lap progress. A large discontinuity resets travel. The visible spokes blend toward a rotational exposure at high angular travel; the caliper stays fixed. Generic front wheels steer from demo curvature or a watched driver's steering-wheel radians with an **approximate** 15:1 ratio and inside/outside angle correction. No opponent inputs, suspension, slip or lock-up are inferred.

The R2 lite GLBs are merged by paint. Only when all four anchors are verified and a circular surface fits each rim does the renderer add rotating wheel faces. It never rotates or cuts the merged body, steers a flat overlay, or moves unidentified lights. Other models retain their original wheels. Close wheel detail is culled beyond 95 m. Geometry and textures for the wheel kit are generated locally and shared for the scene lifetime.

### Phase 6A — Road Atlanta landscape and motion

Road Atlanta uses local, pre-baked assets from `public/assets/circuits/road-atlanta/v1`. The browser makes no Esri or USGS requests for this scene. Low/Medium use the 1890-pixel aerial and High/Ultra the 3780-pixel aerial. The 2048-pixel regional texture extends the view past the detailed terrain. The overview uses the photographed canopy; lower cameras add instanced, procedurally drawn trees in likely wooded areas. These locations are estimated from color, not a tree survey. Landmark shapes, signs, distances, track width and runoff remain provisional.

Exported December 13, 2026 (retrieval date, not imagery capture date). Source images: Esri World Imagery, credits **Esri, Vantor, Earthstar Geographics, and the GIS User Community**, under the site owner's confirmed imagery license. Retain credit in the viewer; do not treat the imagery as open data. Ground: USGS 3DEP Elevation ImageServer, public USGS elevation data. The 540 × 580 raster samples at 0.00005° (roughly 5 m); that is the export spacing, not an accuracy claim. The road still uses iRacing Track Data. The engine subtracts the median difference at road samples from DEM heights and blends into the protected road corridor. Missing ground data or absent track elevations fall back to procedural terrain.

Rebuild with `node scripts/bake-circuit-landscape.mjs road-atlanta-full venue.jpg ground.tif region.jpg` using matching north-up EPSG:4326 exports:

- `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export`: JPEG, bbox `-83.828,34.129,-83.801,34.158`, size `3780,4060`; region bbox `-83.8845,34.0735,-83.7445,34.2135`, size `2048,2048`.
- `https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage`: venue bbox, `540,580`, TIFF F32, bilinear, `adjustAspectRatio=false`. Use `bboxSR=4326`, `imageSR=4326`, `f=image` for all exports. The binary is row-major north to south, little-endian unsigned 16-bit, decimeters in the low 15 bits, estimated woodland in the high bit.

Live positions retain velocity through corrections with a critically damped filter over wrapped lap distance. Prediction remains capped at two seconds. Demo timing integrates actual segment distances and acceleration. Moving cameras damp their offsets relative to the car. Rendering reduces pixel ratio after sustained low frame rates and recovers within the quality preset's cap.

### Phase 5 — TV Director preview

In Live Racing → 3D Virtual Circuit choose **TV Director**. Leave the driver unpinned for automatic coverage. The director samples existing positions four times a second. A pin takes priority over the listener’s focused driver during commentary playback; it does not infer names from speech. Otherwise the director rotates shots every eight seconds, responds to lead changes after a three-second minimum and frames close pairs within 55 m in the same session. Without lap counts, proximity alone cannot distinguish lapped traffic. Diagnostics hide the standings and driver graphics.

Rubber shading, mowing stripes and vegetation are procedural, not surveyed. Medium and above layer rotated grass and exposed soil over the terrain and add team awnings. High and Ultra add spectators, pit tool cabinets, rooftop equipment and banks of original RacingCoach adverts. These details do not represent surveyed buildings or real sponsors.

**Instant replay** stores up to eight seconds of displayed car positions in browser memory at roughly 10 Hz, not video, commentary or raw telemetry. Once buffered, select a driver or use the current subject. Playback runs at half speed through aerial, chase and rising front-quarter shots while the source continues. End replay to return early. The replay uses the current car models and roster; leaving the tab discards history. This does not change the separate TV feed, archive sessions or control OBS.

The Live Racing page's **3D Virtual Circuit** tab: a circuit rendered on the viewer's own graphics card from Track Data,
with the live field (or a labelled simulated demo) driving round it.

## Where it is

Live Racing → the tab bar under the heading → **3D Virtual Circuit** (`src/components/virtualCircuit/LiveRacingTabs.tsx`).
The original view is now the **Live Timing & Maps** tab and is unchanged; it stays mounted while the 3D tab is open, so
its polling, announcers, driver radio and messages keep running. The 3D tab is mounted only while selected (its WebGL
context, geometry, textures and models are freed when you leave it). The chosen tab is kept in `localStorage`
`liveRacing.tab`; the tab's own settings in `virtualCircuit.settings` (both in the cookie inventory, strictly necessary).

## Architecture

```
Track Data outline (GET /api/live/outline?key=)        VirtualCircuitConfig (data, src/lib/virtualCircuit/circuits/)
            │                                                         │
            └──────────────► buildCircuit(config, outline, quality) ◄─┘      pure, no three.js (src/lib/virtualCircuit/)
                               centerline → auto layout → terrain → meshes → objects, trees, cameras
                                              │  MeshData (typed arrays)
                                              ▼
                         VirtualCircuitScene (React Three Fiber, next/dynamic ssr:false)
                           TrackMeshes · EnvironmentAssets · VirtualCars (useCarModel / acquireModel)
                           Motion (useFrame) ◄── live: LiveRacing's polled cars via liveCarsStore
                                             ◄── demo: demoPositions(time), pure
                           CameraRig · Lighting (sunAt) · Sky · fog · StatsProbe
```

- **Pure engine** (`src/lib/virtualCircuit/`, `.ts` imports so Node tests run it directly):
  `types.ts` (config format), `validate.ts` (refuses bad configs: unknown assets, ranges, URLs other than `/api/...`),
  `centerline.ts` (closed Catmull-Rom by lap position over the outline in the same local East-North-Up frame as
  liveMap3d's `outlineGeometry`; pct↔distance; curvature; frames), `meshes.ts` (road, edge lines, curbs, runoff,
  barriers, pit lane, start/finish as strips, with a fold clamp in tight corners), `terrain.ts` (a grid carried out from
  the road's altitudes by inverse distance, kept just under the road, with decorative undulation; `heightAt`),
  `autoLayout.ts` (corners from curvature: radius < 160 m and ≥ 18 m long → provisional curbs, runoff, barriers,
  marshal posts), `carMotion.ts` (car pose on the road; live stepping; the demo's speed profile), `cameras.ts`
  (shots, and the 3D Camera Manager's four broadcast cameras via `resolveCameras`), `lighting.ts` (decorative sun by
  time of day), `proceduralTextures.ts` (asphalt, grass, gravel, curb, crowd and banner textures drawn in code),
  `generate.ts` (quality presets, `buildCircuit`), `registry.ts` (circuits by track key).
- **Circuits are data**: Road Atlanta is `circuits/roadAtlanta.ts`, a `VirtualCircuitConfig` (track keys, width,
  pit lane, extra barriers, objects by lap position and side, vegetation, lighting, sources). A new circuit is another
  config in `registry.ts`; no new component. Watkins Glen International (Boot, `circuits/watkinsGlenBoot.ts`) and Lime
  Rock Park (Grand Prix, `circuits/limeRockGp.ts`) are registered the same way for Track Studio, with Track Data's
  measured outlines and provisional pit road (by `rulesPitRoad`), buildings and scenery to be refined there.
- **Reused systems**: Track Data outlines (`/api/live/outline`, `liveMap3d`'s frame), the live field as Live Racing
  already polls it (`LiveRacing`'s new optional `onLiveTracks` prop publishes each track's cars; nothing is polled
  twice), 3D Car Models (`useCarModel`, `acquireModel(liteModelUrl())`, `normalizationMatrix`, `GenericCar3D`), the
  3D Camera Manager's per-track cameras (`useBroadcastCameras`, `resolveCameras`), the dictionaries and the cookie
  inventory. Track Studio adds the routes and storage below, without new dependencies.
- **Performance**: geometry is built once per circuit and quality (≈ 50 ms at Medium); everything per frame happens in
  `useFrame` on refs (no React render per frame); trees are instanced; materials and textures are shared; every
  geometry, material, texture and model reference is disposed or released on unmount; the canvas is keyed by quality.

## Live and demo

- **Live**: shown when someone the viewer may watch is on a track whose key the circuit lists. Each car is placed by
  its live LapDistPct on the estimated racing line, eased between updates (prediction capped at 2 s). The banner
  distinguishes measured lap progress from generated lateral placement.
- **Elsewhere**: when watched drivers are live at another circuit, no Road Atlanta geometry is shown; a message says
  which track they're at, with a button to see the demo.
- **Demo**: twelve simulated cars on a physically plausible speed profile, deterministic in time, under
  an amber **SIMULATED DEMO** banner. Play/pause and 0.25-4× speed.

## Provenance and licensing

| Element | Source | Status |
|---|---|---|
| Road line and altitudes | Track Data outline of iRacing `roadatlanta full` (500 points from laps with track positions) | Measured |
| Road width (12 m) | FIA minimum; iRacing gives no edges | Provisional |
| Curbs, runoff, barriers, marshal posts | Proposed from the line's curvature | Provisional |
| Pit road, pit lane, pit building, grandstands, bridge, gantry | Placed approximately from public knowledge of the venue | Provisional |
| Terrain beyond the road | USGS 3DEP blended near road, procedural fallback | Approximate |
| Trees, billboards, tents | Procedural | Decorative |
| Sun position | Time of day, not date or location | Decorative |
| Textures | Esri World Imagery and original procedural materials | Licensed / own work |
| Car models | The 3D Car Models system (licence and credit per model, shown there) | Per model |

Every object and source in a config carries `provenance`, and the Diagnostics panel
shows the track data, elevation and terrain sources.

## Phase 2: environment

Venue details use instanced geometry above Low. The horizon disk sits below the minimum of the entire terrain
grid, not just its perimeter: otherwise the background grass hides low sections of the road. Terrain under banked
sections accounts for the cross-slope of nearby samples. The surrounding hills are still decorative, not lidar.

## Phase 3: Track Studio

Admin → Track Studio (`/admin/track-studio`). Select a registered circuit, click the plan to set a lap cursor,
then place an asset or add a road marker or section. Drag an asset to move it along the lap; use Side and Offset
to move across it. Width sets both edges symmetrically. Centerline and elevation offsets are in meters and fade
over 60 m each way, including across the finish. They never modify Track Data. Sections supplement automatic
curbs, barriers and runoff. Landscape includes vegetation, terrain and trackside cameras. The 3D preview uses
simulated cars, the viewer's cameras, daylight and a preview-only haze toggle; no viewer preferences are written.

Save draft, or **Validate & save** to build all four presets on the server against the exact outline. Review in 3D,
then **Publish** explicitly. Publishing rechecks the stored validated revision, not a client-supplied replacement.
Edits require revalidation. Restore any of the latest 100 revisions or the built-in layout as a new draft to roll back.
The admin-only `GET/PUT /api/admin/track-studio` appends immutable JSONB snapshots with actor and timestamp to
`racingcoach."VirtualCircuitVersions"`, created on first use. A per-circuit transaction lock and expected revision
prevent lost updates. Signed-in viewers load only the last publication from `GET /api/live/virtual-circuit?id=…`
on opening the tab, falling back to the registered layout. No draft changes reach live sessions automatically.

## Phase 4: AI Track Builder and cameras

Admin → Track Studio → AI Track Builder. Start with a registered layout and its exact outline. Local generation
uses `qwen3-coder:30b` through AI Lab's signed gateway, sending only numbered corner measurements. There is no
cloud fallback. Geometry rules are a separate explicit choice. The model chooses featured corners, an angle and
a scenery type, not coordinates or code. The engine places cameras and optional assets, preserving manual entries;
`builder-` IDs are reserved for regenerated placements. The proposal endpoint checks all presets but writes nothing.
Apply to draft, inspect the preview, then follow the same validation and publication process as manual edits.

Broadcast cam tracks the selected car by lap quarter. Cam 1–4 lock to the manager's resolved location, direction
and FOV. Trackside uses Studio cameras with optional fixed FOV. Onboard is a roof view, Battle frames the closest
car within 55 m along the lap or falls back to Chase, Pit lane looks down the configured pit lane, and Cinematic
orbits the followed car. These views do not infer actual pit activity or side-by-side positions.

**Imagery authorization for Phases 4 and 5 (December 13, 2026):** The site owner confirmed their license permits
downloading Esri imagery and baking it into track textures and authorized doing so where useful. No imagery was
downloaded for this increment. Record layer, source, date, licensing and applicable attribution with derived assets.

## Future work

4. **AI Track Builder expansion**: onboard unregistered layouts and propose a config from geographic sources (OpenStreetMap ODbL for
   buildings and roads, with attribution); output is a draft only, validated by `validate.ts` and approved by a person.
5. **Broadcast integration**: the Broadcast Director cuts between virtual cameras; the TV gets the 3D view; the
   Race Announcers' moments drive camera choices.
6. **Better motion**: lateral position from ACC world coordinates or iRacing `.ibt` Lat/Lon replays; heading from Yaw;
   model-specific steering ratios and independently rigged wheels and lamp meshes.
7. **More circuits and assets**: configs for the most-driven tracks, licensed building models, night lighting.

## Tests

`npm run test:virtual-circuit` (`scripts/virtual-circuit.test.mjs`): coordinate transforms, closed loop and
circumference, pct↔distance, elevation interpolation, car pose, mesh folds/normals/width, terrain under the road,
corner detection, live stepping, demo determinism, cameras, daylight, textures, config validation and invalid data,
and a build at every quality.

## Pit road and pit lane

A layout's `pitRoad` (`types.ts`' `PitRoadDef`, helpers in `pitRoad.ts`) is everything off the racing surface from where
it leaves the track (`from`) to where it rejoins it (`to`), blending out from and back to the track's edge over `blend`
meters. The pit lane (`lane`) lies within it: from a yellow line and yellow cone (`lane.from`) to a green line and green
cone (`lane.to`), with a yellow dotted line down its middle. All four are shares of the lap and wrap through the
start/finish line. Validation refuses a lane that isn't inside pit road (`pitLaneOutsidePitRoad`). At `from` and `to` pit road's surface
starts under the track, from inside its edge, and widens and moves out as it eases away (`pitEdges`), a few centimeters
below the track's surface where they overlap, so the two join with no gap and the track is drawn over pit road; runoff
sinks out of sight where it would cover pit road. Layouts saved
before this had a single `pitLane`; `withPitRoad` turns it into pit road on read, with its lane inset by up to 1% of a
lap at each end.

Cars: live telemetry gives only `onPitRoad` (iRacing's OnPitRoad, CarIdxOnPitRoad for the field) and the lap position,
so placement across pit road is a rule, never a measurement: a moving car drives the half nearest the race track; a car
stopped in the pit lane (under about 2 mph) sits on the far half, by the garages. Cars ease across from the racing line
where pit road leaves and rejoins the track. The simulated demo sends a third of its field through the pits every four
laps (80 km/h in the pit lane, a 22 s stop in its middle).

Track Studio's Pit road editor sets all four points (typed, or from the lap cursor), the side, width, gap from the
track and blend, and draws them on the plan view. The AI Track Builder draws pit road when asked (Draw pit road and pit
lane) or when the layout has none: the local model suggests the side and four lap percentages, which are checked
(round the start/finish line, 3% to 24% of the lap, the lane inside pit road); otherwise geometry rules place it on the
inside of the start/finish straight, between the corners either side.
