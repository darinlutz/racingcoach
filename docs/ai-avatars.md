# AI avatars: the AI Coach as a live Runway character

The AI Coach page (`/ai-coach`) shows the Coach as an animated, lip-synchronized character while a driver uses **Talk to Coach**. Runway Characters renders it; RacingCoach still does all the thinking and makes the voice. The service is written so other characters can be added; only the Coach exists.

## What was there, and why the avatar is connected as it is

Talk to Coach is **not** an ElevenLabs Conversational Agent. It's RacingCoach's own pipeline:

1. ElevenLabs Scribe turns the microphone into text (browser to ElevenLabs, a single-use token).
2. `POST /api/ai-coach` answers with the site's own model, the driver's laps, debriefs and history (`askRacingCoach`), and saves the exchange.
3. `POST /api/ai-coach/voice` makes the answer's speech in the Coach's voice.

Runway's ElevenLabs integration (`integration: { type: 'elevenlabs', signedUrl }`) takes only a Conversational Agent. Using it would have meant a second agent with its own prompt, without the Coach's context, history or limits. So the avatar uses Runway's supported **external audio** integration, `integration: { type: 'livekit' }`: each session gets a private room on RacingCoach's LiveKit Cloud project with two participants, the browser and Runway's worker.

```
driver's mic ─► Scribe ─► /api/ai-coach (the Coach) ─► /api/ai-coach/voice (the Coach's voice)
                                                              │ MP3
                                                        browser: 16 kHz mono PCM
                                                              │ byte stream, lk.audio_stream
                                                        LiveKit room ─► Runway worker
                                                              ▲                │
                                       panel's <video>/<audio> └── synchronized video + audio
```

- One intelligence, one voice, one microphone capture. The avatar adds no model call. Runway gets the Coach's speech and nothing else: no question, transcript, telemetry, name or account.
- The conversation starts at once and never waits for the avatar. Until its first video frame, and whenever it fails, the page plays the same speech itself.

## Code

| File | What |
| --- | --- |
| `src/lib/avatars/rules.ts` | Pure: characters, settings, price, costs, access, allowance |
| `src/lib/avatars/view.ts` | Pure: panel states, barge-in detector, PCM conversion |
| `src/lib/avatars/avatarSession.ts` | Browser: one session (join, speak, interrupt, fall back, report). No React, no Coach |
| `src/lib/avatars/provider.ts` | Server only: Runway SDK, LiveKit tokens, characters' IDs |
| `src/lib/avatars/store.ts` | Server only: settings, `"AvatarSessions"`, lifecycle, sweep, report |
| `src/lib/avatars/schema.ts` | The table and `"Users".visual_coach_enabled`, additive, run by `ensureUserSchema` |
| `src/components/avatars/` | `useAvatar`, `AvatarPanel`, `AvatarAdmin` |
| `src/components/useCoachConversation.ts` | Talk to Coach: listen, ask, speak, barge-in, mute |

Routes: `POST /api/avatars/session` (start), `POST /api/avatars/session/[id]` (heartbeat, report, end), `PUT /api/avatars/preference`, `GET`/`PUT /api/admin/avatars` (Admins only, 404 otherwise).

## States

The chip in the header is the connection (Disconnected, Connecting, Connected, Reconnecting, Error); the one on the video is the conversation (Disconnected, Connecting, Listening, Thinking, Speaking, Interrupted, Muted). Each is set by what happened: Connected by the first video frame shown, Speaking by the worker's `lk.playback_started`, Listening again by its `lk.playback_finished`, Reconnecting by LiveKit. Timers are only safety limits (25 s to start, 3 s for speech to begin).

**Interrupting**: the Interrupt button, or talking over the Coach. While the Coach speaks the microphone stays open with the browser's echo cancellation, and nothing from it leaves the browser unless `BargeInDetector` hears about 0.3 s clearly louder than what's left of the Coach's own voice; the last 0.8 s is then sent with what follows, so the first word isn't lost. If that turns out not to have been speech (nothing transcribed within 6 s), talking over the Coach is off for the rest of that conversation. The avatar's audio is muted at once and `lk.clear_buffer` tells the worker to stop, as it has about 0.6 s already made.

