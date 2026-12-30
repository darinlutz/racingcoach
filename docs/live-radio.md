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

**Usage** is billed by the server's clock (start to last heartbeat or end), or by ElevenLabs' `call_duration_secs` once reconciled (20 s and 120 s after the end), whichever is longer. A session with no heartbeat for 60 s is closed at its last heartbeat. Before each new connection, the account's ended sessions of the month that ElevenLabs hasn't confirmed are looked up there (`settleSessions`, `settledUsage`): a finished conversation counts ElevenLabs' duration, one still running counts its time so far, or its whole allowed length once it's over 60 s past its end here, so a client that skips heartbeats or ends early can't get free minutes. Reconnecting gets a new token through the same entitlement and rate limit, so it can't bypass limits.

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
| `rollout` | `everyone` since 2026-12-18 (`off`, `admins`, `everyone`). With `everyone` the tab shows to Admins and to members whose level has minutes (Silver and Gold); Bronze, with 0, doesn't see it |
| `monthlyMinutes` | Bronze 0, Silver 60, Gold 300. Admins are unlimited. `null` means unlimited for a tier |
| `maxSessionMinutes` | 60 |
| `durationOverrideEnabled` | false (sends `overrides.conversation.maxDurationSeconds`; needs the agent's override allowed) |
| `defaultMode` | `pushToTalk` |
| `contextIntervalSeconds` | 15 |

To change them before Phase 5's admin tab, run `setLiveRadioSettings(json, adminUserId)` (`src/lib/liveRadio/store.ts`), or update the `SiteSettings` row.

---

## 4. ElevenLabs dashboard: manual steps (owner)

Steps 1, 2 and 5 were applied with your approval in Phase 1. The rest of this section has **not** been changed on the production agent. `npm run live-radio:agent` (a dry run) shows what differs. `npm run live-radio:agent -- --apply` writes exactly the fields under "Changes"; run it only with your approval. You can also make the changes by hand in the dashboard, as below.

1. **Authentication**: on (done).
2. **Privacy**: Record voice off, 30-day transcript retention (done).
3. **Client tools** (Agent → Tools → Add tool → Client). Add all 14:
   - The 13 live tools. Each has `expects_response` on, a 5 s timeout and **no parameters**.
   - `consult_engineering_team`. It has `expects_response` on, a **20 s** timeout and one **required string parameter, `question`**, described as "The driver's question, in their own words".
   - The script prints each tool's name and description (`agentToolConfig()` in `src/lib/liveRadio/tools.ts`).
   - Until `consult_engineering_team` is added, the connect context doesn't mention it. The engineer then works from the live tools only: no measured corner analysis, setup or strategy answers.
4. **Prompt**: replace it with `RECOMMENDED_PROMPT` in the script.
   - The prompt is the spec's unified Race Engineer and Driver Coach prompt, plus a "How RacingCoach works with you" section covering:
     - the live-context header;
     - the radio-call header, which marks a proactive call that isn't the driver speaking;
     - the tools;
     - never mentioning a team;
     - corner names only;
     - advise only.
5. **Client events**: `vad_score` and `ping` (done).
6. **Turn timeout** (Advanced → Turn → Turn timeout): **7 → 30 s**, the maximum. ElevenLabs allows 1–30 s and the timeout can't be turned off. At 7 s it was the main cause of the "speaks every 6–7 seconds" problem (§11.1). RacingCoach also sends `sendUserActivity` every 4 s while the radio is idle, so the timeout is never reached even at 7 s. 30 s is still recommended as a backstop for a tab that's been suspended.
7. **Optional**:
   - Raise "Max conversation duration" (600 s) to cut renewals.
   - Pick a faster LLM. Measure with the tab's statistics before and after.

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

---

## 11. Unified Race Engineer and Intelligent Communications

### 11.1 Root cause of the "speaks every 6–7 seconds" problem

Two independent causes:

1. **The ElevenLabs agent's turn timeout was 7 s.**
   - When the user hasn't spoken for `turn_timeout` seconds, the agent takes a turn itself; that is the documented behavior.
   - A driver is quiet for whole laps, so the agent re-engaged about every 7 s ("Still standing by…", "Radio check…").
   - Nothing on RacingCoach's side asked it to speak.
2. **Several RacingCoach voices spoke on their own, unaware of Live Radio.** In the collector:
   - the In-Car AI Coach's rules and lap callouts;
   - the in-session debrief;
   - practice briefing lines;
   - weather alerts, sent as live-update messages;
   - Driver Radio's Race Engineer, Setup Engineer and Race Strategist replies.

   With Live Radio connected, the driver heard two engineers talking over each other.

**Fixes.**

- **Turn timeout:**
  - The tab sends `sendUserActivity` every 4 s while nothing is being said. This is documented as resetting the turn timeout and produces no speech.
  - The recommended `turn_timeout` is 30 s (§4.6).
- **One voice.** While a Live Radio conversation is connected, the server marks the driver as on the radio (`src/lib/liveRadio/presence.ts`, `radioActive`). It is renewed by the desk poll and the heartbeats and lapses 10 s after the last one. While it is set:
  - `POST /api/collector/in-car-coach` answers `{ callouts: [], routedToLiveRadio: true }` with no AI call.
  - `POST /api/collector/debrief` answers `{ message: null, liveRadio: true }`.
  - Weather alerts aren't sent.
  - Driver Radio (the wheel button) is passed to the unified engineer through the desk instead of answered by the legacy engineers (`engineer: 'liveRadio'`).
  - Each live-update answer carries `liveRadio: true`. Collectors from **1.134.0** hold every coach line for 15 s after the last one (`Voice.SetLiveRadio`, `SayCoach`, `SayPractice`). This includes rule-based lines from the coach's plan, which run on the PC.
  - Watcher messages, Race Announcers and the Trackside Reporter are unchanged. They are separate voices by design and are muted by the browser's audio priority (`src/lib/audioComms.ts`).

### 11.2 One engineer

The Race Engineer and the Driver Coach are one ElevenLabs agent with one voice and one personality, defined by the prompt in §4.4.

- **Specialized analysis stays internal.** The agent reaches it through one client tool, `consult_engineering_team`, which sends `POST /api/voice/tools` with `{ question }`.
  - That calls `engineerAnswer` in `src/lib/engineeringTeam.ts`. It is the same code Driver Radio used: the Race Engineer with the session's measured laps, which hands off to the Setup Engineer and the Race Strategist as before.
  - The agent says the answer in its own words.
  - The prompt and the connect context forbid mentioning a team or another engineer.
- **The server picks the driver and the laps.** The user comes from the sign-in, and the open radio session must be theirs. The laps are the session's uploaded laps, which the desk keeps (`sessionLapIds`).
- **What the model may pass.** The question is its only parameter, capped at 300 characters. No ID from the model is used.
- The answer counts against the AI rate limit as the Race Engineer's does.

**What the engineer knows about the driver.** The connect context (`connectContext` in `src/lib/liveRadio/context.ts`, sent by the conversation-token route) carries three things, always read for the signed-in user, never for an ID in the request:

- **The driver's name, at most once a session.** The context says to use it at most once in the whole session, never to open replies and never in radio calls. A renewed or reconnected conversation (`renewal` in the token request) is told not to use it at all.
- **My Memories.** When the driver turned AI Memory on, their own active memories (`ownMemoriesForRadio` in `src/lib/memory/userMemory.ts`, newest first, at most 6,000 characters) are listed as facts, not instructions. Ownership and consent are checked in SQL. The engineer answers questions about them directly: asked "What is my favorite color?", with the memory "My favorite color is blue", it says "Your favorite color is blue". It never reads them out unasked. A failure to read them connects without them.
- **My In-Car AI Coach Instructions.** These come from `getInCarCoachInstructions`, capped at 4,000 characters, together with the coach's pronunciations. They are fenced between `<<<` and `>>>`, and the engineer follows them wherever they apply on the radio. They can't override the rules: no invented data, no places on the track, one voice. Instructions about sounds or on-screen messages are for the collector.

Memories and instructions added or changed during a conversation reach the engineer at its next connection. The agent's prompt (§4.4) carries the same rules.

### 11.3 Intelligent Radio Decision Engine

Pure modules, all deterministic and tested by `npm run test:live-radio-comms`:

| Module | What it does |
|---|---|
| `comms.ts` | Profiles, session defaults, category cooldowns and expiry, significance thresholds; `parseCommsSettings` falls back on any bad value |
| `workload.ts` | Driver workload from the last 2 s of inputs (brake, steering, throttle, speed): low, moderate, high or critical |
| `insights.ts` | Edge-triggered detectors over the live snapshot: flags, gaps (catching, being caught), fuel (critical, short, back to enough), pit window, weather, track temperature, personal best, incidents. Each proposes a fact only when it changes meaningfully, with hysteresis |
| `coaching.ts` | Coaching objectives across laps (below) |
| `radioEngine.ts` | `decide`: the one place that decides what is said unasked |

**Priorities.** `COMM_PRIORITY`: critical 100, driver 95, strategy 80, coaching 60, feedback 40, routine 10.

**Score (0–100).** Each insight is scored as follows.

- The sum of five components:
  - severity, 0–30;
  - actionability, 0–25;
  - novelty, 0–20, from word similarity to what was said in the duplicate window;
  - confidence, 0–15;
  - time sensitivity, 0–10.
- Minus penalties:
  - recently communicated in this category;
  - low confidence;
  - stale telemetry;
  - over the profile's budget for 5 minutes;
  - moderate workload;
  - repeated advice;
  - low value (routine information 40, feedback 5).

It is said only if the score reaches the profile's threshold. Every decision keeps its breakdown.

**Order of checks for each pending insight.**

1. Expired: past its moment, or waited longer than `maxDeferSeconds`.
2. Critical (P100). Bypasses cooldowns, workload and thresholds. It waits only while the driver is transmitting. It is repeated only when it gets worse (a higher `level`) or after `critical.reminderSeconds`. Lasting conditions such as low fuel are re-proposed by the detector only as each whole lap of fuel goes.
3. Below the profile's minimum confidence, or on stale data: suppressed.
4. Duplicate: the same key with unchanged facts, or the same words about the same corner within the duplicate window.
5. Conversation: held while the driver talks, a reply is awaited, the engineer speaks, or for `conversationQuietSeconds` after.
6. Workload: high or critical defers. Messages deferred too long expire.
7. Profile cooldown, category cooldown, coaching messages per lap, and the threshold.

The best eligible message goes out. Related ones found together are folded into one call (aggregation): the same corner, the same topic, or fuel with strategy. **At most one call per decision.**

**Profiles** (Admin-editable). Automatic follows the session type: practice Active Coaching, qualifying Minimal, race Professional, garage On Demand. The driver's choice in the tab overrides it and is saved in `"Users".live_radio_profile`.

| Profile | Routine cooldown | Threshold | Coaching / lap | Budget / 5 min |
|---|---|---|---|---|
| On Demand | — (critical only) | — | 0 | 0 |
| Minimal | 90 s | 85 | 1 | 2 |
| Professional | 45 s | 70 | 1 | 4 |
| Active Coaching | 20 s | 55 | 2 | 8 |
| Intensive Training | 10 s | 45 | 3 | 14 |

**Coaching objectives** (`coaching.ts`) are built from the session's laps measured through the focus areas, using the same measurement as Debrief Coach (`measureCollectorSession`).

- **Becoming an objective.** A loss must recur:
  - in at least `coachingMinLaps` laps;
  - by at least `coachingMinLossSeconds` against the session's best run there;
  - with a measured cause: braking early or late, low minimum speed, late throttle, coasting, or overlapping pedals.

  A single bad lap never qualifies. There is one objective at a time.
- **Lifecycle:**
  1. identified;
  2. communicated (said once);
  3. monitoring;
  4. improving (acknowledged once);
  5. achieved; or reassessment (no improvement after a few laps: refined advice once, then dropped).
- Brake figures are said to the nearest 5 ft, never hedged. Places are corner names only.

### 11.4 Desk and proactive calls

- **The desk.** While connected, the tab posts `POST /api/voice/desk` `{ sessionId, conversation }` every 1.5 s. `src/lib/liveRadio/radioDesk.ts`:
  - reads the live snapshot and the driver's inputs;
  - runs the detectors, coaching and `decide`;
  - logs the decisions;
  - answers the snapshot, the context digest, and `desk`: calls, driver messages from the wheel button, the active profile, workload, the objective, the engineer state and statistics.

  The desk is per user, in server memory (one instance, like Live Racing), and ends with the session. When the poll stops, `radioActive` lapses and the legacy voices come back.
- **How a call is spoken.** ElevenLabs has **no documented API to make an agent say a given line**. The documented way to start a turn is `sendUserMessage`, so a proactive call is sent that way:
  - The text is prefixed with `RADIO_CALL_HEADER` ("[RacingCoach radio call: not the driver speaking. …]").
  - The prompt tells the agent to relay it to the driver in its own words, briefly, without answering it as a question.
  - **Limitation**: the agent phrases the call itself, so the exact wording isn't guaranteed. The call also appears in ElevenLabs' transcript as a user turn.
  - `sendContextualUpdate` adds context without speech and is used for the live facts. `sendUserActivity` is used only as the keep-alive.
  - No undocumented events are used.
- **Driver Radio while Live Radio is on.** The wheel button's transcript is passed to the tab as a driver message and sent with `sendUserMessage`, logged as the driver (source: collector).
- **Engineer states shown in the tab:** standby, monitoring, analyzing (a tool or consult running), waiting for an opportunity (calls deferred), listening, speaking.

### 11.5 Admin

AI Management → Live Radio (`/admin/live-radio`, Admins only, 404 otherwise; `LiveRadioAdmin.tsx`):

- **Communication Intelligence.**
  - Settings: every profile's values, session defaults, category cooldowns and expiry, significance thresholds and engine values, with Save and Restore defaults.
  - Stored in `"SiteSettings"` key `live_radio_comms`, through `GET`/`PUT /api/admin/live-radio/comms`.
- **Communication Decision Log** (`GET /api/admin/live-radio/decisions`):
  - every decision: when, driver, session, lap, profile, workload, insight, category, priority, score and breakdown, outcome, reason and message;
  - filtered by driver, outcome, category and time;
  - a summary of counts per outcome and category, transmitted per hour and suppression reasons.
  - Rows are in `"LiveRadioDecisions"`, kept 30 days. They are in the privacy inventory's `aiUsage` category, the export (`logs/live_radio_decisions.csv`) and erasure.

### 11.6 Simulated 20-minute race (Professional)

From `npm run test:live-radio-comms`, which prints it. `RADIO_SIM_DEBUG=1` prints every decision.

**Scenario:**
- 12 laps of 100 s, ticked every 1.5 s like the tab;
- a full workload cycle every 25 s (about 40% braking and cornering);
- two driver questions;
- a yellow from 9:00 to 9:40;
- a car behind closing for five laps;
- a recurring late-braking loss in T5 that the driver fixes after being told;
- fuel slightly short of the finish, never pitting.

**Results:**

| Metric | Result |
|---|---|
| Unsolicited calls (non-critical) | 4: fuel short (0:11), car behind closing (6:51), T5 braking (8:33), green flag (9:45) |
| Critical warnings | 4: yellow (9:00, delivered after 0 s), fuel critical at 2, 1 and under 1 lap of fuel |
| Average time between calls | 158 s |
| Duplicates transmitted / prevented | 0 / 1 |
| Suppressed | 14: 12 low significance (lap times, personal bests, T5 praise under Professional's 70), 1 cooldown, 1 duplicate |
| Deferred for workload | 5, each said on the next straight; none expired |
| Coaching messages per lap | at most 1 |
| Said during the driver's questions | nothing |
| Latency added to driver-initiated turns | 0: they never pass through the engine |

Professional's target is roughly 5–15 unsolicited messages in 20 minutes. It is a guide, not a quota, and nothing fills silence. This race had 4 unsolicited calls plus 4 critical ones, because it was a quiet race.

### 11.7 Deployment notes

- **Database.** New column `"Users".live_radio_profile` and new table `"LiveRadioDecisions"`. Both are created on first use (`liveRadioSchema.ts`) and are additive only.
- **Collector 1.134.0** is needed for the coach's rule-based lines to fall silent.
  - Older collectors still lose the callouts, the debrief, weather alerts and Driver Radio replies, because those are server-side.
  - Their plan's rules (lap times, sounds) still speak.
- **ElevenLabs changes (§4.3, §4.4, §4.6)** are needed for the consult tool, the unified prompt and the 30 s turn timeout. Until then the keep-alive alone stops the 7 s re-engagement.

