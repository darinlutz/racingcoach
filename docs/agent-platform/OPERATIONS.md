# Agent platform — operations

## Local worker

From the repository root on the Mac (same `.env` as the gateway):

```sh
node local-ai/agent-worker.ts
node local-ai/agent-worker.ts once    # one heartbeat + at most one job step, then exit (tests)
node local-ai/agent-worker.ts status  # print the last probe without claiming
```

Environment (in `local-ai/.env`):

- `LOCAL_AI_SHARED_SECRET` — same as the gateway and Render
- `LOCAL_AI_SERVER_ID` — must match an enabled Local AI Server Mode row
- `AGENT_PLATFORM_SITE_URL` — Next.js origin the worker posts to. Live claiming uses `https://racingcoach.app`. For local `npm run dev`, boot out launchd and set `http://127.0.0.1:3000`. It is **not** taken from `LOCAL_AI_HEARTBEAT_URL` (that URL is only the gateway's production heartbeat).
- `OLLAMA_URL` — default `http://127.0.0.1:11434`
- `BLENDER_BIN` — optional; otherwise `/Applications/Blender.app/Contents/MacOS/Blender`

The worker talks only to `/api/local-ai/agent-worker/*`. It never reads `DATABASE_URL`. Failed ticks (403 not registered, 503 not configured, Next restarting) back off from 15 s up to 2 minutes so they do not hammer `npm run dev`. Blender probes run with `cwd` in the system temp directory so they do not write crash files or `__pycache__` into the watched repo.

## launchd

Template: `local-ai/launchd/app.racingcoach.agent-worker.plist`. Substitute `NODE` and `REPO` like the gateway plist, copy to `~/Library/LaunchAgents/`, then:

```sh
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/app.racingcoach.agent-worker.plist
```

Logs: `/tmp/racingcoach-agent-worker.log`.

Launchd is installed on the owner's Mac (`app.racingcoach.agent-worker`) and claims against `https://racingcoach.app`. Emergency Stop on Agent Management still refuses claims. Track Studio remains the publish gate: a claimed Circuit Factory job stays a draft. To claim against local `npm run dev` instead, `launchctl bootout gui/$(id -u)/app.racingcoach.agent-worker` and set `AGENT_PLATFORM_SITE_URL=http://127.0.0.1:3000`.

## Controls

Circuit Factory picks a Track Type (radio buttons; only that type's circuits are loaded) and any registered circuit (built in or Track Studio's catalog), then enqueues one `circuit-supervisor` job per checked objective as one improvement loop: `{ pipeline: 'circuit', objective, loopId }` through `POST /api/admin/agent-platform/circuits` (`src/lib/agentPlatform/circuitLoops.ts`), recorded in `"CircuitImprovementLoops"`. The page shows how many loops the circuit has had (jobs from before loops were recorded count as single runs) and how their jobs ended. Build Initial Environment and Validate Circuit use Road Atlanta's bundled Blender outline and are refused on other circuits. Set Curb Colors (any circuit with an exact outline) has Qwen3-VL on the Mac (`qwen3-vl:8b-instruct-q8_0` in Ollama) read the curbs' two paint colors from satellite photos of the circuit's tightest corners, which the site sends with the claim (`src/lib/agentPlatform/curbDetect.ts`); the answer is a draft to approve, and approving adds a Track Studio revision with those `curbColors`. The Blender build paints kerbs in the circuit's real colors (its Studio layout's, else the track's known ones), and its QA checks for those. Broadcast camera coverage is in the Broadcast Quality group with the director and announcer evaluations; Driver Development, Setup Engineer and Race Strategy are the Coaching and Engineering group. Improvement jobs use the saved Studio configuration, measured outline, elevation and woodland data. The job reports the local model or geometry rules used and the measured changes at High quality. Approve to add a draft. In Track Studio, open 3D preview and switch between Before and After. Validate and publish to make the revision live.

Review automatically (on by default, a checkbox above Start improvement loop) lets the whole loop run without approving each step. The loop's jobs carry `autoReview` and run one at a time (`claimJob` holds a loop's next job while another is claimed, running or awaiting approval), so each step builds on the one approved before it. When a step finishes awaiting approval, the Circuit Factory reviewer (`src/lib/agentPlatform/loopReview.ts`, rules in `loopReviewRules.ts`) decides it: geometry blockers, a curb guess Qwen3-VL calls low confidence and a draft that changes nothing are rejected by rule; anything else goes to the model picked for Circuit Factory automatic loop reviewer in AI Model Control (`circuitLoopReview`, the site's own AI call), which rejects implausible changes (exaggerated terrain, crowding foliage, ballooning triangles, broken-scene QA warnings). If the model can't be reached, clean steps are approved and steps with QA warnings rejected. A step whose draft went stale because an earlier approval changed the layout is rejected and run again once (`MAX_LOOP_ATTEMPTS`). The verdict and reason are in the job's `result.review`, its events and the audit log (`autoApprove`/`autoReject`), and shown on the job. A review that fails is retried from the worker's heartbeat, three times, then left to the Admin. Approving still only adds a Track Studio draft: nothing is validated or published automatically.

Build Initial Environment creates a Blender reference. The optional Studio overlay uses the most recently approved GLB stored on the site, at medium quality or above. A Mac-only path is insufficient. `node local-ai/agent-worker.ts push-glb` attaches the newest `.blender-jobs/*/asset.glb` to a completed job by SHA-256. The overlay is excluded from publication.

Evaluations (Agent Management): Broadcast Director, Race Announcer, Race Strategy, and Model Evaluation enqueue held-out scoring jobs. The worker does not call cloud models and does not write cameras, announcer instructions, live strategy, or Production Routing. Results stay `awaiting_approval`.

Schedules enqueue only resource-probe and those evaluation agents (`0 7 * * *` is 07:00 UTC daily). Circuit Factory and pilot coaching cannot be scheduled. A schedule is off until you enable it. Due rows are ticked on each worker heartbeat (local `npm run dev` included). Emergency stop skips ticks.

Agent Memory stores unverified technical notes from completed jobs. Approve copies into the Memory Service `ai-lab/experiments` space when that namespace exists. Reject discards the note. Driver memories stay in the Memory Service with consent.

Worker version: `0.9.0`. Restart `node local-ai/agent-worker.ts` after pulling.

To enqueue the two Phase 6 Road Atlanta drafts against the **local** database only:

```sh
node --experimental-transform-types --no-warnings scripts/agent-platform-phase6.mjs
node local-ai/agent-worker.ts once
node local-ai/agent-worker.ts once
```

- **Pause All Background Work** — worker heartbeats but does not claim priority ≥ 5 jobs (circuit and experiments).
- **Emergency Stop** — no claims at all; running jobs are asked to cancel at the next checkpoint.
- Restarting the worker: leases expire (default 120 s) and another (or the same) worker may reclaim. Checkpoints resume the step, they do not skip approval.

## Blender

Keep `ASSET_S3_*` out of the worker environment. Approve uploads with `node local-ai/blender/upload.mjs` as today.

## Quiet hours / overnight

Configured on Agent Management → Settings. Overnight processing allows priority 5–6 during quiet hours. Interactive and live work is unaffected (those paths do not use this worker).
