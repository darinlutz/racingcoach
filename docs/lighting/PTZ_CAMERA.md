# PTZ Camera

The sim room's PTZ camera, moved from the website by the same RacingCoach Lighting Agent on the Mac that drives the
LED lights. The camera stays on the home network: nothing on the internet reaches it, and its address and password
never leave the Mac.

```
Live Racing page (Admin)  ──POST /api/admin/ptz──▶  RacingCoach.app  ──camera event on the lighting stream──▶
  Sim / Driver / Wheel / Auto                       (src/lib/lighting/hub.ts)        (GET /api/lighting/events, SSE)
                                                                                              │
                                        Lighting Agent on the Mac (lighting-agent/lib/ptz.ts) ◀┘
                                                  │  VISCA over IP / VISCA UDP / VISCA TCP / HTTP
                                                  ▼
                                             PTZ camera (home network)
```

## What it does

- **Live Racing** (Admins only, while the OBS video shows, in OBS live or Split view): four sticky buttons above the
  video, `PtzCameraButtons.tsx`. Sim is camera preset 1, Driver preset 2 and Wheel preset 3. (`presets` in `ptz.json` changes
  which preset each recalls.) Auto moves to the preset
  after the one showing, then to the next one every minute (Sim → Driver → Wheel → Sim ...). One button is active at a
  time; Sim is active until another is pressed. Pressing the active button sends its preset again (useful if someone
  moved the camera by hand). A line under the buttons says when the agent or camera can't be reached, and on Auto
  which shot is showing and when the next one starts.
- **Admin > Lighting Control > PTZ Camera** (`PtzCameraTest.tsx`): each paired agent's camera report (set up or not,
  protocol, whether the last command reached the camera, the error, the shot and latency), the same four buttons, and
  a test of presets 1-9 (Go to, Save) and Home.
- **On the Mac**: `racingcoach-lighting ptz status|sim|driver|wheel|recall N|store N|home` talks to the camera
  straight from `ptz.json`, without the website or the running agent.

## How it works

- `src/lib/ptz/cameraModel.ts` (pure, shared by the site and the agent): the state is `{ selection, autoStart,
  startedAtMs, holdMs }`. Auto runs no timer on the server: `shotAt(state, now)` works the shot out from the clock, so
  the agent and the page agree without telling each other. The agent corrects for the Mac's clock with the stream's
  heartbeats.
- `POST /api/admin/ptz` `{ selection }` puts a `camera.changed` event (source `control`) on the account's lighting
  stream; `{ command: { action: 'recall' | 'store' | 'home', preset } }` puts a `camera.command` event, which the agent
  ignores once it's more than 10 s old, so a reconnecting agent never moves the camera for an old press. The state is
  in every lighting snapshot, so an agent that starts or reconnects moves the camera to the right shot. `GET` answers
  the state, the server's time and each agent's camera report (from its heartbeat, `camera`). Admins only, through
  `lightingAdmin()`; `LIGHTING_CONTROL=off` turns it off with the lights.
- The state is kept in the server's memory, like the rest of the lighting hub: a deploy or restart puts it back to Sim
  (and the agent moves the camera there).
- Camera events never count as telemetry and never change the lights.

## Protocols (`ptz.json`)

| `protocol` | Default port | For |
|---|---|---|
| `visca-ip` | 52381 (UDP) | Sony's VISCA over IP, with its 8-byte header: Sony, BirdDog and many others |
| `visca-udp` | 1259 (UDP) | Plain VISCA in UDP packets: PTZOptics, Marshall, AVer, most NDI\|HX cameras |
| `visca-tcp` | 5678 (TCP) | Plain VISCA over TCP: PTZOptics and others |
| `http` | 80 | A URL per command; defaults are PTZOptics' `/cgi-bin/ptzctrl.cgi?ptzcmd&poscall&{preset}` (`posset`, `home`) |

Other fields: `host` (required), `port`, `presets` (which camera preset each shot recalls, e.g.
`{ "sim": 4, "driver": 1, "wheel": 2 }`; a shot left out keeps the site's number, Sim 1, Driver 2, Wheel 3; use it when
the camera's presets are already saved for something else, such as another Stream Deck's keys), `presetOffset` (-1, 0 or 1; -1 for cameras that number presets from 0),
`timeoutMs` (default 3000), `enabled` (false turns the camera off), and for `http` an `http` object with `recall`,
`store`, `home` URL templates (`{host}` and `{preset}` are filled in) and an optional `username`/`password`, sent only when the camera asks, as it asks: HTTP Digest (MD5 or SHA-256, as newer PTZOptics firmware wants) or Basic.

