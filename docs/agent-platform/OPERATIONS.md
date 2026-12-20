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

Circuit Factory enqueues `circuit-supervisor` jobs for `road-atlanta-full` with `{ pipeline: 'circuit', objective }`. The worker plans structured ops from the measured Track Data outline, runs approved `scene_ops.py` (never `--prompt`), then Qwen3-VL and a geometry gate. Results stay drafts (`awaiting_approval`); Track Studio remains the publish gate.

Live Racing and Track Studio (signed in as Admin, graphics not Low) load the latest Circuit Factory `glb` for that circuit as a draft overlay. The worker POSTs the GLB bytes with the job; the website stores them so Render can serve `/api/admin/agent-platform/artifacts/.../file`. A Mac-only path is not enough on the live site. `node local-ai/agent-worker.ts push-glb` attaches the newest `.blender-jobs/*/asset.glb` to a completed job by SHA-256. TV and non-Admins stay on procedural EnvironmentAssets. Track Studio publish is unchanged.

Evaluations (Agent Management): Broadcast Director, Race Announcer, Race Strategy, and Model Evaluation enqueue held-out scoring jobs. The worker does not call cloud models and does not write cameras, announcer instructions, live strategy, or Production Routing. Results stay `awaiting_approval`.

Schedules enqueue only resource-probe and those evaluation agents (`0 7 * * *` is 07:00 UTC daily). Circuit Factory and pilot coaching cannot be scheduled. A schedule is off until you enable it. Due rows are ticked on each worker heartbeat (local `npm run dev` included). Emergency stop skips ticks.

Agent Memory stores unverified technical notes from completed jobs. Approve copies into the Memory Service `ai-lab/experiments` space when that namespace exists. Reject discards the note. Driver memories stay in the Memory Service with consent.

Worker version: `0.7.0`. Restart `node local-ai/agent-worker.ts` after pulling.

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
