import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { AI_MODELS } from '@/lib/aiModelList';
import { query, transaction } from '@/lib/db';
import { ensureUserSchema } from '@/lib/users';
import { defaultAgentConfig, parseAgentConfig, type AgentConfig } from './agentConfig';
import { CATALOG, catalogAgent } from './catalog';
import { initRun, publishIssues } from './graph';
import { WORKFLOW_TEMPLATES } from './templates';
import type { ExecutionStatus, GraphDefinition, Priority, RunState } from './types';

// Agent Studio's persistence (docs/agent-studio.md, Database). Every read and write of its tables goes through here,
// the queue (queue.ts) and the engine (engine.ts). Tables come from ensureUserSchema; the templates are seeded once.

let seeded: Promise<void> | null = null;

export async function ensureAgentStudio(): Promise<void> {
  await ensureUserSchema();
  seeded ??= seedTemplates().catch((error) => {
    seeded = null;
    throw error;
  });
  await seeded;
}

async function seedTemplates() {
  for (const t of WORKFLOW_TEMPLATES) {
    await transaction(async (client) => {
      const rows = await client.query<{ id: number }>(
        `INSERT INTO racingcoach."AgentStudioWorkflows" (key, name, description, trigger, draft)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT (key) DO NOTHING RETURNING id`,
        [t.key, t.name, t.description, t.trigger, JSON.stringify(t.graph)]
      );
      if (rows.rows.length === 0 || publishIssues(t.graph).length > 0) return;
      await client.query(
        `INSERT INTO racingcoach."AgentStudioWorkflowVersions" (workflow_id, version, graph, note) VALUES ($1, 1, $2, 'Template')`,
        [rows.rows[0].id, JSON.stringify(t.graph)]
      );
      await client.query(`UPDATE racingcoach."AgentStudioWorkflows" SET published_version = 1 WHERE id = $1`, [rows.rows[0].id]);
    });
  }
}

// ---- Agents ----

export type AgentRecord = { agentId: string; version: number; config: AgentConfig; updatedAt: string | null };

export async function readAgentConfigs(): Promise<Map<string, AgentRecord>> {
  await ensureAgentStudio();
  const rows = await query<{ agent_id: string; version: number; config: unknown; created_at: Date }>(
    `SELECT a.agent_id, v.version, v.config, v.created_at
     FROM racingcoach."AgentStudioAgents" a JOIN racingcoach."AgentStudioAgentVersions" v ON v.agent_id = a.agent_id AND v.version = a.current_version`
  );
  const result = new Map<string, AgentRecord>();
  for (const agent of CATALOG) {
    const row = rows.find((r) => r.agent_id === agent.id);
    result.set(agent.id, {
      agentId: agent.id,
      version: row?.version ?? 0,
      config: row ? parseAgentConfig(row.config, agent, AI_MODELS) : defaultAgentConfig(agent),
      updatedAt: row?.created_at.toISOString() ?? null,
    });
  }
  return result;
}

