# Agent platform — testing

## Automated

```sh
npm run test:agent-platform
```

Pure tests (`scripts/agent-platform.test.mjs`): signing purpose isolation, config clamping (an agent cannot raise its own limits), job state transitions, duplicate prevention, resource pause rules, tool allowlists, Circuit Factory scene plans (measured Road Atlanta outline, invented centerline refused), Live Racing GLB quality/path/Admin gates, Broadcast Director and Race Announcer held-out scores (no production writes), Driver Development / Setup Engineer pilot gate and synthetic evidence (no simulator write, no cross-user memory), Race Strategy held-out fuel/pit numbers (no fabricated pit loss), Model Evaluation held-out scores (never auto-promotes), UTC cron schedules (circuit/pilot agents refused), shared memory notes (personal content refused, never write user memory).

Database tests (`scripts/agent-platform-db.test.mjs`) run only when `AGENT_PLATFORM_TEST_DATABASE_URL` points at a **local** Postgres database (same guard as other `*-db.test.mjs` files). They cover enqueue, claim, complete with an unapproved shared note, approve, refused circuit schedules, and a due schedule tick that does not double-enqueue in the same UTC minute.

Existing suites that must still pass after UI wiring: `npm run test:ai-lab`, `npm run test:local-ai`, `npm run test:virtual-circuit`, `npm run test:privacy-rights` (new tables listed in the inventory).

Blender smoke (Mac only, does not talk to the website):

```sh
python3 local-ai/blender/test.py
```

Vision specialist: included in `npm run test:local-ai`.

## Manual (Admin)

1. Sign in as Admin. Open `/model-learning#agentManagement`.
2. Overview must show worker online/offline from a real heartbeat, not placeholders. If the worker is down, the copy explains how to start `node local-ai/agent-worker.ts`.
3. Run Now on Resource Probe. History should show measured Blender version, Ollama tags, Qwen3-VL `/api/show` capabilities, disk and memory.
4. Emergency Stop, then confirm a queued job is not claimed. Clear the stop and Retry.
5. Pause All Background Work; confirm circuit jobs stay queued.
6. Reject/Approve controls only apply to `awaiting_approval` jobs.

## Fixtures vs real runs

Tests use in-memory fakes or a throwaway local database. `.blender-jobs/` and worker reports are real execution artifacts and must not be copied into tests as “passing” evidence. UI never displays invented FPS, queue depth or heartbeats.
