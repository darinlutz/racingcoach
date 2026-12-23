# RacingCoach Ambient Lighting

Telemetry-driven LED lighting for the sim room: the RacingCoach Lighting Agent on the owner's Mac follows the driver's
live session on RacingCoach.app and drives WLED controllers on the home network; a Stream Deck controls it by hand.
The first event is the pit speed limiter: the room's ambient zones turn blue while it's on.

- Install the agent: [MAC_INSTALL.md](MAC_INSTALL.md)
- Hardware, wiring and WLED: [HARDWARE.md](HARDWARE.md)

## Architecture

```
Windows sim PC                    Render (RacingCoach.app)                     Owner's Mac                 Home network
iRacing ─▶ Collector ──POST /api/collector/live──▶ live state (memory)
           (EngineWarnings                         ├─▶ Live Racing page (polls GET /api/live)
            pit limiter bit)                       └─▶ lighting hub ──SSE GET /api/lighting/events──▶ Lighting Agent ──HTTP──▶ WLED (Dig-Quad)
                                                                    ◀──POST heartbeat────────────── │  ▲
                                                                                                     │  └── Stream Deck → racingcoach-lighting → 127.0.0.1:8750
```

- **One telemetry pipeline.** The collector's existing live update (twice a second in the car) carries
  `pitLimiterActive`; when it changes the collector sends one update at once instead of waiting for the next. The
  website keeps no samples: `recordLightingUpdate` (src/lib/lighting/hub.ts) compares each update with the last and
  makes an event only when something lighting cares about changed.
- **The Mac connects out.** The agent holds a Server-Sent Events stream open to the site. No port forwarding, no
  public address, nothing on the internet reaches the Mac or the controllers.
- **Local control never depends on the site.** Scenes, zones, modes and the pit limiter test work over the agent's
  loopback API with the internet down.
- **One server instance.** Like Live Racing's live state, the hub is in the web server's memory; the event stream must
  be served by the instance the collector posts to. Publishing goes through `bus` (hub.ts), so a Postgres
  LISTEN/NOTIFY bus can take its place if the site ever runs on several instances. Check Render's Scaling setting
  is one instance, as Live Racing already needs.

## Pit limiter detection

iRacing's `EngineWarnings` telemetry variable is a bitfield of the dash's warning lights; `irsdk_pitSpeedLimiter` is
`0x10` (irsdk_defines.h, and `EngineWarnings.PitSpeedLimiter` in the SVappsLAB SDK 2.5.0 the collector uses, read from
its assembly). It's set while the limiter is engaged anywhere on track, and is neither `OnPitRoad` (where the car is)
nor `dcPitSpeedLimiterToggle` (the in-car control, which not every car has). `PitLimiter.FromIRacingEngineWarnings`
(collector Core) turns it into `true`/`false`, and `null` while a replay plays or the variable is missing.

ACC's and AC's physics pages have `pitLimiterOn`, already parsed, but no real recording has proved it yet, so they send
`null` (N/A) until one does (docs/multi-simulator.md). Test with a car that has a limiter (GT3s, F4, most prototypes).

The collector shows **PIT LIMITER ACTIVE** (lit blue), **PIT LIMITER OFF** (grey) or **PIT LIMITER N/A** in its Live
Racing tab; the Live Racing page shows the same, and **no data** instead of a stale blue once the telemetry stops
(`pitLimiterView`, 5 s in the car, 12 s in the garage).

## Event contract

src/lib/lighting/events.ts. Events are never stored; each driver keeps the last 200 in memory for agents that resume.

```json
{
  "schemaVersion": 1,
  "eventId": "3f2a91c0-16-42",
  "eventType": "pitLimiter.changed",
  "source": "live",
  "simulator": "iracing",
  "sessionId": "88123456|Race|RACE|spa up",
  "epoch": "3f2a91c0",
  "sequence": 42,
  "timestampUtc": "2026-11-27T18:00:00.000Z",
  "data": { "active": true }
}
```

