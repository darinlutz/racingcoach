# Agent Studio

Admin > AI Management > Agent Studio (`/admin/agent-studio`, Admins only, 404 otherwise): RacingCoach's multi-agent orchestration, workflow execution, visualization and evaluation. This document is the architecture assessment, the decisions behind it, and what is deliberately left for later.

## 1. Architecture assessment

### What already existed (and is reused, not replaced)

| Existing piece | Where | How Agent Studio uses it |
| --- | --- | --- |
| AI Model Control (per feature and caller category) | `src/lib/aiModels.ts`, `aiModelList.ts` | Every model call goes through `chatModel(feature, …)`; a new feature `agentStudio` was added the standard way (AI_FEATURES, AI_CALL_LIMITS, labels in six languages). |
| Local AI routing (Ollama on the Mac, fallback to cloud) | `src/lib/localAi/` | `chatModel` already routes local-or-cloud; Agent Studio reads the servers' heartbeats to show installed and loaded models (discovered, never assumed). |
| AiInferenceEvents (every model call recorded) | `localAi/events.ts` | Agent Studio's calls are recorded there automatically; the Overview reads it for the site-wide model picture. |
| `siteAiCall` (AiUsage tier Site, emergency stop) | `rateLimits.ts` | Every Agent Studio model call runs inside `siteAiCall('agentStudio')`, so the Paid AI switch and spend monitor stop it like any other. |
| The coaching pipeline (`measureCollectorSession`, Debrief Coach method, track-position and language checks) | `collectorSession.ts`, `coachingGuidance.ts`, `trackPositions.ts`, `i18n/englishWords.ts` | The Post-Race template's handlers wrap them; nothing is rewritten. |
| Setup Engineer, knowledge base, `checkSetupAnswer` | `setupEngineer.ts`, `engineering/` | The Setup Engineering template wraps them. |
| Engineering team (`engineerAnswer`) | `engineeringTeam.ts` | The Live Race Engineering template's engineer node calls it as is. |
| Meshy pilot | `vehicleGeneration/pilot.ts` | The 3D Asset template starts and awaits a generation through it. |
| AI Lab "Agent Management" (Mac worker jobs) | `src/lib/agentPlatform/` | Untouched. It runs local autonomous jobs (Circuit Factory); Agent Studio orchestrates site-side workflows. Its DECISIONS rejected LangGraph; Agent Studio follows the same reasoning. |
| Live Radio and its decision engine | `src/lib/liveRadio/` | Untouched: live alerts stay deterministic and never wait on a workflow (see §7). |

### What was created

`src/lib/agentStudio/`:

- `types.ts`, `graph.ts` (pure): the graph model, validation and scheduler. Tested by `npm run test:agent-studio`.
- `handlerSpecs.ts` (pure): what each node handler needs and may touch; `handlers.ts` (server): the implementations wrapping existing capabilities.
- `catalog.ts`, `agentConfig.ts` (pure): the Agent Registry's 29 agents in six departments, and their bounded, versioned configuration.
- `templates.ts` (pure): the five workflow templates.
- `findings.ts`, `quality.ts`, `live.ts`, `queueRules.ts` (pure): measured findings with stable IDs, the deterministic QA checks, live urgency/comms rules, queue lanes and backoff.
- `schema.ts`, `store.ts` (server): tables and data access; `engine.ts` (the Master Orchestrator); `queue.ts` (durable priority queue and worker); `service.ts` (operations for the routes); `routeHelpers.ts`.
- Routes under `src/app/api/admin/agent-studio/` and the UI in `src/components/agentStudio/` (text in `agentStudioText*.ts`).

### Conflicts found

- **Two "agent" systems.** AI Lab's Agent Management already exists. They don't overlap: that one runs long jobs on the Mac worker; this one orchestrates site workflows. The registry lists both kinds of agent.
- **Direct agents keep their own settings.** The Race Engineer, Live Radio, the announcers etc. run inside their features and keep AI Model Control / Live Radio settings. Their registry configuration applies only when a workflow runs them (shown as "Runs in its feature"). Rewiring them into the orchestrator would add latency to live paths and was not done.

## 2. Technology decisions