export async function saveAgentConfig(agentId: string, raw: unknown, note: string, userId: number): Promise<AgentRecord> {
  const agent = catalogAgent(agentId);
  if (!agent) throw new Error('Unknown agent');
  await ensureAgentStudio();
  const config = parseAgentConfig(raw, agent, AI_MODELS);
  return transaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`agent-studio-agent:${agentId}`]);
    const { rows } = await client.query<{ v: number }>(
      `SELECT COALESCE(MAX(version), 0) + 1 AS v FROM racingcoach."AgentStudioAgentVersions" WHERE agent_id = $1`,
      [agentId]
    );
    const version = rows[0].v;
    await client.query(
      `INSERT INTO racingcoach."AgentStudioAgentVersions" (agent_id, version, config, note, created_by) VALUES ($1, $2, $3, $4, $5)`,
      [agentId, version, JSON.stringify(config), note.slice(0, 300), userId]
    );
    await client.query(
      `INSERT INTO racingcoach."AgentStudioAgents" (agent_id, current_version, updated_by) VALUES ($1, $2, $3)
       ON CONFLICT (agent_id) DO UPDATE SET current_version = EXCLUDED.current_version, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [agentId, version, userId]
    );
    return { agentId, version, config, updatedAt: new Date().toISOString() };
  });
}

export async function listAgentVersions(agentId: string) {
  await ensureAgentStudio();
  return query<{ version: number; note: string; created_at: Date; config: AgentConfig }>(
    `SELECT version, note, created_at, config FROM racingcoach."AgentStudioAgentVersions" WHERE agent_id = $1 ORDER BY version DESC LIMIT 50`,
    [agentId]
  );
}

// ---- Workflows ----

export type WorkflowRow = {
  id: number;
  key: string;
  name: string;
  description: string;
  trigger: string;
  draft: GraphDefinition;
  draftUpdatedAt: string;
  publishedVersion: number | null;
  archived: boolean;
};

const toWorkflow = (r: {
  id: number; key: string; name: string; description: string; trigger: string; draft: GraphDefinition; draft_updated_at: Date; published_version: number | null; archived: boolean;
}): WorkflowRow => ({
  id: r.id, key: r.key, name: r.name, description: r.description, trigger: r.trigger, draft: r.draft,
  draftUpdatedAt: r.draft_updated_at.toISOString(), publishedVersion: r.published_version, archived: r.archived,
});

export async function listWorkflows(): Promise<WorkflowRow[]> {
  await ensureAgentStudio();
  const rows = await query<Parameters<typeof toWorkflow>[0]>(`SELECT * FROM racingcoach."AgentStudioWorkflows" WHERE NOT archived ORDER BY id`);
  return rows.map(toWorkflow);
}

export async function readWorkflow(id: number): Promise<WorkflowRow | null> {
  await ensureAgentStudio();
  const rows = await query<Parameters<typeof toWorkflow>[0]>(`SELECT * FROM racingcoach."AgentStudioWorkflows" WHERE id = $1`, [id]);
  return rows[0] ? toWorkflow(rows[0]) : null;
}

export async function createWorkflow(input: { key: string; name: string; description: string; trigger: string; graph: GraphDefinition }, userId: number) {
  await ensureAgentStudio();
  const rows = await query<{ id: number }>(
    `INSERT INTO racingcoach."AgentStudioWorkflows" (key, name, description, trigger, draft, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [input.key, input.name.slice(0, 120), input.description.slice(0, 1000), input.trigger.slice(0, 200), JSON.stringify(input.graph), userId]
  );
  return rows[0].id;
}

export async function saveDraft(id: number, graph: GraphDefinition, meta: { name?: string; description?: string }, expectedUpdatedAt: string | null) {
  await ensureAgentStudio();
  const rows = await query<{ draft_updated_at: Date }>(
    `UPDATE racingcoach."AgentStudioWorkflows"
     SET draft = $2, draft_updated_at = now(), name = COALESCE($3, name), description = COALESCE($4, description)
     WHERE id = $1 AND ($5::timestamptz IS NULL OR date_trunc('milliseconds', draft_updated_at) = date_trunc('milliseconds', $5::timestamptz))
     RETURNING draft_updated_at`,
    [id, JSON.stringify(graph), meta.name?.slice(0, 120) ?? null, meta.description?.slice(0, 1000) ?? null, expectedUpdatedAt]
  );
  return rows[0]?.draft_updated_at.toISOString() ?? null;
}

export async function publishDraft(id: number, note: string, userId: number): Promise<{ version: number } | { issues: ReturnType<typeof publishIssues> }> {
  await ensureAgentStudio();
  return transaction(async (client) => {
    const { rows } = await client.query<{ draft: GraphDefinition }>(`SELECT draft FROM racingcoach."AgentStudioWorkflows" WHERE id = $1 FOR UPDATE`, [id]);
    if (!rows[0]) throw new Error('Unknown workflow');
    const issues = publishIssues(rows[0].draft);
    if (issues.length) return { issues };
    const next = await client.query<{ v: number }>(
      `SELECT COALESCE(MAX(version), 0) + 1 AS v FROM racingcoach."AgentStudioWorkflowVersions" WHERE workflow_id = $1`,
      [id]
    );
    const version = next.rows[0].v;
    await client.query(
      `INSERT INTO racingcoach."AgentStudioWorkflowVersions" (workflow_id, version, graph, note, published_by) VALUES ($1, $2, $3, $4, $5)`,
      [id, version, JSON.stringify(rows[0].draft), note.slice(0, 300), userId]
    );
    await client.query(`UPDATE racingcoach."AgentStudioWorkflows" SET published_version = $2 WHERE id = $1`, [id, version]);
    return { version };
  });
}

