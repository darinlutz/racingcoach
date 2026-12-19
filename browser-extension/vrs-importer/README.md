# RacingCoach VRS Importer (Chrome extension)

Imports the expert lap open in your own Virtual Racing School Driving Analyzer into RacingCoach.app's Expert Reference
Library (Admin > Expert References), at the resolution you pick. It's Method A of `docs/expert-references.md`'s
importer, approved by VRS for the site owner's use. It isn't part of the website's build (`.dockerignore` excludes it)
and isn't published to the Chrome Web Store.

## Install

1. In Chrome (version 111 or later), open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Choose **Load unpacked** and pick this folder, `browser-extension/vrs-importer`.
4. Pin **RacingCoach VRS Importer** to the toolbar (the puzzle piece icon, then the pin).
5. Optional: its **Options** (right-click the icon) choose where laps open: RacingCoach.app (the default) or
   Local development (`http://localhost:3000`, for testing the website on this computer).

Admin > Expert References > Import Expert Lap then shows the Browser extension panel as **Installed** (reload that page
once after installing). After changing a file here, press the extension's reload button in `chrome://extensions`, then
reload the VRS and RacingCoach tabs.

## Use

1. Sign in to VRS as usual and open the expert lap in the Driving Analyzer. Let its telemetry charts load. If the page
   was already open before the extension was installed or reloaded, reload the page.
2. Click the extension's icon. It shows the lap it saw the page load: the page, the page's own telemetry request (its
   sample count and stretch of the lap) and the lap's length when the page loaded the whole lap.
3. Choose **iRacing** or **Le Mans Ultimate** for this lap. Only iRacing uses the automatic car and track ID matches. Pick the resolution from Overview (10 m), Standard (5 m), Detailed (2 m), Precision (1 m, the default) or Ultra
   (0.5 m), or a custom sample count. Presets need the lap's length; until the page has loaded the whole lap, only a
   custom count is offered (4,000 is what has been tested with VRS). At most 20,000 samples.
4. Press **Import to RacingCoach**. The extension asks VRS for the whole lap once, at that sample count, then for the
   session's laps (`getLaps`, for the lap's weather and conditions) and setups (`getCarSetups`, for the lap's setup), and opens RacingCoach's Import Expert Lap tab in a
   new tab with the preview and the conditions filled in.
5. In RacingCoach, check the preview, pick the car and track (always your choice; suggestions are only suggestions),
   fill in the expert and permissions, check the conditions (each says where it came from; add what VRS doesn't give,
   such as track usage), and press Import. Nothing is saved until you do. The Import History
   records it as a browser extension import with the sample count asked for and the count VRS returned.

If anything goes wrong, the manual method still works: save the `getTelemetryJsonString` response (DevTools > Network)
and drop the file on the Import Expert Lap tab.

## How it works, and what it never does

| Part | Where it runs | What it does |
|---|---|---|
| `vrs-hook.js` | The Driving Analyzer page itself (Chrome's MAIN world; self-contained, as Chrome injects a file once per page), `https://app.vrs.racing/*` only (the Driving Analyzer is `https://app.vrs.racing/#/DrivingAnalyzer/…`) | Notices the page's own `getTelemetryJsonString` request and VRS's answer. On Import, sends that same request again from the page, with only its last three integers (`start\|end\|count`) changed to `0\|2147483647\|<samples>`, then `getLaps` and `getCarSetups` for the same session, which it builds itself from that request (`sessionRequest`), both to the same address with only GWT's own headers (`Content-Type`, `X-GWT-Permutation`, `X-GWT-Module-Base`). Any other request body is refused. |
| `vrs-bridge.js` | The Driving Analyzer's tab (the extension's isolated world) | Keeps what the hook saw, answers the popup, and on Import passes VRS's answer to the background worker. |
| `background.js` | The extension's service worker | Holds that one answer for up to 10 minutes (in memory and Chrome's in-memory session storage, never on disk), opens RacingCoach's Import Expert Lap tab, and gives the answer to that tab once. Makes no network requests at all. |
| `site-bridge.js` | RacingCoach's `/admin/expert-references` page, at the addresses in Options only | Tells the page the extension is installed, and hands it the lap with `window.postMessage` to the page's own origin. |
| `popup.*`, `options.*` | The toolbar popup and options page | Show the lap and the presets; pick RacingCoach's address. |
| `vrs-rpc.js` | Shared, pure | Reads and rewrites the request's last three integers, the presets, the lap's length from VRS's `offset` channel, and checks VRS's answer starts `//OK`. |

- **Your VRS sign-in stays in your browser.** The repeated request is the page's own call to VRS, made by the page, so
  Chrome sends VRS's cookies to VRS as it always does. The extension never reads cookies (it has no `cookies`
  permission and no script touches `document.cookie`), never keeps or forwards request headers beyond GWT's three,
  and sends nothing to RacingCoach itself: the lap reaches RacingCoach only through your signed-in RacingCoach page,
  as a file you had dropped would, and only the response text and the Driving Analyzer's address go with it.
- **Only after you press Import.** Two requests per press (the lap, and its session's laps for the conditions), never retried, never raised past the count you picked or
  20,000 samples. No catalogue browsing, no other laps, nothing in the background. If VRS refuses or limits the
  request, the extension says so and stops.
- **Permissions:** `storage` (the Options choice, and the waiting lap in session storage), and host access to
  `https://app.vrs.racing/*` only. Content scripts run only on the Driving Analyzer and on RacingCoach's Expert
  References page.
- **RacingCoach's side:** the page takes the lap only from its own window and origin, previews it like any upload
  (Admins only; anyone else gets 404), and saves it private to you unless you share it with the other Admins.

## Not verified yet

The request's shape was seen on 2026-12-10 (0.1.2): `getTelemetryJsonString(Key, Key, int, int, int, Set<String>)`,
the three ints being `start|end|count` and the Set the channels asked for, so the ints aren't the body's last tokens;
`samplingTokens` in `vrs-rpc.js` finds them from the declared parameter types. A whole-lap answer at a count VRS
accepts beyond 4,000 hasn't been seen yet. If the popup says the page's request isn't one this version understands,
save the request payload from DevTools (Network > the `getTelemetryJsonString` call > Payload, without cookies or
headers) so `vrs-rpc.js` can be updated. Tests: `npm run test:expert-references` (the helpers and the page hook on a stand-in
XMLHttpRequest).
