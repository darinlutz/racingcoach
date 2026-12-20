# Agent platform — implementation status

Last updated: 2026-12-20 after production claiming approval.

## Where to resume

Platform phases 1–11 are implemented. Agent APIs are live on `https://racingcoach.app`. Launchd `app.racingcoach.agent-worker` claims against that origin. Do not publish Circuit Factory drafts. Track Studio remains the publish gate.

## Implemented

- Phases 1–4: docs, queue, HMAC worker, Agent Management, Blender probe, Test Render, Qwen3-VL QA
- Phase 5:
  - Structured scene ops (`src/lib/agentPlatform/sceneOps.ts`) from the measured Road Atlanta Track Data outline (`scripts/fixtures/road-atlanta-outline.json`)
  - Approved `scene_ops.py` plus `run.py --scene` (autonomous; refuses `--prompt`; `--scene` only with `scene_ops.py`)
  - Worker 0.3.0 pipeline: research → plan → Blender draft → Qwen3-VL → deterministic geometry gate
  - Circuit Factory enqueue sends `{ pipeline: 'circuit', objective }` for `road-atlanta-full`
  - Invented centerlines fail validation; drafts never publish; Track Studio remains the gate
- Phase 6 (2026-12-19, local `racingcoach_dev`, worker 0.3.0 `once` twice):
  - `buildInitial` job `d4362284-0d53-4363-be03-d8b575aab200` → `awaiting_approval`, draft GLB 105536 bytes, ops road+kerbs+views
  - `visual` job `df4a0f8a-2d82-424c-a6fd-c37fffe694c3` → `awaiting_approval`, draft GLB 179756 bytes, full environment ops
  - Artifacts under `.blender-jobs/` (gitignored). Geometry gate passed. Not published.
  - Qwen3-VL flagged aerial `view2.png` as black (camera clip / Y-up after glTF). Driver, apex, and approach views showed the measured loop. Camera clip and glTF Y-up placement are fixed in `local-ai/blender/worker.py` for the next render.
- Phase 7:
  - Admin Live Racing 3D (and Track Studio preview) may load the latest Circuit Factory draft GLB for the circuit
  - Quality `low` and TV stay procedural; missing or failed GLB falls back to EnvironmentAssets
  - `/api/live/virtual-circuit-environment` never returns a GLB URL to non-Admins; file bytes are Admin-only
  - Track Studio remains the publish gate (TV still needs a published Studio revision)

- Phase 8:
  - Held-out director ticks (`scripts/fixtures/broadcast-director-eval.json`) scored with `directVision`; camera proposals are review-only
  - Held-out announcer lines scored with existing `evaluateTranscript`; production instructions unchanged
  - Worker 0.4.0; Circuit Factory jobs are not treated as Blender work when the kind is director/announcer
  - Agent Management → Evaluations runs those jobs; no cloud models

- Phase 9:
  - Authorized owner emails only (`src/lib/agentPlatform/pilot.ts`), self-subject, email verified; Driver Development also needs AI Memory consent
  - Enqueue strips user/lap payload; worker 0.5.0 runs synthetic fixtures (`driver-dev-eval.json`, `setup-engineer-eval.json`)
  - Setup proposals go through `checkProposals`; never applied to the garage or simulator
  - Agents stay disabled until the Admin runs them from Agent Management → Pilot coaching
  - Pause background (priority ≥5) does not hold these jobs (priority 4)

- Phase 10:
  - Race Strategy scores `fuelPlan` / `pitLoss` / `projectPitExit` on a synthetic snapshot (`race-strategy-eval.json`); missing pit losses stay missing
  - Model Evaluation scores held-out candidate transcripts (`model-eval.json`); `promoted` is always false; Production Routing is not written
  - Worker 0.6.0; both kinds are `record_findings` only; enqueue strips extra payload
  - Agent Management → Evaluations runs those jobs; Race Strategy is priority 4, Model Evaluation is 6 (held by Pause background)

- Phase 11:
  - Five-field UTC cron (`src/lib/agentPlatform/schedules.ts`); only probe and evaluation agents; Circuit Factory and pilot coaching refused
  - Worker heartbeats tick due schedules; emergency stop skips ticks; a schedule is off until enabled
  - Completed jobs may propose shared/circuit notes; Admin approve/reject; approve may copy into Memory Service `ai-lab/experiments`
  - Worker 0.7.0; Agent Management Schedules and Agent Memory sections wired
  - Database tests skip unless `AGENT_PLATFORM_TEST_DATABASE_URL` is a local Postgres URL

## Not done

- Publishing Circuit Factory drafts (still forbidden; Track Studio only)
- Unattended Circuit Factory or pilot schedules (still refused)

## Next action

Owner: confirm Agent Management on the live site shows the Mac worker heartbeat. Queue jobs from production Agent Management if wanted; they stay drafts until Track Studio publish. Emergency Stop still holds claims.
