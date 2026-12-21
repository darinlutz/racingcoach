# 3D Virtual Circuit

### Start/finish seam

Recorded Track Data outlines often leave a small lateral gap at the start/finish line. `fixTrackLineAtStartFinish`
(`src/lib/fixTrackLine.ts`, also exported as `fix_track_line_at_start_finish`) blends the last and first points over a
short window so the closing chord is one typical step along the track. It runs when an outline is created
(`lapCsvOutline`, `medianOutline`, `saveTrackOutline`), when 3D geometry is built (`outlineGeometry` / `buildTrackLine`),
and once on existing `"Tracks".track_outline` rows (`closeStoredTrackOutlines`, from `backfillTrackBounds`). Already-closed
loops are left alone.

### Automatic racing line

`planRacingLine` runs once per circuit build, including Track Studio previews. It uses the same signed corner detection as the AI Track Builder, weights apex locations by curvature, and connects outside approach and exit points around the closed lap. Close opposite corners link directly from apex to apex. The planner narrows the usable corridor ahead of width changes, reserves 1.8 m from the road edge for the car center, and smooths across start/finish. No per-track points, model inference, downloads or database writes are needed. Without identifiable corners the original path is retained.

The generated path shares the road's lap percentages, not its arc length. It follows banking and supplies the vehicle pose, wheel travel, demo speed profile, replay, camera targets and asphalt wear. Track geometry and timing still use the original reference line. This is a plausible shared path, not an optimal-lap solver, measured lateral telemetry or a simulation of passing.

### Phase 6B — vehicle presentation

Use Orbit for a low rear-quarter view and Chase for a closer, grade-aware follow shot. Driver colors and contrast stripes are broadcast graphics, not imported team liveries. Generic GT cars show supplied numbers on the doors and tail, brighter headlamps at dusk and brake lamps from the watched driver's brake channel or the simulated speed profile. The lighting is decorative, not a feed of actual headlight switches.

Wheel rotation uses the signed distance between rendered positions on the line, not the driver's reported speed. This works for lap wraps, half-speed replay, pauses and field cars with only lap progress. A large discontinuity resets travel. The visible spokes blend toward a rotational exposure at high angular travel; the caliper stays fixed. Generic front wheels steer from demo curvature or a watched driver's steering-wheel radians with an **approximate** 15:1 ratio and inside/outside angle correction. No opponent inputs, suspension, slip or lock-up are inferred.

The R2 lite GLBs are merged by paint. Only when all four anchors are verified and a circular surface fits each rim does the renderer add rotating wheel faces. It never rotates or cuts the merged body, steers a flat overlay, or moves unidentified lights. Other models retain their original wheels. Close wheel detail is culled beyond 95 m. Geometry and textures for the wheel kit are generated locally and shared for the scene lifetime.

### Baked landscapes

Each circuit with a landscape has an entry in `landscapes` (`src/lib/virtualCircuit/landscape.ts`): its folder, the
north-up EPSG:4326 box, the ground grid's size, the regional span, the credit, the retrieval date and whether the photo
was graded. The browser loads only those local files (no external imagery or terrain requests): `aerial-1890.webp` (Low/Medium),
`aerial-3780.webp` (High/Ultra), `region.webp` (2048 px beyond the venue) and `ground.bin`.

| Circuit | Folder | Box (W, S, E, N) | Grid | Retrieved | Graded |
| --- | --- | --- | --- | --- | --- |
| Road Atlanta (Full) | `road-atlanta/v2` | -83.828, 34.129, -83.801, 34.158 | 540 × 580 | 2026-12-14 | no (leaf-on photo) |
| Lime Rock Park (GP) | `lime-rock/v1` | -73.398, 41.918, -73.368, 41.937 | 600 × 380 | 2026-12-14 | summer |
| Watkins Glen International (Boot) | `watkins-glen/v1` | -76.939, 42.321, -76.911, 42.351 | 560 × 600 | 2026-12-14 | summer |
| Monza (Grand Prix) | `monza/v1` | 9.27, 45.605, 9.3078, 45.639 | 756 × 680 | 2026-12-14 | no (leaf-on photo) |

### Road courses