export async function listWorkflowVersions(id: number) {
  await ensureAgentStudio();
  return query<{ version: number; note: string; published_at: Date; graph: GraphDefinition }>(
    `SELECT version, note, published_at, graph FROM racingcoach."AgentStudioWorkflowVersions" WHERE workflow_id = $1 ORDER BY version DESC`,
    [id]
  );
}

// Restoring a version copies it into the draft (published versions never change)
export async function restoreVersion(id: number, version: number) {
  await ensureAgentStudio();
  const rows = await query(
    `UPDATE racingcoach."AgentStudioWorkflows" w SET draft = v.graph, draft_updated_at = now()
     FROM racingcoach."AgentStudioWorkflowVersions" v WHERE w.id = $1 AND v.workflow_id = w.id AND v.version = $2 RETURNING w.id`,
    [id, version]
  );
  return rows.length > 0;
}

export async function readPublishedGraph(id: number, version?: number): Promise<{ version: number; graph: GraphDefinition } | null> {
  await ensureAgentStudio();
  const rows = await query<{ version: number; graph: GraphDefinition }>(
    `SELECT v.version, v.graph FROM racingcoach."AgentStudioWorkflowVersions" v
     JOIN racingcoach."AgentStudioWorkflows" w ON w.id = v.workflow_id
     WHERE v.workflow_id = $1 AND v.version = COALESCE($2, w.published_version)`,
    [id, version ?? null]
  );
  return rows[0] ?? null;
}

// ---- Executions ----

export type ExecutionMode = 'production' | 'test' | 'dryRun';

