# 3D Camera Manager

Admin > 3D Camera Manager (`/admin/broadcast-cameras`, Admins only, 404 otherwise) sets where the Live Racing page's
3D map's four broadcast cameras (Cam 1–4) stand on each track, and the global defaults every track inherits.

## Set Camera Start

Beside Preview default, **Set Camera Start** replaces all four drafts, asking first if there are unsaved edits.
Use Save all to publish them or Discard to restore the saved views. It never changes global defaults.
The 68 saved cameras on 17 layouts reviewed in December 2026 favored inward views, a median 56° tilt from vertical
and a 36.87° field of view. Altitudes ranged from 103 to 1,073 m above the lowest point.
For each quarter, `cameraStart` tests bearings every 10° relative to the inward direction and tilts from 42° to 66°.
It projects the road at the selected elevation scale onto the four perspective frame boundaries, centers each pair
and backs up enough to fit both axes within 90% of the 4:3 frame. It favors more overhead views for large quarters and more oblique shots for compact ones,
keeps the eye at least 15 m above the quarter and tries wider lenses if the altitude limit prevents a fit.

## Which tracks

A track takes part when the Live Racing page can draw it in 3D: it has an exact (Lat/Lon) outline
(`"Tracks".track_outline->>'kind' = 'latlon'`, at least 10 points). There's no separate "3D enabled" flag. Each
`"Tracks"` row is one layout, so each layout has its own cameras. The list filters by Track Type, name, and status:

- **Default**: no camera of its own
- **Partial**: 1–3 of its own
- **Custom**: all 4 of its own

## Cameras and areas

The lap is cut into four equal quarters from the start/finish line (`CAMERA_AREAS` in `src/lib/liveMap3d.ts`). Cam 1
covers 0–25%, Cam 2 25–50% and so on. Colors: Cam 1 blue, Cam 2 green, Cam 3 orange, Cam 4 purple (`CAMERA_COLORS`).

## Conventions (`src/lib/broadcastCameras/cameraRules.ts`)

- **Position**: meters east (X) and north (Y) of the outline's middle (`geometry.origin`, the mean of its points). It's
  stored as the camera's latitude and longitude, so it survives a change of the outline.
