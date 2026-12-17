# Stream Deck Lighting Profile

Two ways to put the sim room's lights on a Stream Deck, with the same 32-key layout (below):

- **The RacingCoach Lighting plugin** (recommended): one plugin for the Mac's Stream Deck and the sim PC's. Its keys
  light up with what's in force (the scene, the mode, a test running, a zone's color), the Status key shows the agent's
  health, and the Brightness action works on a dial. The sim PC's deck reaches the agent on the Mac over the home
  network. See [The plugin](#the-plugin).
- **The button apps** (the first proof of concept, still working, Mac only): one small app per key, each running a
  `racingcoach-lighting` command. See [The button apps](#the-button-apps).

## The plugin

`streamdeck-plugin/` (no npm packages; Stream Deck runs it with its own Node 24, as the RacingCoach OBS plugin does).
It needs Stream Deck 6.9 or later, on macOS 12+ or Windows 10+.

### Build it

On the Mac, in the repository:

```bash
npm run streamdeck:build
```

This writes `streamdeck-plugin/dist/`:

- `app.racingcoach.lighting.streamDeckPlugin`: the plugin. Double-click it to install it (on the Mac and on the PC).
- `RacingCoach Lighting (XL).streamDeckProfile` and `RacingCoach Lighting (Plus XL).streamDeckProfile`: the 32-key
  layout, already made of plugin keys, for a Stream Deck XL or a Stream Deck + XL. Double-click the one for the
  deck to import it.

### The LED Lights folder

`RacingCoach LED Lights Folder (XL|Plus XL).streamDeckProfile` is a profile with one key, an **LED Lights** folder, to
copy into any profile: import it, right-click the folder key and **Copy**, go to your own profile, right-click an empty
key and **Paste**, then delete the imported profile. Inside the folder every key shows its LED Lights icon from Lovable
(`streamdeck-plugin/icons/`, built into the plugin as `imgs/led/`): a white ring while it's in force, a badge with the
level on Brighter and Dimmer, a health dot on Status, dimmed with a red dot while the agent can't be reached. Exit
(Stream Deck's back to parent folder) is at the top left, and Room Perimeter is left out (its zone is still reached by
a Zone key of your own):

| | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 |
|---|---|---|---|---|---|---|---|---|
| **1** | Exit | Automatic | Manual | Test Mode | Disabled | Status | Lighting Page | Restore Defaults |
| **2** | Race | Garage | Broadcast | Night | White | Blue | Red | Scene Off |
| **3** | Cockpit | Monitor | Engineer | Pedals | Display Wall | Green | Amber | Purple |
| **4** | All On | All Off | Dimmer | Brighter | Pit Limiter Test | Yellow Flag Test | Red Flag Test | Restore Baseline |

Yellow Flag Test tries the meatball flag's look (in Race Mode: the strand in white and orange quarters, swapping every
second; docs/lighting/README.md), as well as the yellow flag rule when that's enabled. Red Flag Test tries the
checkered flag's look (in Race Mode: every LED white, off, white, off, swapping every second), shown over the red flag
rule's. Green, Amber, White, Display Wall, Blue and Purple try the green flag (dark and light green), debris flag
(red and yellow), white flag (white and off, still), black flag (red, off, white), blue flag (blue, blue, orange) and
the session's fastest lap (purple and off, for 4 s), each LED by LED in Race Mode; they keep their names and icons, and
the Display wall zone is reached with `racingcoach-lighting zone wall`.

It's written in Stream Deck 7's own profile format (`folderProfileFiles` in `streamdeck-plugin/src/profile.ts`;
`FOLDER_ROWS` is the layout). Any plugin key can take an icon in its settings (**Icon**).

### On the Mac

The agent must be installed and running (`docs/lighting/MAC_INSTALL.md`, steps 1–3). Install the plugin and the
profile. With no address set, the plugin uses the agent on this Mac (127.0.0.1:8750, with the local token read from
`~/Library/Application Support/RacingCoachLighting/local-token`): no pairing.

### On the sim PC (or any other computer)

1. Copy the `.streamDeckPlugin` and the profile to the PC and double-click each.
2. On the Mac, run `racingcoach-lighting deck pair`. It prints a code (valid 10 minutes, once) and the Mac's
   addresses, and the agent starts listening on the home network (port 8751). If macOS asks whether `node` may accept
   incoming connections, allow it.
3. On the PC, in Stream Deck, click any RacingCoach Lighting key. Under **Lighting agent** type the Mac's address and
   the code, and press **Pair**. Every key on that PC uses the pairing (it's the plugin's, not a key's).

Give the Mac a fixed address (a DHCP reservation) or use its `.local` name. `racingcoach-lighting deck list` shows the
paired decks and when each was last used; `racingcoach-lighting deck remove <id>` revokes one at once, and its keys show
**Pair again**.

### The actions

| Action | Settings | Lit while |
|---|---|---|
| Mode | Automatic, Manual, Test, Disabled | it's the mode |
| Scene | any scene of the configuration | it's the scene (and not all off) |
| Zone | a zone; toggle, on or off | the zone is on (the key shows its color) |
| Color | a color | every unprotected zone is that color |
| Brightness | brighter, dimmer, or a level; dial step | a set level is the brightness |
| All On / Off | off, on or toggle | the lights are in that state |
| Test Event | pit limiter, yellow, red, green, checkered, debris, white, black or blue flag, or fastest lap | that test is on |
| Restore | baseline or defaults | |
| Status | | green: all well; amber: the site or a controller is out; red: the agent can't be reached |
| Lighting Page | | |

Each key's Title setting replaces its name (`\n` for a new line). On a dial, Brightness turns the master brightness and
a press turns all the lights off and on. While the agent can't be reached every key is dimmed with a red dot, and a
press shows Stream Deck's alert. The Status and Lighting Page keys open the agent's local page on the Mac, and
Lighting Control on RacingCoach.app elsewhere.

### How it connects

- The plugin holds one connection to the agent, `GET /events`, which sends the keys' state
  (`lighting-agent/lib/deckState.ts`) at once and whenever it changes. A press is one POST to the same API the CLI
  uses. It reconnects by itself, and again when the computer wakes.
- The home network API (`startLanApi`, port 8751) starts only once a deck is paired or a code is asked for. It takes
  requests only from home network addresses and never from a browser (any `Origin` is refused), and only with a deck
  token: the local token never leaves the Mac. Deck tokens are kept as SHA-256 hashes in `decks.json`; managing decks
  is only possible on the Mac. The connection is plain HTTP on the home network, so anyone on that network who
  captured a token could change the lights, and nothing else; remove and pair again if that's a worry.

### Troubleshooting

| Symptom | Check |
|---|---|
| Status says **Agent offline** on the PC | The Mac is awake and the agent runs (`racingcoach-lighting status`); `racingcoach-lighting deck list` shows the deck; the Mac's firewall lets `node` accept connections |
| **Couldn't reach the Mac** when pairing | The address (try the IP if the `.local` name fails); run `deck pair` again first, so the agent is listening |
| **Pair again** | The deck was removed, or `decks.json` was deleted: pair it again |
| **Agent not installed** on the Mac | The local token file is missing: install the agent |
| The plugin's own log | Stream Deck's plugin logs (`~/Library/Logs/ElgatoStreamDeck/` on the Mac, `%appdata%\Elgato\StreamDeck\logs\` on Windows) |

## The button apps

A Stream Deck XL (32 keys, 4 rows of 8) on the Mac controls the sim room's lighting through the
`racingcoach-lighting` command. Each key runs one command against the running agent on `127.0.0.1:8750`. The commands
use the local token in `~/Library/Application Support/RacingCoachLighting/local-token`, so no key holds a password.

### Setting it up

The agent must be installed and running first (`docs/lighting/MAC_INSTALL.md`, steps 1–3).

1. Make the button apps:

   ```bash
   racingcoach-lighting streamdeck install
   ```

   This creates `~/Applications/RacingCoach Lighting Buttons/` with:
   - 32 small apps, `01 Automatic.app` to `32 Lighting Page.app`. Each is an AppleScript applet that runs its command
     with no Terminal window and no Dock icon.
   - `Icons/`, with a 144×144 key icon for each key in its color.
   - `Layout.txt`, which says which app goes on which key.

   The zone keys use your installation's zones: the running agent's configuration, else `config.json`, else the
   defaults. Run the command again after adding or renaming zones. It rebuilds the folder from scratch, so remove the
   old keys' actions in Stream Deck first if their names changed.
2. Open **Stream Deck** and make a new profile: **Preferences > Profiles > +**, named "RacingCoach Lighting".
3. For each key in `Layout.txt`:
   1. Drag **System > Open** from the action list onto the key.
   2. Under **App / File**, click **Choose** and pick that key's app in `~/Applications/RacingCoach Lighting Buttons`.
   3. Type its **Title**, e.g. "Race". Use a short one: two lines of about 8 letters fit.
   4. Click the key image in the action's settings, choose **Set from File**, and pick the icon of the same name in
      `Icons/`.
4. Press **Status**. A notification shows the mode, scene, any racing event in force, the brightness, the site
   connection and how many controllers are online.

The first time a button app runs, macOS may ask whether to allow it. Allow it once. If a key does nothing, run its
command in Terminal (see `Layout.txt`) to see the error.

To remove the apps, run `racingcoach-lighting streamdeck uninstall`. It only deletes a folder that
`streamdeck install` made.

#### Without the apps

Any key can instead run a Shortcuts shortcut:

1. In **Shortcuts**, make a shortcut with one **Run Shell Script** action holding the full command, e.g.
   `RC_LIGHTING_BUTTON=1 ~/.local/bin/racingcoach-lighting scene race`.
2. In Stream Deck, put **System > Shortcut** on the key and pick that shortcut.

Shortcuts starts more slowly than an applet.

### Feedback

A key has no screen to print to, so:

- **Failures always show a notification.** The apps set `RC_LIGHTING_BUTTON=1`. Examples: the agent isn't running,
  there's no such scene, or a test event has no enabled rule.
- **`--notify` also shows the answer.** The Status, test and Restore Defaults keys use it.

The lights themselves show that the other keys worked.

## The layout

| | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 |
|---|---|---|---|---|---|---|---|---|
| **1 Modes** | Automatic | Manual | Test Mode | Disabled | All On | All Off | Dimmer | Brighter |
| **2 Scenes** | Race | Garage | Broadcast | Night | White | Blue | Red | Scene Off |
| **3 Zones** | Cockpit | Monitor | Perimeter | Engineer | Pedals | Wall | Green | Amber |
| **4 Tests** | Pit Limiter Test | Yellow Flag Test | Red Flag Test | Purple | Restore Baseline | Restore Defaults | Status | Lighting Page |

What each key does:

- **Modes:**
  - `mode automatic|manual|test|disabled`.
  - `all-on`, `all-off`.
  - `brightness decrease|increase`: the master brightness in steps of 10%.
- **Scenes:** `scene <id>`. Picking a scene drops the manual changes made on top of the old one, except for protected
  zones.
- **Zones:** `zone <id> toggle` for the first six zones of the configuration. A disabled zone (not wired yet) gets a
  key too, but nothing is sent to it until it's enabled.
- **Colors:**
  - `color RRGGBB[WW]` puts every enabled, unprotected zone in one color, on top of the scene. The pedals and the
    engineer's light are protected, so color keys leave them alone.
  - A scene key or Restore Defaults undoes a color key.
- **Tests:**
  - `test pit-limiter toggle` and `test flag yellow|red toggle`.
  - Each press turns the simulated event on, or off again.
  - They're local tests: they never touch the live race data.
  - They follow the same rules as live events: Automatic and Test modes show them, Manual and Disabled don't.
  - They end on their own after 5 minutes (`testEventMaxMs`).
  - The flag rules are off until their source in the collector is verified. A flag test notifies you that no enabled
    rule follows it, until you turn the rule on under **Lighting Control > Configuration**.
  - Restore Baseline ends every test at once.
- **Restore Defaults:** Automatic mode, the start scene, no manual changes, the configured brightness.
- **Status:** the notification described under Setting it up.
- **Lighting Page:** the agent's local page in the browser.

`racingcoach-lighting streamdeck list` prints the layout with your own zones. The Admin page's **Stream Deck** tab shows
it with the default zones. Both come from `src/lib/lighting/streamDeckLayout.ts`, which the agent's tests check: 32
keys, one per position, and every command one the agent accepts.

## Latency

A key press takes:

- the applet starting: about 0.2–0.5 s;
- the command's Node start: about 0.1–0.2 s;
- the agent's change to the controller: tens of ms (README, Measured latency).

That's fine for scenes and modes. Racing events never go through a key; they arrive over the agent's own connection.

## Tests

`npm run test:streamdeck-plugin`: pairing, the home network API's guards, the state stream, the keys, the profile, and
the compiled plugin end to end against a stand-in for the Stream Deck app and a real agent API with mock controllers.
`npm run test:lighting-agent` still covers the button apps' layout.
