# Agent platform — decisions

## ADR-001 — Website owns the queue; Mac never gets the production database

Status: Accepted (2026-12-19)

The brief requires PostgreSQL durability and forbids a Mac connection to production Postgres. Jobs live in `racingcoach` on the website. The worker authenticates like the local-AI heartbeat (HMAC, registered `LOCAL_AI_SERVER_ID`) with a distinct signature purpose `agent`.

## ADR-002 — State machine instead of LangGraph for v1

Status: Accepted (2026-12-19)

See ARCHITECTURE.md. Checkpoints are JSON rows. Revisit if agent-to-agent graphs need compiled graphs.

## ADR-003 — Node worker, Python Blender

Status: Accepted (2026-12-19)

The gateway, signing module and vision CLI are Node. The worker is `local-ai/agent-worker.ts` so it can import `signRequest` without duplicating HMAC. Blender work stays in the existing Python CLI and sandbox.

## ADR-004 — No model-generated Python in autonomous loops

Status: Accepted (2026-12-19)

The blender CLI's `--prompt` path is for attended local agents. Autonomous jobs pass `--script` with an allowlisted file. Generated code can share the Blender interpreter (documented in `local-ai/blender/README.md`).

## ADR-005 — Cloud fallback off for autonomous work

Status: Accepted (2026-12-19)

Local models only unless an Admin sets `cloudFallback` on a specific agent. Usage and estimated cost are stored separately from local runs.

## ADR-006 — Default vision model is Qwen3-VL 8B Q8

Status: Accepted (2026-12-19)

Verified installed tag `qwen3-vl:8b-instruct-q8_0` (~10 GB). The 32B instruct tag is available but left optional so Blender and vision are less likely to compete for 128 GB unified memory at once.

## ADR-007 — Track Studio remains the publish gate

Status: Accepted (2026-12-19)

Agents produce drafts and reports. Validate/publish stay in Track Studio. Live Racing never requires a Blender asset.

## ADR-008 — Driver data stays in existing privacy boundaries

Status: Accepted (2026-12-19)

Circuit factory jobs are non-personal. Driver Development and Setup Engineer (Phase 9) enqueue only for authorized owner accounts, on the requester’s own verified account. Driver Development also requires AI Memory consent. The worker is given synthetic evidence only (no production telemetry, no other user’s memory). Setup hypotheses are never written to the simulator. Telemetry retention filters apply if a later phase sends retained summaries from the website.

Shared technical notes (Phase 11) are unverified until an Admin approves them. Approval may copy them into Memory Service `ai-lab/experiments` only (never a customer namespace). Cron schedules cannot start Circuit Factory or pilot coaching unattended.