export type ExecutionRow = {
  id: string;
  workflowId: number;
  workflowVersion: number | null;
  graph: GraphDefinition;
  agentVersions: Record<string, number>;
  agentConfigs: Record<string, AgentConfig>;
  subjectUserId: number | null;
  createdBy: number | null;
  mode: ExecutionMode;
  status: ExecutionStatus;
  priority: Priority;
  correlationId: string;
  input: Record<string, unknown>;
  runState: RunState;
  result: unknown;
  error: string | null;
  costUsd: number;
  tokens: number;
  nodeRuns: number;
  cancelRequested: boolean;
  publishedAt: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

type ExecDb = {
  id: string; workflow_id: number; workflow_version: number | null; graph: GraphDefinition; agent_versions: Record<string, number>;
  agent_configs: Record<string, AgentConfig>; subject_user_id: number | null; created_by: number | null; mode: ExecutionMode; status: ExecutionStatus;
  priority: number; correlation_id: string; input: Record<string, unknown>; run_state: RunState; result: unknown; error: string | null;
  cost_usd: number; tokens: number; node_runs: number; cancel_requested: boolean; published_at: Date | null; created_at: Date;
  started_at: Date | null; finished_at: Date | null;
};

const toExecution = (r: ExecDb): ExecutionRow => ({
  id: r.id, workflowId: r.workflow_id, workflowVersion: r.workflow_version, graph: r.graph, agentVersions: r.agent_versions,
  agentConfigs: r.agent_configs, subjectUserId: r.subject_user_id, createdBy: r.created_by, mode: r.mode, status: r.status,
  priority: r.priority as Priority, correlationId: r.correlation_id, input: r.input, runState: r.run_state, result: r.result, error: r.error,
  costUsd: Number(r.cost_usd), tokens: r.tokens, nodeRuns: r.node_runs, cancelRequested: r.cancel_requested,
  publishedAt: r.published_at?.toISOString() ?? null, createdAt: r.created_at.toISOString(), startedAt: r.started_at?.toISOString() ?? null,
  finishedAt: r.finished_at?.toISOString() ?? null,
});

export class DuplicateExecution extends Error {
  constructor(readonly executionId: string) {
    super('An execution with this idempotency key exists');
  }
}

// A new execution of a graph (a published version, or a draft in the Testing Lab), frozen with the agent versions it
// starts with. An idempotency key already used returns that execution instead (duplicate events start nothing new).
export async function createExecution(input: {
  workflowId: number;
  workflowVersion: number | null;
  graph: GraphDefinition;
  subjectUserId: number;
  createdBy: number | null;
  mode: ExecutionMode;
  input: Record<string, unknown>;
  idempotencyKey: string | null;
  parentExecutionId?: string | null;
  priority?: Priority;
}, client?: PoolClient): Promise<{ id: string; created: boolean }> {
  await ensureAgentStudio();
  const agents = await readAgentConfigs();
  const agentVersions = Object.fromEntries([...agents.values()].map((a) => [a.agentId, a.version]));
  const agentConfigs = Object.fromEntries([...agents.values()].map((a) => [a.agentId, a.config]));
  const id = randomUUID();
  // The subject is fixed here and in the input every handler reads: no input can point a run at someone else
  const runInput = { ...input.input, userId: input.subjectUserId };
  const run = initRun(input.graph, runInput, Date.now());
  const run_ = client ? client.query.bind(client) : query;
  const rows = await (run_ as typeof query)<{ id: string }>(
    `INSERT INTO racingcoach."AgentStudioExecutions"
       (id, workflow_id, workflow_version, graph, agent_versions, agent_configs, subject_user_id, created_by, mode, status, priority,
        idempotency_key, correlation_id, parent_execution_id, input, run_state)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'queued', $10, $11, $12, $13, $14, $15)
     ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING RETURNING id`,
    [
      id, input.workflowId, input.workflowVersion, JSON.stringify(input.graph), JSON.stringify(agentVersions), JSON.stringify(agentConfigs),
      input.subjectUserId, input.createdBy, input.mode, input.priority ?? input.graph.priority, input.idempotencyKey, randomUUID(),
      input.parentExecutionId ?? null, JSON.stringify(runInput), JSON.stringify(run),
    ]
  );
  if (rows.length === 0) {
    const existing = await query<{ id: string }>(`SELECT id FROM racingcoach."AgentStudioExecutions" WHERE idempotency_key = $1`, [input.idempotencyKey]);
    return { id: existing[0].id, created: false };
  }
  await appendEvent(id, 'execution.created', null, { mode: input.mode, workflowVersion: input.workflowVersion });
  return { id, created: true };
}

export async function readExecution(id: string): Promise<ExecutionRow | null> {
  await ensureAgentStudio();
  const rows = await query<ExecDb>(`SELECT * FROM racingcoach."AgentStudioExecutions" WHERE id = $1`, [id]);
  return rows[0] ? toExecution(rows[0]) : null;
}

export async function saveRun(id: string, patch: { status?: ExecutionStatus; runState?: RunState; result?: unknown; error?: string | null; started?: boolean; finished?: boolean }) {
  const run = patch.runState;
  await query(
    `UPDATE racingcoach."AgentStudioExecutions" SET
       status = COALESCE($2, status),
       run_state = COALESCE($3, run_state),
       result = CASE WHEN $4::boolean THEN $5::jsonb ELSE result END,
       error = CASE WHEN $6::boolean THEN $7 ELSE error END,
       cost_usd = COALESCE($8, cost_usd), tokens = COALESCE($9, tokens), node_runs = COALESCE($10, node_runs),
       started_at = CASE WHEN $11 AND started_at IS NULL THEN now() ELSE started_at END,
       finished_at = CASE WHEN $12 THEN now() ELSE finished_at END,
       updated_at = now()
     WHERE id = $1`,
    [
      id, patch.status ?? null, run ? JSON.stringify(run) : null, patch.result !== undefined, patch.result === undefined ? null : JSON.stringify(patch.result),
      patch.error !== undefined, patch.error ?? null, run?.usage.costUsd ?? null, run ? Math.round(run.usage.tokens) : null, run?.usage.nodeRuns ?? null,
      patch.started ?? false, patch.finished ?? false,
    ]
  );
}

export type ExecutionSummary = Omit<ExecutionRow, 'graph' | 'runState' | 'agentConfigs' | 'agentVersions' | 'input' | 'result'> & {
  workflowName: string;
  subjectName: string | null;
};

export async function listExecutions(filter: { status?: string; workflowId?: number; mode?: string; limit?: number; active?: boolean }): Promise<ExecutionSummary[]> {
  await ensureAgentStudio();
  const rows = await query<ExecDb & { workflow_name: string; subject_name: string | null }>(
    `SELECT e.id, e.workflow_id, e.workflow_version, e.subject_user_id, e.created_by, e.mode, e.status, e.priority, e.correlation_id, e.error,
            e.cost_usd, e.tokens, e.node_runs, e.cancel_requested, e.published_at, e.created_at, e.started_at, e.finished_at,
            w.name AS workflow_name, u.user_name AS subject_name
     FROM racingcoach."AgentStudioExecutions" e
     JOIN racingcoach."AgentStudioWorkflows" w ON w.id = e.workflow_id
     LEFT JOIN racingcoach."Users" u ON u.id = e.subject_user_id
     WHERE ($1::text IS NULL OR e.status = $1) AND ($2::int IS NULL OR e.workflow_id = $2) AND ($3::text IS NULL OR e.mode = $3)
       AND (NOT $5 OR e.status IN ('queued','running','awaitingApproval'))
     ORDER BY e.created_at DESC LIMIT $4`,
    [filter.status ?? null, filter.workflowId ?? null, filter.mode ?? null, Math.min(filter.limit ?? 50, 200), filter.active ?? false]
  );
  return rows.map((r) => {
    const full: Partial<ExecutionRow> = toExecution({
      ...r, graph: {} as GraphDefinition, run_state: {} as RunState, agent_configs: {}, agent_versions: {}, input: {}, result: null,
    });
    for (const key of ['graph', 'runState', 'agentConfigs', 'agentVersions', 'input', 'result'] as const) delete full[key];
    return { ...(full as ExecutionSummary), workflowName: r.workflow_name, subjectName: r.subject_name };
  });
}

export async function requestCancel(id: string): Promise<boolean> {
  const rows = await query(
    `UPDATE racingcoach."AgentStudioExecutions" SET cancel_requested = true, updated_at = now()
     WHERE id = $1 AND status IN ('queued','running','awaitingApproval') RETURNING id`,
    [id]
  );
  return rows.length > 0;
}

// ---- Events ----

export type StudioEvent = { id: number; at: string; type: string; nodeId: string | null; data: Record<string, unknown> };

export async function appendEvent(executionId: string, type: string, nodeId: string | null, data: Record<string, unknown> = {}): Promise<void> {
  await query(`INSERT INTO racingcoach."AgentStudioEvents" (execution_id, type, node_id, data) VALUES ($1, $2, $3, $4)`, [
    executionId, type, nodeId, JSON.stringify(data),
  ]);
}

export async function readEvents(executionId: string, afterId = 0, limit = 500): Promise<StudioEvent[]> {
  const rows = await query<{ id: string; at: Date; type: string; node_id: string | null; data: Record<string, unknown> }>(
    `SELECT id, at, type, node_id, data FROM racingcoach."AgentStudioEvents" WHERE execution_id = $1 AND id > $2 ORDER BY id LIMIT $3`,
    [executionId, afterId, limit]
  );
  return rows.map((r) => ({ id: Number(r.id), at: r.at.toISOString(), type: r.type, nodeId: r.node_id, data: r.data }));
}

// ---- Node runs ----

export type NodeRunRecord = {
  executionId: string; nodeId: string; nodeKind: string; handler: string | null; agentId: string | null; agentVersion: number | null;
  iteration: number; attempt: number; status: string; outcome: string | null; model: string | null; provider: string | null;
  target: string | null; inputSummary: unknown; output: unknown; validation: unknown; error: string | null; inputTokens: number | null;
  outputTokens: number | null; costUsd: number | null; latencyMs: number | null; startedAt: Date; finishedAt: Date;
};

export async function insertNodeRun(r: NodeRunRecord): Promise<void> {
  await query(
    `INSERT INTO racingcoach."AgentStudioNodeRuns"
       (execution_id, node_id, node_kind, handler, agent_id, agent_version, iteration, attempt, status, outcome, model, provider, target,
        input_summary, output, validation, error, input_tokens, output_tokens, cost_usd, latency_ms, started_at, finished_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)`,
    [
      r.executionId, r.nodeId, r.nodeKind, r.handler, r.agentId, r.agentVersion, r.iteration, r.attempt, r.status, r.outcome, r.model, r.provider,
      r.target, json(r.inputSummary), json(r.output), json(r.validation), r.error?.slice(0, 2000) ?? null, r.inputTokens, r.outputTokens,
      r.costUsd, r.latencyMs, r.startedAt, r.finishedAt,
    ]
  );
}

// Stored outputs are capped so one node can't fill the table; the full value stays in the run state
const json = (value: unknown) => {
  if (value === undefined || value === null) return null;
  const text = JSON.stringify(value);
  return text.length > 60_000 ? JSON.stringify({ truncated: true, preview: text.slice(0, 2000) }) : text;
};

export async function readNodeRuns(executionId: string) {
  return query<{
    id: string; node_id: string; node_kind: string; handler: string | null; agent_id: string | null; agent_version: number | null; iteration: number;
    attempt: number; status: string; outcome: string | null; model: string | null; provider: string | null; target: string | null; input_summary: unknown;
    output: unknown; validation: unknown; error: string | null; input_tokens: number | null; output_tokens: number | null; cost_usd: number | null;
    latency_ms: number | null; started_at: Date; finished_at: Date | null;
  }>(`SELECT * FROM racingcoach."AgentStudioNodeRuns" WHERE execution_id = $1 ORDER BY id`, [executionId]);
}

// ---- Approvals ----

export async function openApproval(executionId: string, nodeId: string, prompt: string): Promise<void> {
  await query(
    `INSERT INTO racingcoach."AgentStudioApprovals" (execution_id, node_id, prompt, status) VALUES ($1, $2, $3, 'pending')
     ON CONFLICT (execution_id, node_id) WHERE status = 'pending' DO NOTHING`,
    [executionId, nodeId, prompt.slice(0, 500)]
  );
}

export async function listApprovals(pendingOnly = true) {
  await ensureAgentStudio();
  return query<{ id: number; execution_id: string; node_id: string; prompt: string; status: string; created_at: Date; decided_at: Date | null; workflow_name: string }>(
    `SELECT a.id, a.execution_id, a.node_id, a.prompt, a.status, a.created_at, a.decided_at, w.name AS workflow_name
     FROM racingcoach."AgentStudioApprovals" a
     JOIN racingcoach."AgentStudioExecutions" e ON e.id = a.execution_id
     JOIN racingcoach."AgentStudioWorkflows" w ON w.id = e.workflow_id
     WHERE NOT $1 OR a.status = 'pending' ORDER BY a.created_at DESC LIMIT 100`,
    [pendingOnly]
  );
}

// Decides a pending approval once; null when there was none pending (already decided, or canceled)
export async function decideApproval(executionId: string, nodeId: string, approved: boolean, userId: number, note: string) {
  const rows = await query<{ id: number }>(
    `UPDATE racingcoach."AgentStudioApprovals" SET status = $3, decided_by = $4, decided_at = now(), note = $5
     WHERE execution_id = $1 AND node_id = $2 AND status = 'pending' RETURNING id`,
    [executionId, nodeId, approved ? 'approved' : 'rejected', userId, note.slice(0, 500)]
  );
  return rows[0]?.id ?? null;
}

// ---- Effects ----

// Runs a consequential action once per execution and node: the claim row is written first, in its own statement,
// so a second attempt (a retry, a resumed run, a duplicate task) finds it and returns its recorded result
export async function onceEffect<T>(executionId: string, nodeId: string, act: () => Promise<T>): Promise<{ result: T; repeated: boolean }> {
  const claimed = await query(
    `INSERT INTO racingcoach."AgentStudioEffects" (execution_id, node_id, result) VALUES ($1, $2, '{"pending":true}') ON CONFLICT DO NOTHING RETURNING node_id`,
    [executionId, nodeId]
  );
  if (claimed.length === 0) {
    const rows = await query<{ result: T & { pending?: boolean } }>(
      `SELECT result FROM racingcoach."AgentStudioEffects" WHERE execution_id = $1 AND node_id = $2`,
      [executionId, nodeId]
    );
    if (rows[0]?.result && (rows[0].result as { pending?: boolean }).pending) throw new Error('This action was started before and its result is unknown; check it before retrying');
    return { result: rows[0].result, repeated: true };
  }
  try {
    const result = await act();
    await query(`UPDATE racingcoach."AgentStudioEffects" SET result = $3 WHERE execution_id = $1 AND node_id = $2`, [executionId, nodeId, JSON.stringify(result ?? {})]);
    return { result, repeated: false };
  } catch (error) {
    // It never happened: let a retry try again
    await query(`DELETE FROM racingcoach."AgentStudioEffects" WHERE execution_id = $1 AND node_id = $2`, [executionId, nodeId]);
    throw error;
  }
}