- `eventType`: `pitLimiter.changed` (`data.active` true, false or null), `meatballFlag.changed` (`data.active` true or
  false: iRacing's repair flag, `0x100000` of the live update's `sessionFlags`, told only when it changes),
  `checkeredFlag.changed` (`data.active` true or false: iRacing's checkered flag, `0x0001` of `sessionFlags`, told only
  when it changes), `flag.changed` (`data.flag` and `data.active`: `greenFlag` `0x0004`, `yellowFlag` (any of
  `0x0008`, `0x0100`, `0x4000`, `0x8000`: yellow, yellow waving, caution, caution waving), `whiteFlag` `0x0002`,
  `debrisFlag` `0x0040`, and the driver's own `blackFlag` `0x010000` and `blueFlag` `0x0020`, `FLAG_BITS` in events.ts,
  told only when one changes), `fastestLap.set` (`data.lapTime`: the field's fastest best lap became the driver's, a
  moment rather than a state; never on the first update of a session), `session.changed`, `session.ended`.
- `epoch` changes each time the server starts; `sequence` counts up per driver within it. The agent drops an event
  whose sequence it has seen (duplicates, late arrivals) and takes a new snapshot when the epoch changes.
- `source`: `live` from the collector, `test` from the Admin page's Test Lab. Test events have their own state in the
  hub and never touch live race data.

## Endpoints

| Route | Who | What |
|---|---|---|
| `POST /api/lighting/devices/register` | the agent, no sign-in (10/h per IP) | `{ name }` → `{ code, pairingSecret, expiresAt }` |
| `POST /api/lighting/devices/claim` | the agent (240/h per IP) | `{ pairingSecret }` → pending, expired, or `{ deviceId, deviceToken }` once |
| `POST /api/lighting/devices/token` | the agent | `{ deviceToken }` → `{ accessToken, expiresAt }` (15 min), 401 when revoked |
| `GET /api/lighting/events` | access token | SSE: `snapshot`, `lighting`, `heartbeat` (every 2 s), `reauth`; `Last-Event-ID` resumes |
| `GET /api/lighting/state` | access token | the snapshot |
| `POST /api/lighting/devices/heartbeat` | access token | the agent's status for the Admin page; answers the snapshot |
| `POST /api/lighting/devices/revoke` | access token | the agent unpairs itself |
| `GET`/`POST /api/admin/lighting/devices`, `DELETE .../[id]` | Admins | list with status; approve a code; revoke |
| `POST /api/admin/lighting/test` | Admins | Test Lab: `pitLimiterOn`, `pitLimiterOff`, `sessionStart`, `sessionEnd` |