Track Studio has 95 additional measured road layouts in `circuits/roadCourseSpecs.ts`. Each uses the exact
simulator key and its own measured lap. Layouts at the same venue share aerials and terrain through
`roadCourseLandscapes.ts`. Start with the Unpublished filter. Check the pit entry, exit, buildings and
stands against the aerial before validation. The models and lane transitions are estimates. Road America
Short West and Winton Club bypass the main pit straight and have no proposed lane.

The venue reference selector provides a separate read-only photo and ground elevation for courses that
lack an editable layout. Its venue lookup never substitutes a different lap for preview or publication.
A clean lap with coordinates and altitudes is needed before placing objects by lap percentage.
Terrain readings use the local raster cell in metres and may include structures or tree cover.

Oran Park uses [Historical Imagery 2005](https://portal.spatial.nsw.gov.au/portal/home/item.html?id=b66129447b0347908f045016f9965bce)
© State of New South Wales (Spatial Services). For current information go to [www.nsw.gov.au](https://www.nsw.gov.au).
The image was cropped, reprojected and compressed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
The wider photo also comes from 2005. The terrain model reflects modern conditions. Auto Club uses Esri Wayback release 10
before redevelopment and New Jersey uses release 20512 to avoid clouds.

The original nine road courses in `circuits/roadCourses.ts` use `<circuit id>/v1`. Each has a recorded iRacing outline and
road altitudes. Pit markers, widths and structures are starting estimates for review in Track Studio.

| Elevation source | Courses |
| --- | --- |
| USGS 3DEP | Road America Full Course, Daytona Road Course, St Petersburg Grand Prix |
| Copernicus DEM GLO-30 | Paul Ricard GP, Nürburgring GP, Silverstone GP, Spa GP Pits, Red Bull Ring GP, Mount Panorama |

GLO-30 measures surface heights, including some treetops. Its approximately 30 m samples are resampled onto
the image grid. The road remains at the recorded heights, including through Spa’s forested sections.
Contains modified Copernicus DEM data (2021). [Dataset and attribution](https://registry.opendata.aws/copernicus-dem/).
Silverstone uses Esri Wayback release 20512 (2025-10-23) because clouds obscure the current image.
Road America’s leaf-off imagery uses the summer grade. The bounds, grid and credits are in `landscape.ts`.

**Dirt tracks** (`circuits/dirtTracks.ts`, data in `circuits/dirtTrackSpecs.ts`): every Track Data layout in the Dirt
category that has a recorded outline with altitudes, 34 in all: dirt ovals and rallycross courses. Layouts at one venue
share its folder (Charlotte's oval and rallycross, Kern's two, Kokomo's two); Daytona's rallycross layouts
use the Daytona road course's landscape. Each venue's box reaches about 610 m past its layouts, with a 0.08° regional
photograph. Elevation is USGS 3DEP in the US and Copernicus GLO-30 at Barcelona, Knockhill and Winton. Ovals are drawn
with `surface: 'dirt'` (the road and pit road use the dirt texture, no edge lines, curbs or runoff), an outer concrete
wall with a catch fence and, where present, a tire row inside; rallycross uses the automatic curbs, runoff and barriers
on the surface that dominates its course. Pit road, stands, buildings, light poles, flag stands and signs (labelled
only with the venue's own name or plain words such as PIT ENTRY, never sponsors) were placed by reading each aerial,
then built and checked against Track Studio's validation; they are provisional and unpublished until reviewed. The Chili
Bowl is indoors, so its photo shows the Expo building's roof. Layouts without a recorded outline (Brands Hatch, Lånkebanen,
Lucas Oil Raceway and Lucas Oil Speedway's dirt road, Daytona's dirt road layouts, Atlanta's short rallycross) and those
without altitudes (Oswego, Wild West) get one after a clean lap is uploaded with track positions. Bristol's 2022 dirt
layout (its outline lies about 118 m off the real track and 30 m low) and Phoenix's rallycross (its outline doesn't
close, leaving an 18.9 m gap) are left out until Reset Learned Map relearns them. Lakeland's speedway was demolished,
so it uses Esri Wayback release 10 (2014-02-20). Barcelona's test allows the DEM 14 m off the road beside the main
grandstand, which GLO-30 measures as ground. On a landscape the terrain's blend into the road now starts a cell
further out, and `sinkUnderRoad` lowers any grid node still above a road vertex, so narrow ovals stay above ground at
every quality.

**Paved ovals** (`circuits/ovalTracks.ts`, data in `circuits/ovalTrackSpecs.ts`, built by `dirtTrack` with the same spec
shape and `surface: 'asphalt'`): every Track Data layout in the Oval category with a recorded outline and altitudes, 84
in all. Thirty venues have their own folder (`ovalLandscapes.ts`, USGS 3DEP, a 0.12° regional photograph, about 530 m
past the layouts); the rest use a landscape that already covers them (the Atlanta, Bristol, Charlotte, Daytona, Iowa,
Kern, Lakeland, Lanier, Indianapolis, Milwaukee, Monza, Mexico City, New Hampshire, Tsukuba, Motegi and the
venue-reference speedways'). Concord, Myrtle Beach and Irwindale use Esri Wayback release 10 (2014-02-20), from before
they closed. Banking is the published figure at each turn and straight where there is one, eased between points, and
estimated (and said so in the layout's notes) at small tracks without one; Monza's oval is capped at 35° (it is steeper).
A positive bank raises the road's left edge as driven, so counter-clockwise ovals have negative banking (the outside, on
the right, higher) and the clockwise ones (Monza Oval, Monza Junior, Tsukuba 1K Outer) positive.
On paved ovals the car follows one arc per end, from the outside third to the inside third and back out.
The ends are the extremes along the layout’s long axis. Figure eights and dirt tracks keep the corner-based line.
Tracks with pit stalls on both straights (Bristol, Martinsville, North Wilkesboro) have a second pit road,
`secondaryPitRoad`, edited in Track Studio's Pit road tool under Backstretch pit road; it must not overlap the main one.
Stands next to steep banking sit further from the wall than the real ones where closer placement needed concrete
foundations deeper than 6 m (Talladega, Texas, Kansas, Kentucky, Rockingham): move them in Track Studio when reviewing.
The fictional iRacing Superspeedway has no real place to photograph, and Knockhill's tri-oval, Texas's legends oval and
the Centripetal Circuit have no recorded outline yet. Monza's oval and Rockingham are allowed 10 m between the DEM and
the driven line (raised embankments, steep banking).

Sources: Esri World Imagery (credit **Esri, Vantor, Earthstar Geographics, and the GIS User Community**, under the site
owner's confirmed imagery license; keep the credit in the viewer, never treat it as open data) and USGS 3DEP Elevation
ImageServer (public) for US circuits. Monza uses Regione Lombardia’s 5 m terrain model (`DTM5_RL_img`).
The site owner confirmed terrain redistribution permission for all circuits on 2026-12-14. Keep provider credits in the viewer. The grid's spacing is the export's, not an accuracy claim. The road keeps iRacing Track Data's line
and heights: the engine subtracts the median ground-to-road difference and blends the ground into the road corridor.

**`ground.bin` (RCL2)**: a 16-byte header (`'RCL2'`, int16 floor in metres, uint16 flags (1 = graded), the deciduous
and evergreen canopy RGB, 2 spare bytes), then one little-endian uint16 per cell, north to south: bits 0-13 decimetres
above the floor, bit 14 evergreen, bit 15 wooded. `decodeLandscape` refuses a wrong magic or length (the scene then
uses procedural terrain).

**Woods**: each cell's colour and texture over about 3 m (local mean and spread): textured dark green is evergreen, textured,
dark and brownish is bare (leaf-off) woods, smooth and tan is field; majority per cell, then a 3 × 3 vote. Estimated
from colour, not a tree survey. Trees are placed only in wooded cells; where a leaf-off photo shows both kinds (`kindsKnown`:
evergreens 2-90% of the woods) each tree's kind and hue follow the photo, else a random mix.

**Summer grade** (`--season summer`, Lime Rock and Watkins Glen): a luminance-preserving recolour of bare woods and
dormant fields to summer greens. Decorative; recorded in the header's flag and the entry's `graded`, and the circuit's
sources say so.

Rebuild (downloads in strips of 1024 rows, as Esri times out on large exports; files already downloaded are reused):

```
node scripts/bake-circuit-landscape.mjs <circuit id> --download [--sources <folder>] [--season summer]
```

For Copernicus or Wayback downloads, install `rasterio` in the active Python 3 environment. The bake calls
`scripts/circuit-copernicus.py` for the elevation window and `scripts/circuit-wayback.py` for archived tiles.
Use a fresh sources folder if you change the bounds. Use square cells in degrees so the imagery service preserves each strip’s bounds. Set `elevation` to
`lombardia-dtm5` for Monza. USGS 3DEP is the default.
The entry's `graded` must match `--season`. To add a circuit: add its `landscapes` entry (the photo is 3780 px wide, so
`3780 · rows / cols` must be whole), bake, check the outline over the aerial, and add it to `npm run test:virtual-circuit`'s
landscape test (raw heights within 7 m of the road, 12 m at Monza’s old oval crossing and 14 m in two wooded sections of Spa, rendered ground under the road everywhere, trees only in woods).

### Broadcast: director, cues, pit lane and the TV

The **TV Director** camera (`directVision` in `visionDirector.ts`) decides each shot in three tiers:

1. The pinned or commentary car on pit road: the **pit lane** cameras. `pitLaneCameras` stands three cameras on the
   pit wall along the lane (`pit:1`-`pit:3`, at 12%, 50% and 88% of it, 3.5 m up); `pitLaneShot` takes the next one
   ahead of the car (the nearest when it's stopped) and zooms to keep it framed.
2. The announcers' **camera cue** while it holds: each commentary line carries `cue` (`CameraCue` in
   `src/lib/broadcastCues.ts`: kind, the followed driver or a car index and a rival, hold time; `cueFor` in
   `broadcastDirector.ts`). The page publishes it as the line starts playing (`LiveRacing`'s `onCameraCue`, the live cars
   store's `setCue`; on the TV `useTvCommentary`'s `getCue`) and `createCueResolver` (`sceneCue.ts`) finds its cars
   among the scene's, a car index only in the followed driver's session. Pit is the pit shot, battle or overtake the
   battle shot when the rival is within 120 m, incident the helicopter, start the blimp, fastest lap trackside,
   anything else the chase.
3. Otherwise its rotation.

**TV Broadcast Mode** shows the circuit in the map's panel (`TvVirtualCircuit.tsx`, through `useCircuitBuild` with
`TV_CIRCUIT_ENDPOINTS`: `/api/tv/virtual-circuit`, `/api/tv/outline`, `/api/tv/cameras`, which take the TV's session;
car models too, `/api/car-models` and its file route, published versions only). Director camera, Low quality, the sim's
weather, no toolbar. Only a published Studio revision with an exact outline can appear on TV. The TV shows
**Track Unavailable** when the layout or outline is unavailable or WebGL fails. The map fills the space above
the inputs. OBS remains on Live Racing. `TvMapCar` carries `onPitRoad` and the director's `race`
context (session, number, position, lap, gear, car index, commentary).

Live positions retain velocity through corrections with a critically damped filter over wrapped lap distance. Prediction remains capped at two seconds. Demo timing integrates actual segment distances and acceleration. Moving cameras damp their offsets relative to the car. Rendering reduces pixel ratio after sustained low frame rates and recovers within the quality preset's cap.

### Phase 5 — TV Director preview

In Live Racing → 3D Virtual Circuit choose **TV Director**. Leave the driver unpinned for automatic coverage. The director samples existing positions four times a second. A pin takes priority over the listener’s focused driver during commentary playback; it does not infer names from speech. Otherwise the director rotates shots every eight seconds, responds to lead changes after a three-second minimum and frames close pairs within 55 m in the same session. Without lap counts, proximity alone cannot distinguish lapped traffic. Diagnostics hide the standings and driver graphics.

Rubber shading, mowing stripes and vegetation are procedural, not surveyed. Medium and above layer rotated grass and exposed soil over the terrain and add team awnings. High and Ultra add spectators, pit tool cabinets, rooftop equipment and banks of original RacingCoach adverts. These details do not represent surveyed buildings or real sponsors.

**Instant replay** stores up to eight seconds of displayed car positions in browser memory at roughly 10 Hz, not video, commentary or raw telemetry. Once buffered, select a driver or use the current subject. Playback runs at half speed through aerial, chase and rising front-quarter shots while the source continues. End replay to return early. The replay uses the current car models and roster; leaving the tab discards history. This does not change the separate TV feed, archive sessions or control OBS.

The Live Racing page's **3D Virtual Circuit** tab: a circuit rendered on the viewer's own graphics card from Track Data,
with the live field (or a labelled simulated demo) driving round it.

## Where it is

Live Racing → the map picker under each track's map → **3D** (the default, before Track map and Circle;
`src/components/virtualCircuit/LiveVirtualCircuit.tsx`), in the map's own panel. It takes the cars the page already
polls and the camera cue of the commentary line playing, so nothing is polled twice; it is mounted only while 3D is
picked (its WebGL context, geometry, textures and models are freed when you leave it). A track without a circuit, or
without an exact outline, shows the track map with a note. The earlier 3D Virtual Circuit tab is gone;
`VirtualCircuitTab.tsx` is Track Studio's preview, whose settings are `virtualCircuit.settings` (cookie inventory,
strictly necessary). The picker's choice is `liveRacing.mapView`.

The director's rotation gives the 3D Camera Manager's Cam 1-4 a turn at least every two laps (`FIXED_EVERY_LAPS`, or
150 s when laps aren't known): the camera whose quarter of the lap the car will be in halfway through the 8 s shot
(`fixedCameraFor` in `visionDirector.ts`), on the Live Racing page and the TV alike.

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
- **Circuit Factory draft GLB** (Admin only, Phase 7): `GET /api/live/virtual-circuit-environment?id=` may point at a
  Blender `asset.glb` from an `awaiting_approval` or Admin-approved (`completed`) agent job. The scene keeps Track Data
  meshes and EnvironmentAssets; the GLB is an extra layer (its duplicated road meshes hidden). Graphics **Low** and TV
  Broadcast Mode never load it. A missing file or load error leaves the procedural environment. Publishing is still Track
  Studio (`VirtualCircuitVersions`).
- **Circuits are data**: Road Atlanta is `circuits/roadAtlanta.ts`, a `VirtualCircuitConfig` (track keys, width,
  pit lane, extra barriers, objects by lap position and side, vegetation, lighting, sources). A new circuit is another
  config in `registry.ts`; no new component. Watkins Glen International (Boot, `circuits/watkinsGlenBoot.ts`), Lime
  Rock Park (Grand Prix, `circuits/limeRockGp.ts`) and Monza (Grand Prix, `circuits/monzaGp.ts`) are registered the same way for Track Studio, with Track Data's
  measured outlines and provisional pit roads, buildings and scenery to be refined there.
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

## Weather

The toolbar's **Weather** follows the sim (**Sim weather**, the default) or shows a preview (Dry, Damp, Wet, Heavy
rain). Sim weather is the live update's `weather` from a live driver at that track (`LiveTrackCars.weather`, published
by `LiveRacing` with the cars), turned into what the scene draws by `src/lib/virtualCircuit/weather.ts` (pure, tested):

- **Wetness** from iRacing's `TrackWetness` (1 dry to 7 extremely wet; unknown, as for ACC and AC, from the rain alone):
  every surface darkens and turns glossier; asphalt most.
- **Puddles** from lightly wet (4) up, more and larger as it gets wetter and as it rains harder. iRacing gives no water
  depth or where water lies, so they are **drawn, not measured**: fixed noise over the ground (the same places every
  time), off the rubbered racing line first (the road's darker vertex color). Mirror smooth and flat, they reflect the
  grey sky, and while it rains drops ring in them close to the camera.
- **Drying line**: with little or no rain on a wet track, the racing line dries first.
- **Rain**: `Precipitation` as falling streaks round the camera, leaning with the wind (`WindDir`, `WindVel`); one draw
  call moved entirely in the vertex shader (`Rain.tsx`), its count by graphics quality and the rain.
- **Cloud**: `Skies`, and any rain: the sun dims, the fog closes in and greys, the sky hazes, and the cars' reflection
  environment gets a grey sky (redone only when the rounded weather changes, `weatherKey`).

All of it is a few dozen shader instructions on the existing materials (`makeWet` in `materials.ts`, shared uniforms
eased over a couple of seconds by `WeatherClock`): no extra pass, texture or download, and nothing is recompiled when the
weather changes. A note on the view says the puddles and drops are drawn, and a preview says it isn't the sim's.

When someone is live at another circuit that has a layout (Lime Rock while Road Atlanta is picked), the tab switches to
it once per live track.

## Provenance and licensing

| Element | Source | Status |
|---|---|---|
| Road line and altitudes | Track Data outline of iRacing `roadatlanta full` (500 points from laps with track positions) | Measured |
| Road width (12–13 m) | Estimated per circuit; iRacing gives no edges | Provisional |
| Curbs, runoff, barriers, marshal posts | Proposed from the line's curvature | Provisional |
| Pit road, pit lane, pit building, grandstands, bridge, gantry | Placed approximately from public knowledge of the venue | Provisional |
| Terrain beyond the road | USGS 3DEP or Lombardia DTM blended near road, procedural fallback | Approximate |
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

Use the track type radio buttons and the Published and Unpublished checkboxes to filter the circuit list.
A circuit with a published revision stays Published while a newer draft is being edited.

Layouts that have an approved racing line (Track Map Manager verified, or custom 3D cameras) and an exact
outline with altitudes, but no Virtual Circuit yet, appear in the circuit list as **No Track Yet**. **Build Track**
runs once: it reuses a venue aerial that already covers the outline, or downloads Esri World Imagery and elevation
and bakes `public/assets/circuits/<id>/v1`. It then places pit road, curbs, barriers, bridges and grandstands as a
draft (`VirtualCircuitCatalog`). Validate and publish as usual. Circuit Bugatti shares Le Mans’ aerials when its
outline sits inside that box.

Save draft, or **Validate & save** to build all four presets on the server against the exact outline. Review in 3D,
then **Publish** explicitly. Publishing rechecks the stored validated revision, not a client-supplied replacement.
Edits require revalidation. Restore any of the latest 100 revisions or the built-in layout as a new draft to roll back.
The admin-only `GET/PUT /api/admin/track-studio` appends immutable JSONB snapshots with actor and timestamp to
`racingcoach."VirtualCircuitVersions"`, created on first use. A per-circuit transaction lock and expected revision
prevent lost updates. Signed-in viewers load only the last publication from `GET /api/live/virtual-circuit?id=…`
on opening the tab, falling back to the registered layout. The registered layout is visible even if its status is draft.
The landscape files are selected by circuit ID independently of Studio revisions. Updating imagery or terrain
does not require republishing an existing layout. Studio edits reach viewers only after publication.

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

Exact percentages are learned from a driven pit lap (`measuredPit.ts`): pit road entry and exit from the car's Lat/Lon
leaving and rejoining the racing line, pit lane from iRacing's OnPitRoad (ACC/AC `isInPitLane`) rising and falling
edges, sent by the collector from 1.138.0. Those four values are stored on `"Tracks".pit_road` the first time they are
complete. Pit road usually crosses the start/finish line, so a stop is split over two lap files: an in-lap (it ends in
the pits) gives only the pit road entry, an out lap (it starts in the pit stall or at the line) only the exit, and a lap
that passes all the way through pit road gives both; a lap's own start or end is never taken as an end of pit road. A
mid-lap stretch away from the racing line is ignored when the lap also starts or ends in the pits, and when the pit
lane cones are known a run must sit by those cones. An out lap that stays wide of the racing line long after the green
cone takes the cone as the pit road exit. A complete measurement also needs pit road to span 3-50% of the lap, so a
short oval whose pit road wraps the start/finish line can be stored. Ends measured before this rule were re-measured once
from the owner's stored pit laps (`pitRemeasure.ts`, run once by the live server; its report is `"SiteSettings"` key
`pit_remeasure_report`), keeping the pit lane cones; raising `PIT_RULES_VERSION` re-measures again, only tracks still
incomplete that have a pit lane cone; the cones only come from a lap driven with collector 1.138.0 or later. An outline that is already saved is never rewritten. Reset Learned Map clears the outline and the measured pit
together, so the next clean lap teaches the map again and a later pit lap can replace the percentages. Build Track and a
Track Studio draft with provisional pit road use the measured values; a published layout is left as it is.
