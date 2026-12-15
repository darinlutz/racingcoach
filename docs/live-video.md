# Live Video (OBS + Cloudflare Stream)

The Live Racing page plays OBS video through Cloudflare Stream Live. Paired TVs use the published 3D Virtual Map
and recorded clips. They do not request OBS playback URLs, synchronize to HLS, or report playback diagnostics.

Off by default. Nothing reaches any page, and no Cloudflare request is made, until an Admin turns **Live video on** in the
Admin page's **Live Video & Broadcast Control** and the environment has at least `CLOUDFLARE_STREAM_CUSTOMER_CODE`. The
Site Settings emergency stop (Paid AI, speech and map services) also stops the live video, as delivery is billed.

## Pieces

| Part | Where |
| --- | --- |
| Settings (pure) | `src/lib/liveVideo/broadcastSource.ts` |
| Timeline: buffer, interpolation, delay, commentary timing (pure) | `src/lib/liveVideo/broadcastTimeline.ts` |
| Cloudflare helpers: statuses, URLs, token claims (pure) | `src/lib/liveVideo/streamRules.ts` |
| What the Broadcast Director hears: a session's OBS stream is live | `src/lib/liveVideo/rotationLink.ts` |
| Cloudflare API, status cache, signed tokens (server only) | `src/lib/liveVideo/cloudflareStream.ts` |
| Runtime: each race session's stream and viewers, TV reports | `src/lib/liveVideo/broadcastSourceRuntime.ts` |
| Tables and settings | `src/lib/liveVideoDb.ts` |
| Player | `src/components/LiveOBSPlayer.tsx` |

| Live Racing view switch and synchronized map | `src/components/LiveRacing.tsx`, `useLiveRacingVideo.ts` |
| Admin | `src/components/LiveVideoControl.tsx` |

### Routes

| Route | Who | What |
| --- | --- | --- |
| `GET /api/live/video` | signed-in users (30/min) | streams of drivers the user may watch on Live Racing, playback URL only while live |
| `POST /api/tv/live-video/report` | paired TVs (20/min) | the TV's player and timeline figures, kept in memory 5 min |
| `GET`/`PUT /api/admin/live-video` | Admins (404 otherwise) | overview; settings |
| `POST /api/admin/live-video/streams` | Admins (10 inputs/hour) | add a stream: `{ email, name, requireSigned, inputId? }`, creates the input through the API when no ID is given |
| `PATCH`/`DELETE /api/admin/live-video/streams/[id]` | Admins | turn on/off, require signed URLs, rename; remove (`?deleteInput=1` also deletes an input the site created) |

### Database

Created on first use by `ensureLiveVideoSchema` (no migration step to run):

