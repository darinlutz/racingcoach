# 3D Track Analysis

Lap Compare's satellite-based 3D view of both laps: CesiumJS in the browser, Esri World Imagery through the site's own tile proxy, optional Cesium World Terrain and (later) Google Photorealistic 3D Tiles. Built in phases behind a feature flag (`canUseTrack3dAnalysis` in `src/lib/roles.ts`: Admins only until phase 7 sets access per membership level).

Lap Compare's existing 3D view (`TrackLineMap3D`, deck.gl, per focus area) is unchanged. This section is the whole lap on the earth; the two may share more later (cars, playback), not replace each other.

## Status

| Phase | What | Status |
|---|---|---|
| 1 | Review, CesiumJS, Esri imagery, optional terrain, both laps' lines, outline, basic camera | **Done** (this document's Phase 1) |
| 2 | Track Map Manager, `TrackMapConfigurations`, verification, calibration tools | Not started |
| 3 | Telemetry walls, dual-line comparison, hover/click | Not started |
| 4 | GLB cars, playback (elapsed time and track distance), camera modes | Not started |
| 5 | Synchronized charts, elevation profile and gradient, corners | Not started |
| 6 | AI Race Engineer "Show on 3D Map" | Not started |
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
| Lat/long G | Yes (in the CSV, not yet parsed into `LapSamples`) | Yes | Yes |
| ABS active | Yes | Yes (0/1) | **No**: AC's `abs` is the setting, not ABS working |
| Traction control active | **No channel** | No | No |
| Garage 61 exports | Lat/Lon, no Alt | | |

So: the coordinate conversion the specification asks for already exists for ACC and AC and runs on every lap read; iRacing's positions are geographic already and line up with Esri's imagery to about the width of the curbs. Phase 2's calibration is therefore mostly verification and a visual-only offset where imagery is off, not a second transform. Cars can't pitch or roll from data until the collector records Pitch and Roll; the TC wall can't exist without a channel, and AC's ABS wall can't either (shown disabled with the reason).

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

### Testing locally

`npm run dev` (copies CesiumJS to `public/cesium` first), sign in as an Admin, My Sessions > Lap Compare, load two laps with track positions (collector laps from Debrief Coach's Compare, or Garage 61 exports), Analyze Laps, then **Open 3D view**. `npm run test:track3d` tests the geometry and guards.

### Deploying

Merge after CI; nothing to configure. Only Admins see the section. Rollback: revert the merge (no data was written).
