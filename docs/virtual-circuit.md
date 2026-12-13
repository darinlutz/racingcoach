# 3D Virtual Circuit

The Live Racing page's **3D Virtual Circuit** tab: a circuit rendered on the viewer's own graphics card from Track Data,
with the live field (or a labelled simulated demo) driving round it. No satellite imagery is used, downloaded or baked
in. Phase 1 of the Virtual Motorsport Broadcast Engine; Phases 2-7 below are plans only.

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
  config in `registry.ts`; no new component.
- **Reused systems**: Track Data outlines (`/api/live/outline`, `liveMap3d`'s frame), the live field as Live Racing
  already polls it (`LiveRacing`'s new optional `onLiveTracks` prop publishes each track's cars; nothing is polled
  twice), 3D Car Models (`useCarModel`, `acquireModel(liteModelUrl())`, `normalizationMatrix`, `GenericCar3D`), the
  3D Camera Manager's per-track cameras (`useBroadcastCameras`, `resolveCameras`), the dictionaries and the cookie
  inventory. No new API route, table or dependency (three, @react-three/fiber and drei were already installed).
- **Performance**: geometry is built once per circuit and quality (≈ 50 ms at Medium); everything per frame happens in
  `useFrame` on refs (no React render per frame); trees are instanced; materials and textures are shared; every
  geometry, material, texture and model reference is disposed or released on unmount; the canvas is keyed by quality.

## Live and demo

- **Live**: shown when someone the viewer may watch is on a track whose key the circuit lists. Each car is placed by
  its live LapDistPct on the road's centre line, eased between updates (prediction capped at 2 s). Live data has no
  lateral position, heading or attitude: cars run on the centre line, pointing along it, pitched with the road. The
  banner says so.
- **Elsewhere**: when watched drivers are live at another circuit, no Road Atlanta geometry is shown; a message says
  which track they're at, with a button to see the demo.
- **Demo**: twelve simulated cars on a physically plausible speed profile (≈ 82 s lap), deterministic in time, under
  an amber **SIMULATED DEMO** banner. Play/pause and 0.25-4× speed.

## Provenance and licensing

| Element | Source | Status |
|---|---|---|
| Road line and altitudes | Track Data outline of iRacing `roadatlanta full` (500 points from laps with track positions) | Measured |
| Road width (12 m) | FIA minimum; iRacing gives no edges | Provisional |
| Curbs, runoff, barriers, marshal posts | Proposed from the line's curvature | Provisional |
| Pit lane, pit building, grandstands, bridge, gantry | Placed approximately from public knowledge of the venue | Provisional |
| Terrain beyond the road | Carried out from the road's altitudes, plus decorative undulation | Decorative |
| Trees, billboards, tents | Procedural | Decorative |
| Sun position | Time of day, not date or location | Decorative |
| Textures | Drawn in code (`proceduralTextures.ts`) | Own work |
| Car models | The 3D Car Models system (licence and credit per model, shown there) | Per model |

No Esri (or other) imagery is used. Every object and source in a config carries `provenance`, and the Diagnostics panel
shows the track data, elevation and terrain sources.

## Database

None in Phase 1. Planned for Phase 2 (additive, created on first use, not personal data):
`"VirtualCircuits"` (id, track keys, version, status draft/review/approved/published, config JSONB, created_by,
approved_by), `"VirtualCircuitEvents"` (audit), `"VirtualCircuitAssets"` (custom building/asset meshes in object
storage, with licence). Publication needs an Admin's approval; nothing an AI proposes is published automatically.

## Phases 2-7 (plans)

2. **Track Studio** (Admins): edit a config visually (width per section, curbs, runoff, objects), versioned with
   draft → review → approved → published; per-section edges from laps' spread (needs track positions).
3. **Elevation**: USGS 3DEP (public domain, 1 m lidar where available) or other openly licensed DEMs for terrain beyond
   the road, cached per circuit, with the licence recorded; the road keeps its measured line.
4. **AI Track Builder**: an agent proposes a config from public, openly licensed sources (OpenStreetMap ODbL for
   buildings and roads, with attribution); output is a draft only, validated by `validate.ts` and approved by a person.
5. **Broadcast integration**: the Broadcast Director cuts between virtual cameras; the TV gets the 3D view; the
   Race Announcers' moments drive camera choices.
6. **Better motion**: lateral position from ACC world coordinates or iRacing `.ibt` Lat/Lon replays; heading from Yaw;
   wheels steering from SteeringWheelAngle where the live feed carries them.
7. **More circuits and assets**: configs for the most-driven tracks, licensed building models, night lighting.

## Tests

`npm run test:virtual-circuit` (`scripts/virtual-circuit.test.mjs`): coordinate transforms, closed loop and
circumference, pct↔distance, elevation interpolation, car pose, mesh folds/normals/width, terrain under the road,
corner detection, live stepping, demo determinism, cameras, daylight, textures, config validation and invalid data,
and a build at every quality.