## PTZOptics

PTZOptics cameras (Move, Link, SE, Studio, 20X/30X ...) take HTTP-CGI commands, which `"protocol": "http"` sends by
default (`/cgi-bin/ptzctrl.cgi?ptzcmd&poscall&N`, `posset`, `home`), with presets numbered as in the camera's own web
page and remote (no `presetOffset`):

```json
{ "protocol": "http", "host": "192.168.1.60" }
```

When the camera's web page has HTTP authentication turned on, add `"http": { "username": "admin", "password": "..." }`
(PTZOptics' default login is admin/admin; change it). VISCA works too: `"protocol": "visca-tcp"` (port 5678) or
`"protocol": "visca-udp"` (port 1259). Presets are saved in the camera's web page (aim it, then Set on a preset number),
with the IR remote (aim, then Preset + number), or from the Admin page's PTZ Camera tab (Save 1, 2, 3).

## Set up on the Mac

1. **Update the agent.** The agent runs from the repository, so `git pull` in the repository on the Mac. Version 0.3.0
   or later has the camera (`racingcoach-lighting` with no arguments prints the version).
2. **Give the camera a fixed address.** In the router, reserve an IP address for the camera (e.g. `192.168.1.60`), or
   set a static one in the camera's own web page. Check the Mac reaches it: `ping 192.168.1.60`.
3. **Turn on the camera's control protocol** in its web page (often under Network or Control): VISCA over IP for Sony
   and BirdDog, VISCA over UDP/TCP or HTTP-CGI for PTZOptics and similar. Note the port it shows.
4. **Aim and save the three presets.** With the camera's remote or web page, point it at the sim and save Preset 1,
   at the driver and save Preset 2, at the wheel and save Preset 3. (You can also do this from step 7: aim the camera,
   then Save 1, Save 2, Save 3.)
5. **Write `ptz.json`** in `~/Library/Application Support/RacingCoachLighting/` (beside `config.json`):

   ```bash
   cat > ~/Library/Application\ Support/RacingCoachLighting/ptz.json <<'EOF'
   { "protocol": "http", "host": "192.168.1.60" }
   EOF
   chmod 600 ~/Library/Application\ Support/RacingCoachLighting/ptz.json
   ```

   That's a PTZOptics camera (see PTZOptics above). Use `visca-ip` for Sony/BirdDog, or `visca-udp`/`visca-tcp`; add `"port": ...` when it
   isn't the default. For HTTP with a password:
   `{ "protocol": "http", "host": "192.168.1.60", "http": { "username": "admin", "password": "..." } }`.
6. **Test from the Mac**, without the website:

   ```bash
   racingcoach-lighting ptz status     # the settings it read
   racingcoach-lighting ptz sim        # preset 1
   racingcoach-lighting ptz driver     # preset 2
   racingcoach-lighting ptz wheel      # preset 3
   ```

   "No answer from the camera": wrong protocol or port, or control is off on the camera. If each button goes to the
   *previous* preset's position, the camera numbers presets from 0: add `"presetOffset": -1`.
7. **Restart the agent** so it reads `ptz.json`: `launchctl kickstart -k gui/$(id -u)/app.racingcoach.lighting`. The
   log (`~/Library/Logs/RacingCoachLighting/agent.log`) says `PTZ camera: <protocol> (ptz.json)`.
8. **Test from the website**: Admin > Lighting Control > PTZ Camera. The agent should show Online and "Camera set up";
   press Go to 1, 2, 3, then Sim, Driver, Wheel and Auto.
9. **Live Racing**: with your OBS stream live, pick OBS live or Split view; the buttons are above the video.

If the agent isn't paired yet, follow MAC_INSTALL.md first (`lighting-agent/install.sh`, `racingcoach-lighting pair`).

## Tests

`npm run test:ptz`: the model, the hub's events and snapshot, `ptz.json`, VISCA packets, the camera against stand-in
cameras (VISCA over IP, UDP, TCP and HTTP), and the controller (Auto's turns, expired commands, failures, the runtime).
