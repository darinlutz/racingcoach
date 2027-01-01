# Telemetry adjustment and the rotary encoder

The collector moves the driver's Target Lap (its brake, throttle, gear changes, focus area targets and brake beeps) sooner or later on track. Five profiles, in order:

| Index | Profile | Color | Target Lap |
| --- | --- | --- | --- |
| 0 | Cold | blue `#3B8BFF` | 20 ft sooner |
| 1 | Warm | cyan `#22D3EE` | 10 ft sooner |
| 2 | Target (the default) | green `#2EB872` | as driven |
| 3 | Push | orange `#FF8A1F` | 10 ft later |
| 4 | Push+ (Push Plus) | red `#EF4444` | 15 ft later |

## Design

- **One state**: `TelemetryAdjuster` (collector Core, pure), held by `CollectorEngine.Adjuster`. Every input calls it: the direct hotkeys (keyboard or Stream Deck), the encoder's Increase and Decrease, the collector's and Target Telemetry's buttons, Reset, and the startup profile. Nothing else keeps a profile or a count, so the encoder always steps from the profile that's on. Changes happen under a lock, one at a time, in order; reading `Current` takes no lock, as the telemetry thread and the overlays read it all the time. At Cold and Push+ a further turn does nothing at all: no apply, log line, or message to the site. When applying throws, the profile from before stays on and the card says it couldn't be applied
- **Hotkeys**: `AdjusterHotKeys` (Core, pure) holds the eight and their state; `WindowsHotKeys` (`MainWindow.TelemetryAdjuster.cs`) registers them with Windows' `RegisterHotKey` and `MOD_NOREPEAT`, so they arrive with the sim in front, in order, once per press, with no debounce. Refused: keys another action has, F12 (Windows'), Ctrl+Alt+Shift+E (Live Engineer's), typing keys without Ctrl or Alt, and ones another app registered, which leaves the old keys in place. Bare F1-F11 are allowed with a warning, as the simulator stops getting them
- **The source is the hotkey, not the device**: Windows doesn't say what pressed a key, so `rotaryEncoder` means the Increase or Decrease hotkey and `directHotkey` one of the five
- **Picking Target directly** also loads the Target Lap again from the site, as it always did; turning through it, or Reset, doesn't

## Settings

`telemetryAdjuster` in `%APPDATA%\RacingCoach\collector.json`, all optional, so a file from before 1.154.0 behaves as it did: `rotaryEnabled` (false), `hotKeys` (only the changed ones, by action: `selectCold` ... `selectPushPlus`, `increase`, `decrease`, `reset`; `""` is none), `startup` (`target`, the default; `last`; `cold`), `lastProfile`. Values that make no sense fall back to the defaults with an error in the activity log.

## RacingCoach.app

A change sends the next live update (`POST /api/collector/live`, upload key) at once, and every live update carries the latest:

```json
"telemetryAdjustment": { "event": "telemetryAdjustmentChanged", "previousProfile": "Target", "currentProfile": "Push",
  "profileIndex": 3, "source": "rotaryEncoder", "direction": "increase", "sequence": 7, "timestamp": "2027-01-01T12:30:00.250Z" }
```

So the site is right again with the first update after an outage, and quick turns go as one. It's one way: the Live Racing page shows the profile (`TelemetryAdjustmentBadge.tsx`, `src/lib/telemetryAdjustment.ts`) and can't change it, so no stale page can overwrite the collector's. `webUI` is reserved for a control there. Live updates only go while a simulator session is running; the hotkeys need neither a simulator nor the internet. A change that couldn't be sent is logged once, and again when it gets through.

## Setting up an encoder with SimHub

Manage Overlays > Telemetry Adjustment has the same steps under SimHub Setup Guide, with the driver's own hotkeys in them.

1. In the collector, open **Manage Overlays**, find **Telemetry Adjustment** and turn on **Rotary Encoder Controls**. Increase (F13), Decrease (F14) and Reset (F15) should each say **Registered**.
2. Press **Test Clockwise** and **Test Counter-Clockwise**. They press the real keys, so if the profile moves, everything from Windows on works.
3. In SimHub, enable the **Keyboard Emulator** plugin (its mappings are under Controls and Events).
4. Add a mapping, turn the encoder one click clockwise so SimHub picks up that input, and give it the Increase key, as a short press.
5. The same counter-clockwise, with the Decrease key; and, if you like, the encoder's push button with the Reset key.
6. Turn the encoder one click at a time. **Last received input** shows each key as it arrives, and the profile moves once per click. It stops at Cold and at Push+.

Keyboards have no F13-F24, which is why they're the defaults. If SimHub doesn't offer them, pick keys it does offer that no app uses (Ctrl+Alt+Shift with a letter), and set the same ones in the collector: press a hotkey's button there, then the keys.

| What you see | Why |
| --- | --- |
| Nothing under Last received input | SimHub isn't sending the key: check its mapping and that the plugin is on. If the simulator runs as administrator, run SimHub and the collector as administrator too |
| Another app is using these keys | Pick others in both places |
| One click moves two profiles | The encoder sends two pulses per click: set its type in the wheel's or button box's own software |
| One click in two does nothing | The same, the other way round, or SimHub holds the key too long: use a short press |

## Tests

`npm run test:collector-core` (`TelemetryAdjusterTests`, `AdjusterHotKeysTests`), `npm run test:coaching` (the live update), and `.github/workflows/collector-window.yml`, which opens the collector's real window on Windows, presses F13, F14 and F15 as SimHub does, and keeps pictures of the card and an unsigned build. Only a person can try a physical encoder.