The account is always the device's (who approved it), never a parameter, so a device sees only its own driver.
Only hashes of codes and tokens are stored (`"LightingDevices"`, `"LightingDeviceRegistrations"`, in the privacy
inventory's Sign-in and devices). Lighting Control is for Admins only; `LIGHTING_CONTROL=off` turns every route off.

## The agent

lighting-agent/ (TypeScript, no npm packages, Node 22.18+):

- `lib/stateMachine.ts`: pure. Modes AUTOMATIC (live and test events), MANUAL (baseline only), TEST (test events only),
  DISABLED (leaves the lights alone). Precedence: disabled / all off; manual mode; rules by priority (fastest lap
  40, checkered flag 35, red flag 30, black flag 28, meatball 25, white flag 24, blue flag 22, yellow 20, debris 18,
  green 15, pit limiter 10, configurable); the baseline (scene plus manual changes). Protected zones
  (pedals, the engineer's light) change only when named. Every look is capped per zone and scaled by the master
  brightness. A rule can also have `scenes` (applies only while the baseline scene is one of them), `alternate`
  (`{ colors: [a, b, ...], everyMs, parts?, everyLed?, still? }`, 2-4 colors: place `i` (the segment's number, a part
  with `parts` (2-16) equal parts of each segment, or an LED with `everyLed`) shows `colors[(i + phase) % n]`, so each
  place is a step along the colors from the one before; `phase` goes up every `everyMs`, counted from the event's
  start, except with `still`. A rule with `durationSeconds` ends that long after its event. Parts and LEDs
  are sent with WLED's individual LED control (`"i"`, from the segment's length in `/json/state`), which freezes the
  segment, and every plain look after it sends `"frz": false`; `nextChangeAt` says when, and the runtime sets a timer for exactly then) and `testEvent` (a
  test of that event, never a live one, also sets the rule off).
- **The meatball** (`meatballRule` in model.ts, the owner's design): in Race Mode, each of segments 0-3 (the zones on
  them, named, so the protected engineer's zone on segment 3 takes part; the owner's strand is segment 0, one WLED
  output) in quarters, white, orange, white, orange, swapping every second while the flag is out. The Yellow Flag Test button (Stream Deck, `racingcoach-lighting test flag yellow`) tries it,
  in Race Mode. A configuration without a meatball rule gets one when read or parsed (`withBuiltInRules`), so deleting
  it brings it back; disable it instead. Zones on segments 1-3 must be enabled to light.
- **The checkered flag** (`checkeredRule` in model.ts, the owner's design): in Race Mode, every LED of segments 0-3
  white, off, white, off, swapping every second while iRacing shows the checkered flag (priority 35, over the
  meatball). The Red Flag Test button (`racingcoach-lighting test flag red`) tries it, over the red flag rule when
  that's enabled; the Checkered Flag Test does too. Built in like the meatball.
- **The other flags and the fastest lap** (`ledRule` in model.ts, the owner's designs, built in like the meatball, all
  in Race Mode, LED by LED on segments 0-3, moving every second): green flag dark green, light green; yellow flag dark
  yellow, light yellow, swapping every half second (the Yellow Flag Test still tries the meatball, which outranks it;
  with the meatball rule off it shows the yellow); debris flag red,
  yellow; white flag white, off, never moving; black flag red, off, white (LED n red, off, white over three seconds,
  LED n+1 off, white, red); blue flag blue, blue, orange (blue, orange, blue a second later, then orange, blue, blue);
  the driver setting the session's fastest lap purple, off, for 4 s (`MOMENTARY_EVENT_MS`: each fastest lap starts it
  again). iRacing shows the green flag at the start and restarts. Tried by the Stream Deck's Green, Amber, White,
  Display wall, Blue and Purple keys (`racingcoach-lighting test flag green|debris|white|black|blue|fastest-lap`); the
  fastest lap's test fires it each press.
- `lib/runtime.ts`: the inputs, freshness (5 s), desired versus acknowledged looks, sending only differences, a full
  resend every minute and when a controller comes back, 250 ms minimum between changes of a zone, latency.
- `lib/wled.ts`: WLED JSON API; touches only the named segments, never the controller's brightness; one request at a
  time per controller with later commands merged; 1.5 s timeout, 3 attempts, offline after a failure.
- `lib/site.ts`: pairing, access tokens, the SSE stream with exponential backoff and jitter (1 s to 30 s), an 8 s
  watchdog, heartbeats every 5 s.
- `lib/localApi.ts`: 127.0.0.1:8750 only, token in a 0600 file, Host and Origin checked.
- Config: `~/Library/Application Support/RacingCoachLighting/config.json` (controllers, zones, scenes, rules,
  settings; validated, home network addresses only), `state.json` (mode, scene, manual changes). Logs:
  `~/Library/Logs/RacingCoachLighting/agent.log`, JSON lines, 2 MB × 5, tokens redacted.

## Testing

- `npm run test:lighting`: the contract, the hub (sequencing, resume, isolation, test events), the indicator rule.
- `npm run test:lighting-agent`: the state machine, the SSE parser, WLED against a stand-in controller (body,
  serializing, retries, offline), the runtime end to end with mock controllers (white → blue → white, red by hand →
  blue → red, duplicates, out of order, stale, session end, controller failure), the local API's guards.
- `npm run test:collector-core`: the pit limiter bit.
- `racingcoach-lighting run --mock`: the agent with mock controllers, before the hardware is wired.

### Measured (2026-11-27, development server on the same PC, mock controller)

| | Result |
|---|---|
| Collector POST to controller acknowledged, pit limiter on (5 runs) | 67, 74, 84, 112, 306 ms |
| The agent's own part (event received to acknowledged) | 22–32 ms |
| Server receipt to acknowledged | 23–34 ms |
| Collector went quiet → baseline back | 5.9 s (timeout 5 s) |
| Collector closed → baseline back | 332 ms |

The slower on/off cases (about 300 ms) are the 250 ms minimum between changes of one zone. Production adds the
collector's and the Mac's internet round trips and the real controller (WLED typically answers in 10–50 ms on a
wired network); measure again with the hardware.

## Configuration (Phase 10)

The installation's configuration is in Postgres, the owner's (src/lib/lighting/lightingConfig.ts, tables in
lightingSchema.ts, all `ON DELETE CASCADE` from `"Users"`):

| Table | Holds |
|---|---|
| `LightingInstallations` | one per owner: `version` (raised on every save), settings, start scene |
| `LightingControllers` | key, name, home network address, port |
| `LightingZones` | key, name, controller, WLED segment, enabled, max brightness, racing events, protected, order |
| `LightingScenes`, `LightingSceneZones` | each scene's look for every unprotected zone, and per zone |
| `LightingEventRules` | event, priority, zones (`zone_keys` NULL: every zone taking part in racing events), look, duration, `options` (JSONB: scenes, alternate, testEvent) |

- **One format, one check.** Read and written whole in `LightingConfig`'s shape (src/lib/lighting/model.ts, shared
  with the agent); `parseLightingConfig` rebuilds a config from JSON (known fields only, sizes capped) and
  `configProblems` checks it (home network addresses only, segments not shared, scenes and zones that exist).