- `"LiveVideoStreams"`: `id`, `user_id` (the driver whose racing it shows, `ON DELETE CASCADE`; one stream per driver),
  `name`, `input_id` (the live input's UID, 32 hex), `require_signed`, `enabled`, `created_via` (`api` or `registered`),
  `created_by`, timestamps. At most 10 rows (`MAX_LIVE_STREAMS`). Never a stream key, token or URL with a token.
- `"BroadcastSourceStates"` (each session's camera, from when TVs switched between the map and OBS) is dropped by the same step.
- Settings: `"SiteSettings"` key `live_video` (JSON, `parseLiveVideoSettings`).

Telemetry is never stored for synchronization: the delay buffer lives in each viewer's browser.

## Who sees a stream

The same rule as the Live Racing page's map, so nothing new is invented: a viewer gets a driver's stream when they may watch
that driver (`watchableDrivers`: themselves, Coaches and Admins everyone, everyone Coaches, and those the driver added under
Who Can Watch Me). Live Racing is for signed-in users of every level, so there's no membership gate on watching; the
Race Announcers keep theirs (Silver, Gold, Admins).

## Synchronization

### The clocks

| Clock | What it is | Where |
| --- | --- | --- |
| Simulator time | iRacing's `SessionTime` | the collector's input samples |
| Capture time | not sent: the collector has no wall-clock stamp of its own | — |
| Server receipt time | when the site got the collector's update | `receivedAt`; the TV picture's `at` |
| Video capture time | not available from OBS | — |
| Video presentation time | wall-clock time of the frame on screen, **only if** the HLS playlist has `EXT-X-PROGRAM-DATE-TIME` | hls.js `playingDate` |
| Player latency | hls.js's estimate of how far behind the live edge it plays | hls.js `latency` |
| Browser time | `Date.now()` converted to server time by the clock offset each picture gives | `useTvFeed` |
| Commentary time | event's server time + the delay | `commentaryNotBefore` |

Cloudflare's docs don't say their live HLS carries `EXT-X-PROGRAM-DATE-TIME`. When it does, the delay is **measured**
(server now − frame time); when it doesn't, it's the player's **estimate** plus the Admin's offset; in manual mode it's the
**calibrated** offset alone. Every figure shown says which. Nothing claims a precision it didn't measure.

### How it works

- **Off** (the default, and always on the Live Racing page unless the viewer ticks *Sync map to video*): live, as before.
  Nobody who hasn't turned it on is delayed.
- **Live Racing**: *Sync map to video* (in OBS live or Split view) delays that page's tracks (maps, leaderboard, lap details)
  the same way, from the page's own player; announcers, radio and the Driver Inputs stay live.

### What's realistic

- Each browser has its own HLS delay.
- With a measured frame time, the error left is the encoder-to-Cloudflare part (OBS's encode and upload, typically about
  a second), plus telemetry's own ~1 s (half-second updates plus the network), which the offset trims.
- With only the estimate, expect a few seconds of error until calibrated; with a calibration, it holds while the stream's
  latency stays the same (a reconnect or a different player buffer changes it).

Compare start/finish crossings in Split view with Sync map to video enabled.

### Calibration (Admin page)

1. Set **Synchronization** to manual, tick Synchronized broadcast, and pick the stream under Calibration (the preview plays
   only while picked: its minutes are billed too).
2. *Use as offset* copies the player's latency into the offset as a starting point.
3. On Live Racing in Split view with Sync map to video enabled, nudge the offset until a line crossing
   shows on the map when it does in the video. Positive delays the map more. Save.

In automatic mode the offset is added to the player's figure, so it trims a constant error instead.

## Audio

- The announcers keep their own audio element (unchanged), so they carry on across every switch, clip and reconnect.
- **Don't capture the announcers in OBS.** If OBS captures desktop audio while a RacingCoach page is playing on the same PC,
  viewers hear the announcers twice (once from their own page, once inside the video, seconds later). Capture only the game
  (Application Audio Capture of iRacing/ACC), or keep RacingCoach pages muted on the gaming PC.

## Failures

| What happens | What the viewer sees |
| --- | --- |
| OBS not running / not connected | The offline card in the video panel on Live Racing; the map as usual beside it |
| OBS drops mid-race | The offline card in the video panel; it plays again when OBS returns |
| Player error (network, expired token, decoder) | The player starts again with growing waits (1-15 s), with its error card meanwhile |
| Cloudflare API down | Status from the lifecycle endpoint, else ERROR: the error card |

## Costs

Cloudflare Stream (pricing page, 2026-11): ingest and encoding free; **delivery $1 per 1,000 minutes viewed**, every viewer
minute counted (player, HLS); storage $5 per 1,000 minutes a month, prepaid. Inputs the site creates have **recording off**,
so a live broadcast stores nothing. Stream itself is a paid subscription (the smallest storage plan); check the dashboard.

Every viewer pulls the same single transcode from Cloudflare's edge: one OBS upload however many watch. the Live Racing page only plays while its view is OBS live or Split; the Admin preview only while picked.

## Tests

- `npm run test:live-video`: the settings (old camera settings ignored), what the Director hears; the buffer
  (duplicates, out of order, bounds, interpolation across the line); the delay and its basis; commentary timing and the
  queue; Cloudflare statuses, URLs and RS256 tokens verified with a generated key; and source guards (Admin-only routes,
  capped bodies, no secrets in browser code, the published-layout check for TV, the
  inputs strip without a trace, the emergency stop and watch rule, the CSP).
- Not covered automatically (needs a real stream): the player against Cloudflare, real latency figures,
  whether Cloudflare's playlists carry `EXT-X-PROGRAM-DATE-TIME`, signed URLs on a live input. See the checklist below.

### First deploy checklist

- [ ] A Cloudflare live input plays on the Live Racing page (OBS live view), desktop and phone
- [ ] `/tv` shows the 3D map without an OBS window
- [ ] OBS stopped: the video panel shows its offline card, and plays again when OBS is restarted
- [ ] The player's latency line says *measured* or *estimated* (tells you whether `EXT-X-PROGRAM-DATE-TIME` is there)
- [ ] Calibrated sync: a start/finish crossing lines up within a second or two
- [ ] If you turn on signed URLs: playback still works (Cloudflare signs tokens for the broadcast's video UID)
