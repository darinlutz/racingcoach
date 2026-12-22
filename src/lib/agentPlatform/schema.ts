// Agent platform tables (docs/agent-platform/ARCHITECTURE.md). Additive only, created on first use.

export const AGENT_PLATFORM_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS racingcoach."AgentDefinitions" (
     id TEXT PRIMARY KEY CHECK (id ~ '^[a-z][a-z0-9-]{1,40}$'),
     kind TEXT NOT NULL,
     name TEXT NOT NULL,
     description TEXT NOT NULL DEFAULT '',
     enabled BOOLEAN NOT NULL DEFAULT false,
     config JSONB NOT NULL DEFAULT '{}'::jsonb,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE TABLE IF NOT EXISTS racingcoach."AgentJobs" (
     id UUID PRIMARY KEY,
     agent_id TEXT NOT NULL REFERENCES racingcoach."AgentDefinitions"(id),
     kind TEXT NOT NULL,
     status TEXT NOT NULL,
     priority SMALLINT NOT NULL,
     objective TEXT NOT NULL,
     circuit TEXT,
     idempotency_key TEXT NOT NULL,
     config JSONB NOT NULL,
     payload JSONB NOT NULL DEFAULT '{}'::jsonb,
     result JSONB,
     error TEXT,
     iteration INTEGER NOT NULL DEFAULT 0,
     model_calls INTEGER NOT NULL DEFAULT 0,
     tool_calls INTEGER NOT NULL DEFAULT 0,
     created_by INTEGER REFERENCES racingcoach."Users"(id) ON DELETE SET NULL,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     started_at TIMESTAMPTZ,
     finished_at TIMESTAMPTZ,
     lease_until TIMESTAMPTZ,
     claimed_by TEXT,
     cancel_requested BOOLEAN NOT NULL DEFAULT false,
     approval_required BOOLEAN NOT NULL DEFAULT true
   )`,
  `CREATE INDEX IF NOT EXISTS agent_jobs_status ON racingcoach."AgentJobs" (status, priority, created_at)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS agent_jobs_active_dup ON racingcoach."AgentJobs" (idempotency_key) WHERE status IN ('queued','claimed','running','paused','awaiting_approval')`,
  `CREATE TABLE IF NOT EXISTS racingcoach."AgentJobEvents" (
     id BIGSERIAL PRIMARY KEY,
     job_id UUID NOT NULL REFERENCES racingcoach."AgentJobs"(id) ON DELETE CASCADE,
     at TIMESTAMPTZ NOT NULL DEFAULT now(),
     type TEXT NOT NULL,
     detail JSONB
   )`,
  `CREATE INDEX IF NOT EXISTS agent_job_events_job ON racingcoach."AgentJobEvents" (job_id, at)`,
  `CREATE TABLE IF NOT EXISTS racingcoach."AgentCheckpoints" (
     job_id UUID PRIMARY KEY REFERENCES racingcoach."AgentJobs"(id) ON DELETE CASCADE,
     step TEXT NOT NULL,
     state JSONB NOT NULL,
     updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE TABLE IF NOT EXISTS racingcoach."AgentArtifacts" (
     id UUID PRIMARY KEY,
     job_id UUID NOT NULL REFERENCES racingcoach."AgentJobs"(id) ON DELETE CASCADE,
     kind TEXT NOT NULL,
     path TEXT NOT NULL,
     sha256 TEXT,
     bytes INTEGER,
     glb BYTEA,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS agent_artifacts_job ON racingcoach."AgentArtifacts" (job_id)`,
  `ALTER TABLE racingcoach."AgentArtifacts" ADD COLUMN IF NOT EXISTS glb BYTEA`,
  `CREATE TABLE IF NOT EXISTS racingcoach."AgentSchedules" (
     id BIGSERIAL PRIMARY KEY,
     agent_id TEXT NOT NULL REFERENCES racingcoach."AgentDefinitions"(id) ON DELETE CASCADE,
     cron TEXT NOT NULL,
     payload JSONB NOT NULL DEFAULT '{}'::jsonb,
     enabled BOOLEAN NOT NULL DEFAULT true,
     last_enqueued_at TIMESTAMPTZ
   )`,
  `CREATE TABLE IF NOT EXISTS racingcoach."AgentMemories" (
     id UUID PRIMARY KEY,
     scope TEXT NOT NULL,
     key TEXT NOT NULL,
     body TEXT NOT NULL,
     confidence REAL,
     provenance TEXT NOT NULL,
     job_id UUID REFERENCES racingcoach."AgentJobs"(id) ON DELETE SET NULL,
     approved BOOLEAN NOT NULL DEFAULT false,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     expires_at TIMESTAMPTZ
   )`,
  `CREATE INDEX IF NOT EXISTS agent_memories_scope ON racingcoach."AgentMemories" (scope, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS racingcoach."AgentWorkerHeartbeats" (
     server_id TEXT PRIMARY KEY,
     received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     payload JSONB NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS racingcoach."AgentAuditLog" (
     id BIGSERIAL PRIMARY KEY,
     at TIMESTAMPTZ NOT NULL DEFAULT now(),
     user_id INTEGER REFERENCES racingcoach."Users"(id) ON DELETE SET NULL,
     action TEXT NOT NULL,
     target TEXT,
     outcome TEXT NOT NULL,
     detail JSONB
   )`,
  `CREATE INDEX IF NOT EXISTS agent_audit_at ON racingcoach."AgentAuditLog" (at DESC)`,
  // Each Start improvement loop press in Circuit Factory, per circuit, kept so the page can say how many loops a
  // circuit has had and what became of their jobs. No user: the jobs carry who queued them.
  `CREATE TABLE IF NOT EXISTS racingcoach."CircuitImprovementLoops" (
     id UUID PRIMARY KEY,
     circuit TEXT NOT NULL,
     grp TEXT NOT NULL CHECK (grp IN ('circuit','broadcast')),
     objectives TEXT[] NOT NULL,
     job_ids UUID[] NOT NULL,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS circuit_improvement_loops_circuit ON racingcoach."CircuitImprovementLoops" (circuit, created_at DESC)`,
  // Save Draft, Validate, and Publish: once every job of the loop has finished, the Circuit Publisher (loopPublish.ts)
  // validates the circuit's latest Track Studio draft and publishes it. publish_status NULL until then.
  `ALTER TABLE racingcoach."CircuitImprovementLoops" ADD COLUMN IF NOT EXISTS publish BOOLEAN NOT NULL DEFAULT false`,
  `ALTER TABLE racingcoach."CircuitImprovementLoops" ADD COLUMN IF NOT EXISTS publish_status TEXT`,
  `ALTER TABLE racingcoach."CircuitImprovementLoops" ADD COLUMN IF NOT EXISTS publish_note TEXT`,
  `ALTER TABLE racingcoach."CircuitImprovementLoops" ADD COLUMN IF NOT EXISTS published_revision INTEGER`,
  `ALTER TABLE racingcoach."CircuitImprovementLoops" ADD COLUMN IF NOT EXISTS publish_at TIMESTAMPTZ`,
];
