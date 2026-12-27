// Agent Studio's tables (docs/agent-studio.md, Database). Additive only, run by ensureUserSchema (users.ts) so the
// privacy erasure and export always find them. Every per-driver row hangs off "AgentStudioExecutions", whose
// subject_user_id cascades with the account (privacy category debriefs); Admin identity on configuration, versions
// and approvals is ON DELETE SET NULL (uploadsAsCoach). Large telemetry is never copied: an execution stores its
// measured findings and references (lap IDs), the lap files stay in "CollectorLaps" and the telemetry bucket.

export const AGENT_STUDIO_SCHEMA = [
  // The current configuration version of each registered agent (catalog.ts); no row means the defaults
  `CREATE TABLE IF NOT EXISTS racingcoach."AgentStudioAgents" (
     agent_id TEXT PRIMARY KEY CHECK (agent_id ~ '^[a-z][a-z0-9-]{1,60}$'),
     current_version INTEGER NOT NULL,
     updated_by INTEGER REFERENCES racingcoach."Users"(id) ON DELETE SET NULL,
     updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  // Immutable: an execution keeps the versions it started with
  `CREATE TABLE IF NOT EXISTS racingcoach."AgentStudioAgentVersions" (
     agent_id TEXT NOT NULL,
     version INTEGER NOT NULL,
     config JSONB NOT NULL,
     note TEXT NOT NULL DEFAULT '',
     created_by INTEGER REFERENCES racingcoach."Users"(id) ON DELETE SET NULL,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     PRIMARY KEY (agent_id, version)
   )`,
  `CREATE TABLE IF NOT EXISTS racingcoach."AgentStudioWorkflows" (
     id SERIAL PRIMARY KEY,
     key TEXT NOT NULL UNIQUE CHECK (key ~ '^[a-z0-9][a-z0-9-]{1,60}$'),
     name TEXT NOT NULL,
     description TEXT NOT NULL DEFAULT '',
     trigger TEXT NOT NULL DEFAULT '',
     draft JSONB NOT NULL,
     draft_updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     published_version INTEGER,
     archived BOOLEAN NOT NULL DEFAULT false,
     created_by INTEGER REFERENCES racingcoach."Users"(id) ON DELETE SET NULL,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  // Published versions never change; restoring one copies it into the draft
  `CREATE TABLE IF NOT EXISTS racingcoach."AgentStudioWorkflowVersions" (
     workflow_id INTEGER NOT NULL REFERENCES racingcoach."AgentStudioWorkflows"(id) ON DELETE CASCADE,
     version INTEGER NOT NULL,
     graph JSONB NOT NULL,
     note TEXT NOT NULL DEFAULT '',
     published_by INTEGER REFERENCES racingcoach."Users"(id) ON DELETE SET NULL,
     published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     PRIMARY KEY (workflow_id, version)
   )`,
  `CREATE TABLE IF NOT EXISTS racingcoach."AgentStudioExecutions" (
     id UUID PRIMARY KEY,
     workflow_id INTEGER NOT NULL REFERENCES racingcoach."AgentStudioWorkflows"(id) ON DELETE CASCADE,
     workflow_version INTEGER,
     graph JSONB NOT NULL,
     agent_versions JSONB NOT NULL DEFAULT '{}'::jsonb,
     agent_configs JSONB NOT NULL DEFAULT '{}'::jsonb,
     subject_user_id INTEGER REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
     created_by INTEGER REFERENCES racingcoach."Users"(id) ON DELETE SET NULL,
     mode TEXT NOT NULL CHECK (mode IN ('production','test','dryRun')),
     status TEXT NOT NULL,
     priority SMALLINT NOT NULL CHECK (priority BETWEEN 0 AND 4),
     idempotency_key TEXT,
     correlation_id UUID NOT NULL,
     parent_execution_id UUID,
     input JSONB NOT NULL DEFAULT '{}'::jsonb,
     run_state JSONB NOT NULL,
     result JSONB,
     error TEXT,
     cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
     tokens INTEGER NOT NULL DEFAULT 0,
     node_runs INTEGER NOT NULL DEFAULT 0,
     cancel_requested BOOLEAN NOT NULL DEFAULT false,
     published_at TIMESTAMPTZ,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     started_at TIMESTAMPTZ,
     finished_at TIMESTAMPTZ,
     updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS agent_studio_exec_idem ON racingcoach."AgentStudioExecutions" (idempotency_key) WHERE idempotency_key IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS agent_studio_exec_recent ON racingcoach."AgentStudioExecutions" (created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS agent_studio_exec_status ON racingcoach."AgentStudioExecutions" (status) WHERE status IN ('queued','running','awaitingApproval')`,
  `CREATE INDEX IF NOT EXISTS agent_studio_exec_subject ON racingcoach."AgentStudioExecutions" (subject_user_id)`,
  // One row per node attempt
  `CREATE TABLE IF NOT EXISTS racingcoach."AgentStudioNodeRuns" (
     id BIGSERIAL PRIMARY KEY,
     execution_id UUID NOT NULL REFERENCES racingcoach."AgentStudioExecutions"(id) ON DELETE CASCADE,
     node_id TEXT NOT NULL,
     node_kind TEXT NOT NULL,
     handler TEXT,
     agent_id TEXT,
     agent_version INTEGER,
     iteration INTEGER NOT NULL DEFAULT 0,
     attempt INTEGER NOT NULL DEFAULT 1,
     status TEXT NOT NULL,
     outcome TEXT,
     model TEXT,
     provider TEXT,
     target TEXT,
     input_summary JSONB,
     output JSONB,
     validation JSONB,
     error TEXT,
     input_tokens INTEGER,
     output_tokens INTEGER,
     cost_usd DOUBLE PRECISION,
     latency_ms INTEGER,
     started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     finished_at TIMESTAMPTZ
   )`,
  `CREATE INDEX IF NOT EXISTS agent_studio_noderuns_exec ON racingcoach."AgentStudioNodeRuns" (execution_id, id)`,
  `CREATE INDEX IF NOT EXISTS agent_studio_noderuns_agent ON racingcoach."AgentStudioNodeRuns" (agent_id, started_at DESC)`,
  // The observable event log Live Execution streams and replays (never a model's private reasoning)
  `CREATE TABLE IF NOT EXISTS racingcoach."AgentStudioEvents" (
     id BIGSERIAL PRIMARY KEY,
     execution_id UUID NOT NULL REFERENCES racingcoach."AgentStudioExecutions"(id) ON DELETE CASCADE,
     at TIMESTAMPTZ NOT NULL DEFAULT now(),
     type TEXT NOT NULL,
     node_id TEXT,
     data JSONB NOT NULL DEFAULT '{}'::jsonb
   )`,
  `CREATE INDEX IF NOT EXISTS agent_studio_events_exec ON racingcoach."AgentStudioEvents" (execution_id, id)`,
  // The durable priority queue (queue.ts): one task per execution step
  `CREATE TABLE IF NOT EXISTS racingcoach."AgentStudioTasks" (
     id UUID PRIMARY KEY,
     execution_id UUID NOT NULL REFERENCES racingcoach."AgentStudioExecutions"(id) ON DELETE CASCADE,
     priority SMALLINT NOT NULL CHECK (priority BETWEEN 0 AND 4),
     lane TEXT NOT NULL CHECK (lane IN ('live','interactive','background')),
     status TEXT NOT NULL CHECK (status IN ('queued','running','done','failed','dead','canceled')),
     run_after TIMESTAMPTZ NOT NULL DEFAULT now(),
     deadline TIMESTAMPTZ,
     attempts INTEGER NOT NULL DEFAULT 0,
     max_attempts INTEGER NOT NULL DEFAULT 5,
     lease_until TIMESTAMPTZ,
     claimed_by TEXT,
     dedupe_key TEXT NOT NULL,
     last_error TEXT,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS agent_studio_tasks_active ON racingcoach."AgentStudioTasks" (dedupe_key) WHERE status IN ('queued','running')`,
  `CREATE INDEX IF NOT EXISTS agent_studio_tasks_claim ON racingcoach."AgentStudioTasks" (lane, priority, run_after) WHERE status = 'queued'`,
  `CREATE TABLE IF NOT EXISTS racingcoach."AgentStudioApprovals" (
     id SERIAL PRIMARY KEY,
     execution_id UUID NOT NULL REFERENCES racingcoach."AgentStudioExecutions"(id) ON DELETE CASCADE,
     node_id TEXT NOT NULL,
     prompt TEXT NOT NULL,
     status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','canceled')),
     decided_by INTEGER REFERENCES racingcoach."Users"(id) ON DELETE SET NULL,
     decided_at TIMESTAMPTZ,
     note TEXT NOT NULL DEFAULT '',
     created_at TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS agent_studio_approvals_pending ON racingcoach."AgentStudioApprovals" (execution_id, node_id) WHERE status = 'pending'`,
  // Consequential actions, once per execution and node: a retry, a resume or a replay finds the row and never acts twice
  `CREATE TABLE IF NOT EXISTS racingcoach."AgentStudioEffects" (
     execution_id UUID NOT NULL REFERENCES racingcoach."AgentStudioExecutions"(id) ON DELETE CASCADE,
     node_id TEXT NOT NULL,
     result JSONB NOT NULL DEFAULT '{}'::jsonb,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     PRIMARY KEY (execution_id, node_id)
   )`,
  // Benchmark runs over the built-in fixtures (benchmarks.ts): synthetic data, no user
  `CREATE TABLE IF NOT EXISTS racingcoach."AgentStudioBenchmarkRuns" (
     id SERIAL PRIMARY KEY,
     dataset TEXT NOT NULL,
     agent_id TEXT NOT NULL,
     model TEXT NOT NULL,
     cases INTEGER NOT NULL,
     passed INTEGER NOT NULL,
     avg_latency_ms INTEGER,
     cost_usd DOUBLE PRECISION,
     results JSONB NOT NULL DEFAULT '[]'::jsonb,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
];