## Lifecycle and cost

- A session starts only from the driver's own press of Talk to Coach, Reconnect or the switch during a conversation. Visiting the page starts nothing.
- It ends with the conversation, the switch, 90 s without conversation activity, its longest time, navigation, refresh, closing (`sendBeacon`), another tab starting one, or an erasure. A browser silent for 50 s is ended by the sweep (every 20 s on the live server, and before each start).
- It's always ended by **cancelling** it at Runway (`DELETE /realtime_sessions/{id}`), then deleting its conversation record. A session that ends by the room's `END_CALL` message or by Runway's own time limit leaves a **video recording** at Runway; a cancelled one doesn't (tested). The browser stops 8 s before the limit for that reason. What couldn't be cleared is retried for 7 days.
- Runway's price for `gwm1_avatars`: 2 credits to start and 2 per 6 s, $0.01 a credit, so about $0.22 for the first minute and $0.20 for each after. It's kept in the settings, not in code. Costs shown are estimates from live time and matched the credit balance in every test session. Runway reports no cost per session (`provider_cost_usd` stays empty).
- Limits: sessions at once, minutes per session, idle time, daily and monthly dollars. Running sessions count at their longest, under a database lock, so sessions starting together can't pass a limit. The estimate also counts in the spend monitor, and the Paid AI, speech and map services switch stops avatars too.

## Environment

| Variable | What |
| --- | --- |
| `RUNWAY_API_KEY` | Server only |
| `RUNWAY_COACH_CHARACTER_ID` | The Coach's character (a Runway avatar ID) |
| `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | The LiveKit Cloud project, server only; the URL is `wss://…livekit.cloud` (the Content-Security-Policy allows that domain) |

With any missing, nobody is offered the avatar and the AI Coach is as it was.

## Security and privacy

The browser gets a LiveKit token for its own room only, valid 5 minutes to join, that can't publish a microphone or camera. Character IDs come from the server. Starting needs a session, a confirmed email address (`aiRateLimit`, feature `aiAvatar`), the feature's own permission and the avatar settings. Heartbeats and ends carry the account's ID in SQL. Provider errors are logged with keys and tokens taken out. `"AvatarSessions"` holds times, counts and costs, never audio, video or words, for 400 days (privacy category `aiUsage`: exported, erased, deleted with the account). The Privacy Policy names Runway and LiveKit.

## Measured (2026-12-29, local server, real Runway, LiveKit and ElevenLabs)

| | |
| --- | --- |
| Session request | 0.4 s |
| Talk pressed to live video | 5.8 to 7.1 s (conversation usable in under 0.1 s) |
| Driver stops talking to Coach audible | 4.4 to 5.3 s: 1.1 s to be sure they've finished, 1.2 to 1.5 s for the answer, about 1.5 s for speech, 1 s for the avatar |
| Before splitting the first sentences off the speech | 6.9 to 8.8 s |
| Speech sent to the worker's "started" | 0.06 to 0.09 s |
| "Started" to audible | 0.7 to 1.2 s |
| Voice interruption | 0.3 to 1.4 s after the driver starts (detection), silent at once |

Audio and video come from Runway already synchronized in one stream.

## Adding a character

Add its key to `AVATAR_CHARACTERS` and the settings' defaults (`rules.ts`), its environment variable (`provider.ts`), who may use its feature (`store.ts`), its name (dictionaries' `avatars.characters`) and a portrait. Then `useAvatar('<key>')` and `AvatarPanel` where it speaks, and `session.speak(pcm)` with speech that feature already makes. A character whose intelligence is a real ElevenLabs agent (Live Radio's Race Engineer) can use Runway's `elevenlabs` integration instead.

## Limits

- Runway allows this account 3 sessions at once and 500 a day.
- Runway's audio adds about a second to each answer compared with voice only.
- Talking over the Coach depends on the room, speakers and browser's echo cancellation; headphones are best.
- iPhones don't let a page change volume or put the panel in full screen; mute works.

## Tests

`npm run test:avatars` (the database part with `AVATARS_TEST_DATABASE_URL`), `e2e/ai-avatars.spec.ts`.
