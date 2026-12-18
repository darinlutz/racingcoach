# RacingCoach Live Radio: Real-Time AI Race Engineer

Two-way, low-latency voice between the driver and an ElevenLabs Agent (the AI Race Engineer) over WebRTC, on the Live Racing page's **Live Radio** tab. This document covers the Phase 1 implementation plan, the architecture, setup (including the **manual** ElevenLabs dashboard steps), security, testing, limitations and benchmarks.

Status: **Phase 1 is implemented** on branch `live-radio`. Phases 2–5 are planned below and not built yet.

---

## 1. Implementation plan

### 1.1 Existing functionality reused

| Need | Reused from |
|---|---|
| Live session data (position, gaps, laps, fuel, flags, weather, setup, events) | `readEngineerSnapshot` (`src/lib/liveRacing.ts`, in server memory, fed by the collector's `POST /api/collector/live`) |
| The facts in words for the agent | `engineerFacts` (`src/lib/raceEngineer.ts`), the Race Engineer's own prompt facts |
| Fuel plan, pit loss, pit exit projection | `fuelPlan`, `pitLoss`, `projectPitExit` (`src/lib/raceStrategy.ts`), `strategyInput` (`src/lib/raceStrategist.ts`) |
| Flags, corner names | `sessionFlag` (`src/lib/raceFlags.ts`), `trackPlace` + Track Data focus areas (`readTracks`) |
| ElevenLabs API key | `elevenLabsApiKey()` (`src/lib/elevenLabs.ts`, `ELEVENLABS_API_KEY` / `ELEVEN_LABS_API_KEY`) |
| Rate limiting, usage log, refunds | `aiRateLimit(request, 'liveRadio', user)` (`src/lib/rateLimits.ts`), new feature `liveRadio`, weight 1 |
| Emergency stop | `assertMeteredServicesOn()` before every token |
| Enable AI Features switch, units, language | `getEnableAiFeatures`, `getUnits`, `getLanguage`/`getDictionary` |
| Request body caps | `readJsonLimited` |
| Settings storage | `"SiteSettings"` JSON (key `live_radio`), like the Trackside Reporter's |
| Announcer playback on Live Racing | `playWav` in `LiveRacing.tsx`, now ducked by the Audio Communications Manager |

### 1.2 New components

- `src/components/liveRadio/LiveRacingTabs.tsx`: Live Timing | Live Radio tabs; both stay mounted so a conversation survives switching tabs; `?tab=radio` opens it.
- `src/components/liveRadio/LiveRadio.tsx`: connection panel, controls, quick radio, layout.
- `src/components/liveRadio/useLiveRadio.ts`: the connection (token, WebRTC session, heartbeats, contextual updates, client tools, latency, renewal/reconnect, devices, push to talk).
- `src/components/liveRadio/RadioWaveform.tsx`: driver and engineer waveforms from the SDK's real frequency data (flat when silent or disconnected).
- `src/components/liveRadio/RadioIntel.tsx`: Session Intelligence panel.
- `src/components/liveRadio/RadioTranscript.tsx`: radio log (timestamp, speaker, lap, corner, latency, tools, source; search, filter, expand, copy).
- `src/lib/audioComms.ts`: Audio Communications Manager (priorities; ducking and muting).
- `src/lib/liveRadio/`: `settings.ts`, `rules.ts`, `radioClient.ts` (pure); `elevenLabsAgent.ts`, `store.ts`, `snapshot.ts`, `tools.ts`, `context.ts` (server).
- `src/lib/liveRadioSchema.ts`: the `"LiveRadioSessions"` table.

### 1.3 API endpoints

| Route | Purpose |
|---|---|
| `POST /api/voice/conversation-token` `{ mode }` | Checks entitlement and minutes, rate limits, opens a session row, asks ElevenLabs for a single-use conversation token. Returns the token (never the key), the session ID, limits, and the context to send first. |
| `POST /api/voice/sessions/[id]` `{ report, end? }` | Heartbeat every 20 s (counters, latency samples) or end. Answers minutes left and `stop` when the session must end. |
| `POST /api/voice/tools` `{ sessionId, tool }` | The Engineering Tool Gateway: runs a read-only tool for the **signed-in** driver, only while their session is open. |
| `GET /api/voice/snapshot` | The Session Intelligence panel's data and the facts digest/context for contextual updates. |

All are signed-in only, `Cache-Control: no-store`, errors from the dictionaries.

### 1.4 Database changes

`racingcoach."LiveRadioSessions"` (`src/lib/liveRadioSchema.ts`, created by `ensureUserSchema`, additive): one row per connection: user (`ON DELETE CASCADE`), conversation ID, agent ID, tier, mode, profile, start / last heartbeat / end and reason, max seconds, connect time, turns, interruptions, tool calls and errors, latency samples (last 400), and ElevenLabs' own duration and cost once reconciled. **No audio and no transcript text.** In the privacy inventory under `aiUsage`, in the export (`logs/live_radio_sessions.csv`) and in erasure `STATEMENTS`.

No Redis: live telemetry is already held in this server's memory (one instance, like Live Racing), sessions and usage are in Postgres, and tool stats are in memory. A second web instance would need the live state shared first, which is the same constraint Live Racing already has.

### 1.5 ElevenLabs configuration

See §4 (manual steps). `scripts/liveRadioAgent.mjs` prints exactly what differs and the PATCH body. It changes nothing without `--apply`.

### 1.6 Collector changes

None in Phase 1: the radio is browser-based and the tools read what the collector already sends. Phase 4 adds a wheel/button-box push-to-talk via the collector (it already reads wheel buttons for Driver Radio, `WheelButtons.cs`).

### 1.7 Performance bottlenecks

- **Token**: about 0.2 s measured from the server. It runs in parallel with the agent check and the snapshot.
- **Tools**: answer from memory in well under 1 ms. The first read of a track's focus areas hits Postgres, then is cached for 60 s. The round trip is dominated by the browser→server hop.
- **The agent's LLM and TTS** dominate latency (`deepseek-v41-flash`, `eleven_v3_conversational` expressive mode). A turn that calls a tool adds an LLM step. Contextual updates let most questions be answered without a tool call.
- **Server memory**: one session row per connection; tool stats are a small map.

### 1.8 Security

See §5.

### 1.9 Dependencies

`@elevenlabs/react` **1.26.6** (exact; brings `@elevenlabs/client` 1.44.0 and LiveKit). Only the conversation is imported, on the Live Racing page.

### 1.10 Testing strategy

- `npm run test:live-radio` (in CI): settings parsing, entitlement order and limits, visibility, billing, latency statistics, the latency meter, radio states, renewal, transcript bounds, audio priorities, and the snapshot and all 13 tools fed by a **real** `recordLiveUpdate`. It asserts nothing is fabricated (tire wear, temps and forecast are reported unavailable) and that no tool takes a user from the model.
- `npm run test:privacy-rights` (the new table is covered by the inventory).
- Manual: §7.

---

## 2. Architecture

```
Browser (Live Radio tab)                       RacingCoach server                         ElevenLabs
───────────────────────                        ──────────────────                         ──────────
Connect ──POST /api/voice/conversation-token──▶ entitlement, rate limit, session row ──GET /v1/convai/conversation/token (xi-api-key)──▶
        ◀── token, sessionId, context ─────────
Conversation.startSession({ conversationToken, connectionType: 'webrtc' }) ═══════ WebRTC (LiveKit) audio ═══════▶ Agent (ASR → LLM → TTS)
sendContextualUpdate(context) ────────────────────────────────────────────────────────────────────────────────▶
agent calls client tool ◀─────────────────────────────────────────────────────────────────────────────────────
        ──POST /api/voice/tools {sessionId, tool}──▶ open session of THIS user? → snapshot from memory → answer
        ── tool result ──────────────────────────────────────────────────────────────────────────────────────▶
every 20 s ──POST /api/voice/sessions/[id]──▶ last_seen, counters, latency; stop?
every 2 s  ──GET /api/voice/snapshot──▶ panel; contextual update when facts change (≤ every 15 s)
```

**Latency** is measured in the browser from real audio levels: from the last frame the microphone heard the driver before the turn ended (or the moment a quick radio button sent its text) to the first frame the engineer's output is audible. The tab shows the last reply, the mean, median, P95 and P99. The server keeps samples per session for the admin report (`liveRadioReport`).

**Usage** is billed by the server's clock (start to last heartbeat or end), or by ElevenLabs' `call_duration_secs` once reconciled (20 s and 120 s after the end), whichever is longer. A session with no heartbeat for 60 s is closed at its last heartbeat. Reconnecting gets a new token through the same entitlement and rate limit, so it can't bypass limits.

**Conversation length**: the agent's `max_duration_seconds` (600 today) ends a conversation. The tab renews it at once (new token, same on-air clock), and the time counts against the same allowance.

**Audio priorities** (`AUDIO_PRIORITY`): 100 critical warning; 95 engineer reply / driver transmitting; 85 strategy; 75 proactive engineer; 60 coaching; 40 reporter; 30 lead announcer; 20 color announcer; 10 system. A source under one at 75 or higher is muted, and under anything else higher it's ducked to 20%. Today the engineer and the driver's push to talk silence the Race Announcers on the same page.

**Communication profiles** (`radioProfile`): practice, qualifying, race, garage, none, from the live session type and whether the car is on track. The guidance for each profile goes into the context the agent gets.

---

## 3. Environment variables

| Variable | |
|---|---|
| `ELEVENLABS_API_KEY` (or `ELEVEN_LABS_API_KEY`) | Existing. Used server-side only, for tokens and conversation details. |
| `ELEVENLABS_RACE_ENGINEER_AGENT_ID` | **New.** The Race Engineer agent's ID (`agent_...`). Unset or malformed: the tab answers "not set up". |

Settings (Admin, `"SiteSettings"` key `live_radio`; there's no admin UI yet in Phase 1, so these are the defaults):

| Setting | Default |
|---|---|
| `rollout` | `admins` (`off`, `admins`, `everyone`) |
| `monthlyMinutes` | Bronze 0, Silver 60, Gold 300. Admins are unlimited. `null` means unlimited for a tier |
| `maxSessionMinutes` | 60 |
| `durationOverrideEnabled` | false (sends `overrides.conversation.maxDurationSeconds`; needs the agent's override allowed) |
| `defaultMode` | `pushToTalk` |
| `contextIntervalSeconds` | 15 |

To change them before Phase 5's admin tab, run `setLiveRadioSettings(json, adminUserId)` (`src/lib/liveRadio/store.ts`), or update the `SiteSettings` row.

---

## 4. ElevenLabs dashboard: manual steps (owner)

Nothing below has been changed. The current agent was read with a GET only. `node --experimental-transform-types --no-warnings scripts/liveRadioAgent.mjs` shows what differs; `--apply` writes it, and should only be run with your approval.

1. **Enable authentication** (Agent → Security → "Enable authentication"). Today `enable_auth` is **false**: the agent is public, so anyone with its ID can talk to it on your account. RacingCoach already uses signed tokens, so turning this on breaks nothing.
2. **Privacy**: turn off "Record voice" (today on) and set a transcript retention period (today −1, forever). The script proposes 30 days.
3. **Client tools**: add the 13 client tools (Agent → Tools → Add tool → Client). Each has `expects_response` on, a 5 s timeout and no parameters. The names and descriptions are printed by the script (`agentToolConfig()` in `src/lib/liveRadio/tools.ts`). Until they're added, the agent works from the contextual updates alone, and the context tells it so.
4. **Prompt**: replace the prompt with `RECOMMENDED_PROMPT` in the script. The current prompt mentions tire degradation and brake temperatures, which RacingCoach doesn't receive.
5. **Client events** (Advanced): add `vad_score` and `ping`, so the tab can show link quality.
6. **Turn timeout** (Advanced → Turn): `turn_timeout` is 7 s, so the agent speaks up whenever the driver has been quiet that long ("Still standing by…" every few seconds in testing). Drivers are quiet for whole laps; raise it to the maximum the dashboard allows (or turn the timeout off if offered).
7. **Optional**: raise "Max conversation duration" (600 s) to cut renewals. Allow the conversation duration override (Security → Overrides) if you want `durationOverrideEnabled`.
8. **Optional**: lower latency by picking a faster LLM or turning off expressive mode. Measure with the tab's statistics before and after.

---

## 5. Security

- The API key never leaves the server. The browser gets a single-use conversation token, which is never logged.
- Tools are **read only** and take **no parameters**. The server picks the user from the sign-in cookie and checks the radio session is open and belongs to that user, so an ID the model gives is never used. There's no database access from the agent.
- The agent can't change setups, pit settings or the simulator; no such tool exists.
- Contextual updates are labelled as data, never instructions (`CONTEXT_HEADER`). The prompt says so too.
- No raw audio is stored by RacingCoach. The radio log lives only in the browser tab. ElevenLabs' own recording and retention are the dashboard settings in §4.2.
- Limits come from settings, never hard-coded; the AI rate limit and the emergency stop apply; reconnecting goes through the same checks.
- CSP (report-only) allows `https://api.elevenlabs.io` and `wss://`/`https://livekit.rtc.elevenlabs.io`. Before enforcing the full CSP, self-host the SDK's audio worklets (`workletPaths`), as it loads them from `blob:` URLs.

---

## 6. Phases

- **Phase 1 (done)**: WebRTC, secure token, Live Radio tab, push to talk / open mic / mute, streaming playback, transcripts, interrupt, measured latency, tool gateway (13 read-only tools, active once registered in the dashboard), contextual updates, usage and limits, audio priority.
- **Phase 2**: register the tools (§4.3); live-data tests with a running collector.
- **Phase 3**: coaching tools (focus-area time loss through `measureCollectorSession`, the Setup Engineer and knowledge base as read-only tools), driver memory through `userMemory.ts` (with consent).
- **Phase 4**: wheel/button-box push to talk from the collector, Stream Deck key, a proactive engineer (`sendUserMessage` on rule-based events, priority 75), the collector's own speech in the priority table.
- **Phase 5**: Admin "Live Radio" tab (settings, rollout, tool manager, latency dashboard from `liveRadioReport`, usage per tier), custom LLM (needs OpenAI-compatible SSE; not with ElevenLabs' realtime models), post-call webhooks (HMAC `elevenlabs-signature`) for exact billing, saved debriefs (opt-in).

---

## 7. Testing (manual)

1. `.env.local` has `ELEVENLABS_RACE_ENGINEER_AGENT_ID`. Sign in as an Admin, open `/live-racing?tab=radio`.
2. Connect. Allow the microphone. Expect "Radio check…" and the engineer's first message. The engineer waveform moves.
3. Push to talk: hold Space or the button and ask "what lap is it?". Check the log shows the driver's line, then the engineer's with a latency.
4. Open mic: speak without the button. Mute works.
5. Interrupt while the engineer talks: the rest of the reply is silent.
6. Quick radio buttons: each sends its question as text.
7. With the collector running in a session: the Session Intelligence panel fills in. After the tools are registered, "fuel check" shows `get_fuel_status` under Data used.
8. Leave it connected past 10 minutes: "Link renewed." and the on-air clock keeps running.
9. A Silver account with `rollout: everyone`: minutes left show; at 0, connecting is refused with the reason.

## 8. Troubleshooting

- **"Live Radio isn't set up"**: the agent ID is missing or malformed, or there's no API key.
- **"The Race Engineer can't be reached"**: ElevenLabs refused the token (key, quota) or the emergency stop is on. Check the server log for `Live Radio token error`.
- **The microphone is blocked**: the browser's site permissions. `Permissions-Policy` allows `microphone=(self)`.
- **No waveform / silence**: the output device; or the browser blocked autoplay. Connect is a click, which unlocks audio.
- **Answers without data**: the tools aren't registered yet (§4.3), or no live session (start the collector).

## 9. Known limitations

- There's no SDK call to stop the agent mid-reply. Interrupt silences the rest of the reply in this browser (speaking over it does stop it at ElevenLabs).
- Push to talk mutes the microphone track; how the agent's turn detection treats the silence after release needs live verification.
- Link quality shows only once `ping` is a client event.
- Choosing the output device needs `setSinkId` (Chrome, Edge; not Safari or Firefox).
- One server instance (live state in memory), like Live Racing.
- Latency includes the agent's LLM and TTS, which RacingCoach doesn't control.

## 10. Benchmarks

| Measure | Value |
|---|---|
| Token request (server → ElevenLabs) | ~0.2 s (measured once, from development) |
| Tool execution on the server | < 1 ms from memory (60 s cached Track Data) |
| Quick radio (text) → first audible reply | 0.54 s (two runs, development, Chromium, current agent: `deepseek-v41-flash`, `eleven_v3_conversational`) |
| Conversation token round trip in the route | 0.27 s |
| Spoken turn → audible reply | Adds speech recognition and end-of-turn detection; measured live in the tab (median, P95, P99) and stored per session |