| Question | Decision | Why |
| --- | --- | --- |
| Graph runtime | Own TypeScript engine (`graph.ts` + `engine.ts`) | The graphs are small (≤ 80 nodes); we need exact control of checkpoints, budgets, approvals, back edges and replay, all persisted in our tables. LangGraph's checkpointer and state model would be a second source of truth; the existing agent platform rejected it for the same reason. The model layer stays LangChain (`createAgent`), as everywhere else. |
| Queue | PostgreSQL (`FOR UPDATE SKIP LOCKED`, leases) | Already the system of record, transactional with executions, survives restarts, no new paid service. Redis/BullMQ would add a Render Key Value instance and a second durable store for a load of a few executions a minute. Revisit only if sustained throughput passes ~50 tasks/s or sub-100 ms dispatch is needed. **No Redis was introduced.** |
| Visual graph | `@xyflow/react` 12 (MIT) | The standard React graph editor; one dependency for both the builder and live view. |
| Live updates | Server-Sent Events polling the persisted events table every 500 ms | Works with several server instances (any worker's events are seen), no WebSocket server, and the same events drive replay. |
| Tracing | Correlation ID per execution, events and node runs; OpenTelemetry deferred | No collector or backend exists to send spans to; adding one is infrastructure. The correlation ID and the node-run rows carry the same information and can be exported as spans later. |
| Large artifacts | Not copied | Executions keep findings and lap IDs; CSVs stay in `"CollectorLaps"` / R2. Node outputs are capped at 60 KB per row. |

## 3. Graph model

Node kinds: trigger, agent, model, tool, calculation, condition, parallel, merge, evaluator, loop, approval (human), output, success, failure. Edge kinds: `next`, `failure`, `timeout`, `true`/`false` (condition), `pass`/`fail` (evaluator), `approved`/`rejected` (approval), `exhausted` (loop limit). "Sequential", "parallel", "success" and "retry" from the brief map to `next` (several `next` edges fan out in parallel), success being `next`, and retry being node retries plus evaluator `fail` back edges.

- **Shared state**: `state.input.*` and one key per node `output`. Each key has exactly one writer (validated), so there are no merge conflicts; a merge node waits until every forward incoming edge is decided (taken or ruled out).
- **Cycles**: only bounded ones. A back edge is an evaluator's `fail` edge or an edge into a `loop` node whose target can reach its source; every other cycle is refused. Each loop/evaluator has `maxIterations` (1–10). Taking a back edge resets the loop body.
- **Validation** (`validateGraph`): shape and size, one trigger, a success terminal, allowed edge kinds per node kind, reachability and dead ends, required branches (condition true+false, evaluator pass, approval approved+rejected, loop exhausted), acyclicity outside back edges, single writer per key, handler exists and fits the kind, required inputs mapped to paths an ancestor writes, timeouts and retries in range. Publishing additionally refuses handlers not bound on the server.
- **Versions**: the draft is editable; publishing freezes it as an immutable version. An execution stores its graph, agent versions and agent configurations at creation, so later edits never change a running or historical execution.
- **Budgets**: per graph `maxCostUsd`, `maxTokens`, `maxNodeRuns`, `maxDurationMs` (ceilings 10 $, 2 M, 500, 60 min), checked between batches; per agent timeout, retries, concurrency and cost.

## 4. Orchestrator (`engine.ts`)

Deterministic; no model plans the graph. One step: applies a cancel, resumes nodes a stopped server left running, applies decided approvals, wakes waits that are due, then runs every ready node concurrently, checkpointing the run state after each node. Handler nodes get the agent's timeout (AbortController), retries with backoff (never for consequential handlers), and a per-agent concurrency slot. Approval nodes pause the execution (status `awaitingApproval`) without holding a worker. `asset.await`-style nodes return `waitMs`; the step ends and the queue schedules the next one later, so an external 3D job never occupies a worker.

Consequential effects (publishing a result, starting a Meshy job) run once per (execution, node) through `"AgentStudioEffects"`: a retry, resume, duplicate task or replay finds the claim and never acts twice. When an agent `requiresApproval`, a consequential node refuses to act in production unless an approved approval node precedes it on the path; no agent can change that (configuration is Admin-only, permissions are code).

Evaluation loops (Post-Race QA, Setup QA) use **deterministic** checks first (`quality.ts`: evidence IDs exist and match the area, no track positions, language, unchanged rewrite detection). An unchanged rewrite or the iteration limit ends at an "unvalidated" path that says so, instead of looping.

## 5. Queue (`queue.ts`)

`"AgentStudioTasks"`: one task per execution step, `dedupe_key` unique while active, priority P0–P4 in three lanes with their own slots (live 4, interactive 2, background 1), backlog limits (503 when full: backpressure), `run_after` for delays and backoff (5 s·2ⁿ, ≤ 10 min), `deadline`, 120 s leases renewed while a step runs, expired leases requeued (the engine resumes from the checkpoint), dead letter after 5 attempts (execution failed with the reason; "Try again" requeues from the checkpoint). Executions take an optional idempotency key. The worker starts on the live server from `instrumentation.ts` (behind `backgroundJobsEnabled`) and lazily on first use elsewhere; a daily sweep keeps production executions 90 days, test runs 30, finished tasks 7.

## 6. Security and tenant isolation

- Every route is Admin-only (404 otherwise), reads bodies with a cap and sends `no-store`. A test checks every route file.
- **Subject**: an execution's `subject_user_id` is fixed at creation and forced into `input.userId`; no handler accepts a user from its inputs. Manual runs (Testing Lab, production starts from the UI) always use the signed-in Admin's own account, so no workflow can read another driver's laps, history or memory.
- Permissions per handler are fixed in code (`handlerSpecs.ts`) and shown read-only; agents can't modify their own configuration or approvals.
- No key reaches the browser; node errors are scrubbed (`scrub` from the error monitor) before they're stored or streamed. Events are observable actions only, never a model's private reasoning.
- Privacy: executions (and their node runs, events, tasks, approvals, effects) cascade with the subject account, are in the inventory's `debriefs` category, exported (`coaching/agent_studio_executions.json`) and erased with it.

## 7. Live Radio

Unchanged, by design. Live alerts are decided by `radioEngine.ts` in milliseconds and must not wait on a workflow; the single ElevenLabs personality stays the only voice. The Live Race Engineering template runs the same `engineerAnswer` behind a deterministic urgency classifier and comms policy, for testing and measuring the path (P1, live lane), not as a replacement for Driver Radio's direct call.

## 8. Templates

1. **Post-Race Driver Analysis** (proof of concept): find session → validate laps (≥ 3 clean) → in parallel: measure + findings, circuit context, vehicle dynamics, driver history, Driver Rating → merge → Driver Coach synthesis → deterministic QA (≤ 3 iterations, rewrite with feedback) → result → publish (once).
2. **Setup Engineering**: session → setup context + rotation → Setup Engineer → setup QA loop → human approval → publish.
3. **Live Race Engineering**: classify urgency → engineer → comms policy (length, repetition) → result.
4. **3D Asset Production**: human approval → start Meshy generation (once) → await the external job (no worker held) → result.
5. **Visual Coaching**: a draft only; its handler isn't bound yet (Visual Coaching keeps its own pipeline), so it can be dry-run but not published.

## 9. Evaluation

Performance & Evaluation shows 30 days of node runs by agent, model and target (local/cloud), QA pass rates and benchmark history. Routing suggestions are computed from measured runs only (≥ 20 of each kind) and **never applied automatically**: an Admin changes the agent in the registry, as a new audited version. The Testing Lab runs workflows in dry-run (fixtures, no model call, no cost) or test mode (real models, own laps, nothing published), and compares up to 3 models on a built-in fixture session scored by the same QA.

## 10. Deviations from the brief, and what's next

- No WebSockets: SSE is enough for one-way streams.
- OpenTelemetry deferred (§2).
- Model "capabilities" are declared per agent, not probed; local model discovery is from heartbeats.
- Direct agents aren't rewired into the orchestrator (§1).
- No AI planner: every workflow is a validated graph. If AI planning is added, its output must be a `GraphDefinition` passed through `validateGraph` and run as a test first.
- Next: bind the Visual Coaching handler, event triggers (a completed session starting Post-Race automatically, with an idempotency key per session), per-driver opt-in before automatic runs on other accounts, span export.

## Tests

`npm run test:agent-studio` (pure graph, templates, findings, QA, queue rules, route guards).
