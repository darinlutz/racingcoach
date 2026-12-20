# Agent platform — architecture

## Placement

Agent Management is an AI Lab tab (`#agentManagement`), Admins only, same session gate as the rest of the lab (`labAdmin` / `localAiAdmin` → 404). It is not a production dependency: Live Racing, coaching and inference keep working if the worker is stopped.

```
Admin browser
  └── /model-learning#agentManagement
        └── /api/admin/agent-platform/*   (session, Admin)
              └── PostgreSQL racingcoach."Agent*"

Mac worker  (local-ai/agent-worker.ts, launchd)
  └── HMAC purpose `agent`
        └── /api/local-ai/agent-worker/*   (no session, no DB URL)
              └── claim / checkpoint / complete

Approved tools (never arbitrary shell)
  ├── local-ai/blender/run.py     (sandbox-exec, approved scripts)
  ├── local-ai/vision-specialist  (loopback Ollama Qwen3-VL)
  └── deterministic validators    (geometry, GLB check.mjs, director/announcer/strategy/model eval)
```

The worker does not open a public port. It polls the website the same way the gateway sends heartbeats (`LOCAL_AI_HEARTBEAT_URL`'s origin, or `AGENT_PLATFORM_SITE_URL`). Production Postgres stays on Render.

## Why not LangGraph (v1)

LangGraph would add checkpointing, but RacingCoach already needs a job lease, Admin approval, typed tools and Postgres that the Mac must not touch. A small state machine with `AgentCheckpoints` JSON and `FOR UPDATE SKIP LOCKED` covers resume after crash without a second orchestration runtime. Revisit if multi-agent graphs become the bottleneck.

## Data

Created lazily (`ensureAgentPlatformSchema`), additive only, like Local AI and AI Lab. Admin identity on jobs and audit uses `ON DELETE SET NULL` (inventory category `uploadsAsCoach`). Circuit jobs are not personal data. Driver Development and Setup Engineer (Phase 9) enqueue only for an authorized, verified Admin on their own account; Driver Development also requires AI Memory consent. The Mac worker receives synthetic fixtures only — never production telemetry, never another driver's memory, and never a simulator write. Race Strategy and Model Evaluation (Phase 10) also use held-out fixtures only: strategy never invents missing pit or fuel numbers and does not write live radio; model scores never auto-promote a model or change Production Routing. Shared technical notes (Phase 11) land in `AgentMemories` unverified; Admin approval may copy them into Memory Service `ai-lab/experiments`. Cron schedules tick on worker heartbeats and cannot enqueue Circuit Factory or pilot coaching.

## Priorities (lower number first)

1. Interactive RacingCoach requests (gateway inference slots)
2. Live coaching and commentary
3. User-requested analysis
4. Completed session analysis
5. Background circuit development
6. Experimental evaluations

The worker yields when Ollama already has production/lab load, when memory pressure is critical, when free disk is below the configured floor, or when quiet hours apply (unless overnight processing is on). Blender is exclusive: one render at a time.

## Loop safety

Every job carries frozen limits copied from the agent config at enqueue time. The worker cannot raise them. Termination: max iterations, max runtime, max model/tool calls, max output bytes, max artifact bytes, repeated failures, stall, diminishing returns, cancel, emergency stop. Critical geometry failures block approval regardless of visual scores.

## Tools

Build Initial Environment uses JSON scene ops (`src/lib/agentPlatform/sceneOps.ts`) applied by approved `scene_ops.py`. The centerline must be measured Track Data. Autonomous Blender jobs may only name scripts under `local-ai/blender/` that are listed as approved. `--prompt` codegen is not offered to autonomous agents. Upload to R2 still requires the existing `--approve-sha256` operator path; the worker never sees `ASSET_S3_*`.

## Circuit versions

Track Studio remains the publication gate (`VirtualCircuitVersions` draft → validated → published). Agent artifacts are drafts. Live Racing loads published layouts, then registered procedural configs. The optional Studio overlay shows the last approved Blender reference at medium quality or higher. It stays out of Live Racing, TV and published configurations.

Road Atlanta improvement jobs use Studio geometry. Worker 0.9.0 asks its local Ollama model for bounded vegetation and contour increments. Geometry rules cover unavailable or invalid model output and other objectives. The server measures the High quality scene using Track Data and the baked woodland and elevation grid. The job report records the planner, settings, tree counts, mesh counts and terrain deltas. Contour enhancement is decorative. Performance trades a level of terrain detail or 15% of tree density for a smaller scene.

Approval rebuilds against the latest saved layout and commits the job decision and Studio draft in one transaction. Conflicting proposals require another run. An open Studio checks for approvals every ten seconds and on focus, preserving local edits. Use 3D preview to compare any earlier revision, return to After, then Validate & save and Publish. Old Blender approvals do not contain Studio changes. Run those improvements again after deploying the site and restarting the worker.

## First circuit

Road Atlanta (`road-atlanta-full` / track key `roadatlanta full`). Measured outline and landscape stay authoritative. AI may only add estimated environment with that labelled in reports.
