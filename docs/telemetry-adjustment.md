# Telemetry adjustment and the rotary encoder

The collector moves the driver's Target Lap (its brake, throttle, gear changes, focus area targets and brake beeps) sooner or later on track. Ten profiles from collector 1.155.0 (five in 1.154.0), in order, shown with their feet from Target, e.g. `Cold 1 (-20)`:

| Index | Profile | Color | Target Lap |
| --- | --- | --- | --- |
| 0 | Wet | blue `#3B8BFF` | 25 ft sooner |
| 1 | Cold 1 | blue | 20 ft sooner |
| 2 | Cold 2 | blue | 15 ft sooner |
| 3 | Warm 1 | cyan `#22D3EE` | 10 ft sooner |
| 4 | Warm 2 | cyan | 5 ft sooner |
| 5 | Target (the default) | green `#2EB872` | as driven |
| 6 | Push 1 | orange `#FF8A1F` | 5 ft later |
| 7 | Push 2 | orange | 10 ft later |
| 8 | Push + | red `#EF4444` | 15 ft later |
| 9 | Push + 2 | red | 20 ft later |

1.154.0's Cold, Warm, Push and Push Plus are read, in `collector.json` and by the site, as the ones with the same distance: Cold 1, Warm 1, Push 2 and Push +.

## Design

- **One state**: `TelemetryAdjuster` (collector Core, pure), held by `CollectorEngine.Adjuster`. Every input calls it: the encoder's Increase and Decrease hotkeys, the card in Manage Overlays, Reset, and the startup profile. Nothing else keeps a profile or a count, so the encoder always steps from the profile that's on. Changes happen under a lock, one at a time, in order; reading `Current` takes no lock, as the telemetry thread and the overlays read it all the time. At Wet and Push + 2 a further turn does nothing at all: no apply, log line, or message to the site. When applying throws, the profile from before stays on and the card says it couldn't be applied
- **Hotkeys**: `AdjusterHotKeys` (Core, pure) holds the three (Increase, Decrease, Reset) and their state; 1.154.0's hotkeys that picked a profile directly, and Target Telemetry's buttons, are gone; `WindowsHotKeys` (`MainWindow.TelemetryAdjuster.cs`) registers them with Windows' `RegisterHotKey` and `MOD_NOREPEAT`, so they arrive with the sim in front, in order, once per press, with no debounce. Refused: keys another action has, F12 (Windows'), Ctrl+Alt+Shift+E (Live Engineer's), typing keys without Ctrl or Alt, and ones another app registered, which leaves the old keys in place. Bare F1-F11 are allowed with a warning, as the simulator stops getting them
- **The source is the hotkey, not the device**: Windows doesn't say what pressed a key, so `rotaryEncoder` means the Increase or Decrease hotkey (`directHotkey` only comes from 1.154.0)
- **The overlay's note**: Target Telemetry shows the profile where the In-Car AI Coach's messages go. A message takes its place while it shows; a change meanwhile shows the new profile for half a second (`_adjustedNote`), then the message again
- **Picking Target on the card** also loads the Target Lap again from the site, as it always did; turning through it, or Reset, doesn't

## Settings

`telemetryAdjuster` in `%APPDATA%\RacingCoach\collector.json`, all optional, so a file from before 1.154.0 behaves as it did: `rotaryEnabled` (false), `hotKeys` (only the changed ones, by action: `increase`, `decrease`, `reset`; `""` is none), `startup` (`target`, the default; `last`; `cold`, which is Cold 1), `lastProfile`. Values that make no sense fall back to the defaults with an error in the activity log.

## RacingCoach.app

A change sends the next live update (`POST /api/collector/live`, upload key) at once, and every live update carries the latest:

```json
"telemetryAdjustment": { "event": "telemetryAdjustmentChanged", "previousProfile": "Target", "currentProfile": "Push 1",
  "profileIndex": 6, "source": "rotaryEncoder", "direction": "increase", "sequence": 7, "timestamp": "2027-01-01T12:30:00.250Z" }
```

So the site is right again with the first update after an outage, and quick turns go as one. It's one way: the Live Racing page shows the profile (`TelemetryAdjustmentBadge.tsx`, `src/lib/telemetryAdjustment.ts`) and can't change it, so no stale page can overwrite the collector's. `webUI` is reserved for a control there. Live updates only go while a simulator session is running; the hotkeys need neither a simulator nor the internet. A change that couldn't be sent is logged once, and again when it gets through.

## Setting up an encoder with SimHub

Manage Overlays > Telemetry Adjustment has the same steps under SimHub Setup Guide, with the driver's own hotkeys in them.

1. In the collector, open **Manage Overlays**, find **Telemetry Adjustment** and turn on **Rotary Encoder Controls**. Increase (F13), Decrease (F14) and Reset (F15) should each say **Registered**.
2. Press **Test Clockwise** and **Test Counter-Clockwise**. They press the real keys, so if the profile moves, everything from Windows on works.
3. In SimHub, enable the **Keyboard Emulator** plugin (its mappings are under Controls and Events).
4. Add a mapping, turn the encoder one click clockwise so SimHub picks up that input, and give it the Increase key, as a short press.
5. The same counter-clockwise, with the Decrease key; and, if you like, the encoder's push button with the Reset key.
6. Turn the encoder one click at a time. **Last received input** shows each key as it arrives, and the profile moves once per click. It stops at Wet and at Push + 2.

Keyboards have no F13-F24, which is why they're the defaults. SimHub offers F13 to F15. To use others, pick keys it does offer that no app uses (Ctrl+Alt+Shift with a letter), and set the same ones in the collector: press a hotkey's button there, then the keys.

| What you see | Why |
| --- | --- |
| Nothing under Last received input | SimHub isn't sending the key: check its mapping and that the plugin is on. If the simulator runs as administrator, run SimHub and the collector as administrator too |
| Another app is using these keys | Pick others in both places |
| One click moves two profiles | The encoder sends two pulses per click: set its type in the wheel's or button box's own software |
| One click in two does nothing | The same, the other way round, or SimHub holds the key too long: use a short press |

## Tests

`npm run test:collector-core` (`TelemetryAdjusterTests`, `AdjusterHotKeysTests`), `npm run test:coaching` (the live update), and `.github/workflows/collector-window.yml`, which opens the collector's real window on Windows, presses F13, F14 and F15 as SimHub does, opens Target Telemetry for its notes and the incident flash, and keeps pictures of the card, the overlay and an unsigned build. Only a person can try a physical encoder.
