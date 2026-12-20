# Agent platform — master plan

Autonomous AI agents for RacingCoach, run from AI Lab → Agent Management. The website holds durable job state in PostgreSQL. A local worker on the owner's Mac claims jobs over HMAC-signed APIs and runs approved tools (Blender, Qwen3-VL, deterministic validators). Nothing publishes a circuit, changes production models, or spends cloud budget without an Admin.

A new session should read this file, then [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md), then continue at the next incomplete phase.

## Host (verified 2026-12-19)

| Item | Value |
| --- | --- |
| Machine | MacBook Pro (Mac17,10), Apple M5 Max |
| CPU | 18 cores (6 performance + 12 efficiency) |
| GPU | 40-core Apple GPU, Metal 4 |
| Unified memory | 128 GB |
| Disk | 1.8 TB APFS; about 1.4 TB free |
| OS | macOS 27.3 (26C62) |
| Blender | 5.3.1 (`/Applications/Blender.app/Contents/MacOS/Blender`), bundled Python 3.13.13 |
| Cycles | Metal, device `Apple M5 Max (GPU - 40 cores)` |
| Ollama | 0.40.21 (`/usr/local/bin/ollama`), API on `127.0.0.1:11434` |
| Vision | `qwen3-vl:8b-instruct-q8_0` (8.2B, Q8_0, completion/vision/tools) and `qwen3-vl:32b-instruct` (33.4B, Q4_K_M) |
| Other local models | `qwen3-coder:30b`, `devstral-small-2`, `glm-4.7-flash`, `gpt-oss:20b`, `qwen3:8b`, `qwen3.8:27b`, `qwen4-uncensored:35b`, `clarivex-ai`, `qwen3-embedding:0.6b` |
| Gateway | `app.racingcoach.local-ai` on 127.0.0.1:8787 (launchd KeepAlive) |
| Existing Blender CLI | `local-ai/blender/` (sandboxed, no network listener) |
| Existing vision CLI | `local-ai/vision-specialist/` via `node local-ai/gateway.ts vision` |

Do not download additional models without approval. Default vision for agents: the 8B Q8 tag. Construction/codegen: `qwen3-coder:30b`. Cloud fallback off for autonomous work.

## Requirement checklist

States: Pending · In Progress · Implemented · Tested · Verified · Blocked

### Phase 1 — Discovery and plan

| ID | Requirement | State |
| --- | --- | --- |
| P1.1 | Verify Mac, Blender, Ollama, Qwen3-VL, launchd, disk | Verified |
| P1.2 | Persistent docs (this file, architecture, status, decisions, testing, operations) | Implemented |
| P1.3 | Reuse local AI HMAC, Track Studio, blender CLI, vision CLI | Implemented |

### Phase 2 — Durable runtime

| ID | Requirement | State |
| --- | --- | --- |
| P2.1 | PostgreSQL schema (definitions, jobs, events, checkpoints, artifacts, schedules, memories, worker heartbeats, audit) | Implemented |
| P2.2 | HMAC purpose `agent`; Mac worker has no production DB URL | Implemented |
| P2.3 | Queue, leases, recovery, cancel, retry, pause, approval | In Progress |
| P2.4 | Resource scheduler (priority, exclusive Blender, pause under pressure) | In Progress |
| P2.5 | Loop safety (iteration, time, tool, model, output, stall, diminishing returns) | In Progress |
| P2.6 | Typed tool registry; no unrestricted shell/FS/DB | In Progress |
| P2.7 | Local worker + launchd | Implemented |
| P2.8 | Tests: lifecycle, leases, limits, permissions, purpose isolation | In Progress |

### Phase 3 — Agent Management UI

| ID | Requirement | State |
| --- | --- | --- |
| P3.1 | AI Lab tab Agent Management (Admins only) | In Progress |
| P3.2 | Sections: Overview, Agents, Work Queue, Active Runs, Run History, Circuit Factory, Blender, Evaluations, Schedules, Resources, Agent Memory, Settings | In Progress |
| P3.3 | Real status (no fake metrics) | In Progress |
| P3.4 | Controls with confirmation for destructive actions | In Progress |

### Phase 4 — Blender and vision

| ID | Requirement | State |
| --- | --- | --- |
| P4.1 | Probe Blender version, engines, Metal | Tested |
| P4.2 | Test Connection / Test Render through approved scripts only | Tested |
| P4.3 | Qwen3-VL inspect of rendered views | Tested |
| P4.4 | Never run model-generated Python in autonomous jobs | Tested |

### Phases 5–7 — Circuit Factory and Live Racing

| ID | Requirement | State |
| --- | --- | --- |
| P5 | Circuit agents, structured scene ops, validation | Implemented |
| P6 | Road Atlanta demonstration, ≥2 real iterations, draft only | Tested |
| P7 | GLB in Live Racing with procedural fallback, quality levels, publish gate | Implemented |

### Phases 8–11 — Other agents and hardening

| ID | Requirement | State |
| --- | --- | --- |
| P8 | Broadcast Director + Race Announcer evaluation | Implemented |
| P9 | Driver Development + Setup Engineer (Admin pilot, authorized accounts) | Implemented |
| P10 | Race Strategy + Model Evaluation | Implemented |
| P11 | Memory integration, schedules, tests, operations | Implemented |

## Success criteria (from the project brief)

The owner can open AI Lab → Agent Management, see real Mac/Ollama/Qwen3-VL/Blender status, configure and run jobs, run Road Atlanta in Circuit Factory as drafts, approve/reject, preview in Live Racing, pause/stop workers, restart the worker without losing recoverable jobs, and read reports. Cloud spend stays off unless explicitly allowed.