- **Saves** (`PUT /api/admin/lighting/config` `{ expectedVersion, config }`, the Configuration tab,
  LightingConfigEditor.tsx) replace the configuration in one transaction, locked on the installation row; a save made
  from an older version is refused with 409 `{ currentVersion }`.
- **The agent** gets the version in every heartbeat's answer and fetches `GET /api/lighting/config` when it differs,
  keeping it as `config.json` (the cache it starts from with the site out of reach). A config made on the Mac has
  version 0; when the site has none, the agent uploads it once (`POST /api/lighting/config/import`, refused once there
  is one), so an address set there before isn't lost.
- **Private details.** Controller addresses go only to the owner's Admin page and the owner's own paired agents. In
  the privacy inventory as Sim room lighting (exported as lighting/configuration.json, gone with the account).
- **Tests**: `npm run test:lighting` (the parser), `npm run test:lighting-db` (round trip, conflicts, isolation,
  cascade, pairing; with `LIGHTING_TEST_DATABASE_URL`). Measured on the dev server: the agent's upload within about
  6 s of connecting, a save on the site in the agent's cache in about 5 s (the heartbeat interval).

## Stream Deck (Phase 11)

The 32-key profile, its button apps (`racingcoach-lighting streamdeck install`), the steps in the Stream Deck app, and
the native plugin's evaluation are in `STREAM_DECK.md`. The layout is `src/lib/lighting/streamDeckLayout.ts`, shared by
the agent and the Admin page's Stream Deck tab. Phase 11 added these commands:

- `color` (every unprotected zone).
- Toggling tests, and flag tests (`POST /test/event`; a flag shows only through an enabled rule).
- `--notify` (macOS notifications; failures from a key always notify).

## PTZ camera

The agent also moves the sim room's PTZ camera from the Live Racing page's Sim / Driver / Wheel / Auto buttons and
Lighting Control's PTZ Camera tab, through `camera.*` events on the same stream: PTZ_CAMERA.md.

## Not done yet

- Controller discovery and connection tests run from the Mac's CLI (`controller-test`), not the Admin page.
- Flags, low fuel, personal bests and position changes: rules are ready, but their sources aren't verified or sent.
- A native Stream Deck plugin: evaluated in STREAM_DECK.md, to build after the hardware proof of concept.