- **Altitude**: meters above the outline's lowest point.
- **Heading**: degrees clockwise from north, 0–360 (deck.gl's bearing).
- **Tilt**: degrees from looking straight down, 0–80 (deck.gl's pitch, whose maximum is 80).
- **Field of view**: vertical, 10–90°. Zoom is the same setting said another way:
  `zoom = tan(36.87°/2) / tan(fov/2)`, where 36.87° is deck.gl's default (`DEFAULT_FOVY`), so 1× is Live Racing's
  cameras from before.
- **Roll**: none. deck.gl's MapView can't roll its camera, so it isn't offered.
- **Target**: worked out, not stored. It's where the line of sight meets the plane at the camera's quarter's height.
  Editing it turns the camera (`lookAt`), which stays where it stands.

A custom camera is stored as exactly these six values: `lat`, `lon`, `altitudeM`, `headingDeg`, `tiltDeg`, `fovDeg`.
Everything else is derived from them, so nothing stored can contradict anything else.

## Coverage percentage

`coveragePercent` projects every outline point of the camera's own quarter through the camera's real perspective, in
a 4:3 reference view (`REFERENCE_VIEW`, 1200×900, the Live Racing 3D map box's aspect). Each point sits at the height
the map draws it (with the chosen hill height). Coverage is the share of those points in front of the camera and
inside the frame.

The Coverage control is a target rather than a stored value: changing it dollies the camera along its line of sight
until the coverage matches (`dollyToCoverage`). For a default camera, it solves for the framing share instead
(`shareForCoverage`).

The coverage map (`CameraCoverageMap.tsx`) draws:

- each camera's ground footprint (the view's corners projected onto its quarter's plane, clipped to a maximum range);
- its position and direction;
- the points of the lap seen by no camera (gaps) and by more than one (overlaps), with their shares of the lap
  (`visibilityByPoint`).

## Defaults and resolution

A camera resolves in this order (`resolveCameras`):

1. The track's own camera (`"TrackCameraConfigurations"`)
2. The saved global default (`"SiteSettings"` key `broadcast_camera_defaults`)
3. The built-in default (`BUILT_IN_DEFAULT`)

The built-in default is exactly the Live Racing cameras from before the manager: `areaCamera` with pitch 65°, framing
share 35% and deck.gl's default field of view. `npm run test:broadcast-cameras` checks this.

Defaults are relative to each track, not fixed coordinates: `{ tiltDeg, share, fovDeg }` per camera, fed into the
same `areaCamera` placement. That placement puts the camera inside the circuit, on the line from its middle toward the
quarter, looking out at the track, with the view's width at the track a `share` of the quarter's width. A track using
the defaults has no rows, and changing the defaults changes every inherited camera at once, never a track's own.
Resetting the defaults deletes the setting row.

## Copying

Copy/Paste and Copy from another track move cameras relative to each quarter (`toRelative`/`fromRelative`). Each
quarter has a frame:

- **Origin**: its mean point
- **Forward**: the direction from the circuit's middle toward it
- **Scale**: its size, at least 50 m

A camera copied from Cam 2 of one track stands in the same place relative to Cam 2's quarter of another. Heading is
turned with the frame; tilt and field of view are kept. Copies are drafts until saved.

## Editing

All changes are drafts in the page until saved. Nothing is sent per movement.

- **Edit camera**: the preview looks through the selected camera. Dragging, rotating and scrolling move the camera
  itself (`cameraOfView`).
- **Inspect**: free view with the camera markers. Clicking one selects it; Capture Current View puts the selected
  camera where Inspect looks from.
- **All four cameras**: a 2×2 preview, one deck.gl instance with four views sharing the imagery and layers.
- **Preview default**: shows the selected camera as the defaults would place it.
- **Full screen**: available on the preview.
- **Leaving**: leaving the page or switching tracks with unsaved drafts asks first.

## Storage (`src/lib/broadcastCameras/cameraSchema.ts`, run by `ensureUserSchema`)

- `"TrackCameraConfigurations"`: `track_id` (cascades with the track), `camera_number` 1–4, the six values (each with
  a CHECK on its range), `created_at`, `updated_at`, `updated_by`, unique per track and camera.
- `"TrackCameraEvents"`: the audit log. Every save, reset, defaults save and defaults reset, with the camera's values
  before and after and the Admin. Rows with `track_id` NULL are the defaults' events.

Saves and resets lock the track (`FOR UPDATE`) and run in one transaction. The server checks every camera against the
track again: in range, and no more than 20 km from it. A save carries the revision it was based on, and a stale one is
refused with 409. Defaults changes take an advisory lock and use the same revision check.

## API

| Route | Who | What |
| --- | --- | --- |
| `GET /api/admin/broadcast-cameras` | Admins | the tracks with their custom cameras, and the defaults |
| `GET /api/admin/broadcast-cameras/[trackId]` | Admins | the track's outline, focus areas, cameras, who saved them, revision |
| `PUT /api/admin/broadcast-cameras/[trackId]` | Admins | `{ action: 'save', expectedRevision, cameras: [{ number, camera }] }` or `{ action: 'reset', expectedRevision, cameras: [numbers] }` |
| `GET`/`PUT /api/admin/broadcast-cameras/defaults` | Admins | `{ action: 'save' \| 'reset', expectedRevision, defaults }` |
| `GET /api/live/cameras?key=` | signed-in users | the track's camera set for Live Racing, or null |

Admin routes answer 404 to anyone else. A PUT answers:

- 409 `conflict` when the revision is stale;
- 422 `invalid` with each camera's problems;
- 404 `noTrack`/`notEligible` when the track is missing or has no exact outline.

Bodies are size-capped (`readJsonLimited`) and parsed without zod (`cameraInput.ts`).

## Live Racing

The 3D Virtual Circuit (Live Racing's 3D map and the TV) gets the session's track key and `useBroadcastCameras` fetches `/api/live/cameras` once on mount and
every 60 s; the server keeps each answer 30 s. Nothing is fetched per frame.

New cameras are taken only at a safe point: when the next shot changes, or at once when no camera is on air. The
director uses Cam 1-4 in its rotation at least every two laps (docs/virtual-circuit.md). A shot on screen never jumps.

Any failure (network, a bad answer, no exact outline) keeps the built-in cameras. Field of view is part of the camera
pose, so glides between cameras interpolate it too.

The per-browser Pitch and Area share sliders that used to be in the camera bar are gone, since the cameras are now
set here for everyone. Their `localStorage` items were removed from the cookie inventory.

## Limitations

- Coverage is measured on the outline's center line, not the road's edges.
- Footprints are drawn on each quarter's own height plane, which is approximate on hilly tracks.
- No roll (deck.gl limitation).
- Imagery in the preview is the same satellite tiles as Live Racing, so the same per-day tile limits apply.
- Each server caches the live sets for 30 s. Another server picks up a change within 30 s, then the page within 60 s.
- The TV keeps its two-way map switch and doesn't use the 3D cameras.

## Tests

`npm run test:broadcast-cameras` runs two suites:

- **Rules**, on a road course and an oval: round trips, built-in defaults matching the earlier placement, resolution,
  projection, coverage, gaps, copying and input parsing.
- **Store**, against a local Postgres in `BROADCAST_CAMERAS_TEST_DATABASE_URL`: eligibility, save, reset, revisions,
  validation, the audit log, defaults and the Live Racing cache.
