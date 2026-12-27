import { AI_MODELS, isAiModel, type AiModel } from '@/lib/aiModelList';
import { query } from '@/lib/db';
import { liveServer } from '@/lib/localAi/state';
import { getLocalAiSettings, listLocalAiServers } from '@/lib/localAi/store';
import type { User } from '@/lib/users';
import { defaultAgentConfig } from './agentConfig';
import { CATALOG, catalogAgent } from './catalog';
import { agentSlotsInUse } from './engine';
import { analyzeFindings } from './findings';
import { publishIssues, retryNode, validateGraph } from './graph';
import { DRY_MEASURED, handlerFor, modelSlotsInUse, unimplementedHandlers } from './handlers';
import { checkCoaching, type CoachingOutput } from './quality';
import { enqueueExecution, readQueue, workerState } from './queue';
import {
  createExecution, decideApproval, ensureAgentStudio, readAgentConfigs, readExecution, readPublishedGraph, readWorkflow, requestCancel, saveAgentConfig, saveRun,
  appendEvent, type ExecutionMode,
} from './store';
import type { GraphDefinition, Priority } from './types';

// Agent Studio's operations for the Admin routes: starting, deciding, canceling and retrying executions, the
// Overview's figures, Performance & Evaluation, benchmarks and model comparison. Every function is called only after
// the route checked the Admin role.

export class StudioError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400) {
    super(message);
  }
}

// Checks a run's input against the graph's declared input; unknown keys are refused, userId is the server's
function checkInput(graph: GraphDefinition, raw: unknown): Record<string, unknown> {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (key === 'userId') continue;
    const type = graph.input[key];
    if (!type) throw new StudioError('inputUnknown', `This workflow takes no input named ${key}`);
    if (value === null || value === '' || value === undefined) continue;
    const ok =
      type === 'string' ? typeof value === 'string' && value.length <= 2000
      : type === 'number' ? typeof value === 'number' && Number.isFinite(value)
      : type === 'boolean' ? typeof value === 'boolean'
      : type === 'string[]' ? Array.isArray(value) && value.length <= 50 && value.every((v) => typeof v === 'string' && v.length <= 200)
      : Array.isArray(value) && value.length <= 50 && value.every((v) => typeof v === 'number' && Number.isFinite(v));
    if (!ok) throw new StudioError('inputType', `${key} must be ${type}`);
    out[key] = value;
  }
  return out;
}

// Starts an execution. The subject is always the Admin who starts it: a manual run never reads another driver's
// telemetry or memory (docs/agent-studio.md, Tenant isolation). Production runs use the published version; the
// Testing Lab may run the draft in test or dry-run mode.
export async function startExecution(admin: User, body: { workflowId: number; mode: ExecutionMode; useDraft?: boolean; input?: unknown; idempotencyKey?: string | null; priority?: number }) {
  const workflow = await readWorkflow(body.workflowId);
  if (!workflow) throw new StudioError('notFound', 'No such workflow', 404);
  let graph: GraphDefinition;
  let version: number | null;
  if (body.useDraft) {
    if (body.mode === 'production') throw new StudioError('draftProduction', 'A draft runs only in test or dry-run mode');
    const issues = validateGraph(workflow.draft);
    if (issues.length) throw new StudioError('invalidGraph', `The draft has ${issues.length} problem(s): ${issues[0].message}`);
    const unbound = publishIssues(workflow.draft).filter((i) => i.code === 'unbound');
    if (unbound.length && body.mode !== 'dryRun') throw new StudioError('unbound', unbound[0].message);
    graph = workflow.draft;
    version = null;
  } else {
    const published = await readPublishedGraph(workflow.id);
    if (!published) throw new StudioError('unpublished', 'This workflow has no published version yet');
    graph = published.graph;
    version = published.version;
  }
  const missing = unimplementedHandlers();
  const needed = graph.nodes.filter((n) => n.handler && missing.includes(n.handler));
  if (needed.length && body.mode !== 'dryRun') throw new StudioError('unbound', `${needed[0].label} has no handler on this server`);
  const priority = (typeof body.priority === 'number' && body.priority >= 0 && body.priority <= 4 ? Math.round(body.priority) : graph.priority) as Priority;
  const created = await createExecution({
    workflowId: workflow.id, workflowVersion: version, graph, subjectUserId: admin.id, createdBy: admin.id, mode: body.mode,
    input: checkInput(graph, body.input), idempotencyKey: body.idempotencyKey?.slice(0, 200) || null, priority,
  });
  if (created.created) await enqueueExecution(created.id, priority);
  return created;
}

export async function decide(admin: User, executionId: string, nodeId: string, approved: boolean, note: string) {
  const exec = await readExecution(executionId);
  if (!exec) throw new StudioError('notFound', 'No such execution', 404);
  const id = await decideApproval(executionId, nodeId, approved, admin.id, note);
  if (!id) throw new StudioError('notPending', 'That approval isn’t waiting any more', 409);
  await appendEvent(executionId, approved ? 'approval.approved' : 'approval.rejected', nodeId, { by: admin.id });
  await enqueueExecution(executionId, exec.priority);
}

export async function cancel(executionId: string) {
  const exec = await readExecution(executionId);
  if (!exec) throw new StudioError('notFound', 'No such execution', 404);
  if (!(await requestCancel(executionId))) throw new StudioError('final', 'That execution has already finished', 409);
  await appendEvent(executionId, 'execution.cancelRequested', null, {});
  // A paused execution has no task: give it one so the cancel is applied now
  await query(`UPDATE racingcoach."AgentStudioTasks" SET run_after = now() WHERE execution_id = $1 AND status = 'queued'`, [executionId]);
  await enqueueExecution(executionId, 0);
}

// A failed node of a failed execution, tried again from the checkpoint; the rest of the run is kept, and an
// external action already taken is never repeated (onceEffect)
export async function retry(executionId: string, nodeId: string) {
  const exec = await readExecution(executionId);
  if (!exec) throw new StudioError('notFound', 'No such execution', 404);
  if (exec.status !== 'failed') throw new StudioError('notFailed', 'Only a failed execution can be retried', 409);
  const run = exec.runState;
  if (!retryNode(exec.graph, run, nodeId)) throw new StudioError('notRetryable', 'That node didn’t fail', 409);
  await query(`UPDATE racingcoach."AgentStudioExecutions" SET finished_at = NULL WHERE id = $1`, [executionId]);
  await saveRun(executionId, { status: 'running', runState: run, error: null, result: null });
  await appendEvent(executionId, 'node.retryRequested', nodeId, {});
  await enqueueExecution(executionId, exec.priority);
}

// ---- Overview ----

export async function overview() {
  await ensureAgentStudio();
  const [counts] = await query<{ active: number; awaiting: number; completed24: number; failed24: number; cost24: number; cost30: number; runs30: number }>(
    `SELECT count(*) FILTER (WHERE status IN ('queued','running'))::int AS active,
            count(*) FILTER (WHERE status = 'awaitingApproval')::int AS awaiting,
            count(*) FILTER (WHERE status = 'completed' AND finished_at > now() - interval '24 hours')::int AS completed24,
            count(*) FILTER (WHERE status = 'failed' AND finished_at > now() - interval '24 hours')::int AS failed24,
            coalesce(sum(cost_usd) FILTER (WHERE created_at > now() - interval '24 hours'), 0)::float AS cost24,
            coalesce(sum(cost_usd) FILTER (WHERE created_at > now() - interval '30 days'), 0)::float AS cost30,
            count(*) FILTER (WHERE created_at > now() - interval '30 days')::int AS runs30
     FROM racingcoach."AgentStudioExecutions"`
  );
  const daily = await query<{ day: string; completed: number; failed: number; cost: number }>(
    `SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day,
            count(*) FILTER (WHERE status = 'completed')::int AS completed,
            count(*) FILTER (WHERE status IN ('failed','canceled'))::int AS failed,
            coalesce(sum(cost_usd), 0)::float AS cost
     FROM racingcoach."AgentStudioExecutions" WHERE created_at > now() - interval '14 days' GROUP BY 1 ORDER BY 1`
  );
  // Every AI call on the site, not only Agent Studio's: the routing picture the spec asks for
  const models = await query<{ provider: string; model: string; calls: number; failed: number; fallbacks: number; p50: number | null; cost: number }>(
    `SELECT provider, coalesce(actual_model, requested_model) AS model, count(*)::int AS calls,
            count(*) FILTER (WHERE status <> 'completed')::int AS failed, count(*) FILTER (WHERE is_fallback)::int AS fallbacks,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms)::int AS p50, coalesce(sum(cost_usd), 0)::float AS cost
     FROM racingcoach."AiInferenceEvents" WHERE started_at > now() - interval '24 hours'
     GROUP BY 1, 2 ORDER BY calls DESC LIMIT 20`
  ).catch(() => []);
  const failures = await query<{ id: string; workflow: string; error: string | null; finished_at: Date }>(
    `SELECT e.id, w.name AS workflow, e.error, e.finished_at FROM racingcoach."AgentStudioExecutions" e
     JOIN racingcoach."AgentStudioWorkflows" w ON w.id = e.workflow_id
     WHERE e.status = 'failed' AND e.finished_at > now() - interval '24 hours' ORDER BY e.finished_at DESC LIMIT 10`
  );
  const queue = await readQueue();
  const local = await localStatus();
  const alerts: { level: 'warning' | 'critical'; text: string }[] = [];
  const dead = Object.values(queue.lanes).reduce((a, l) => a + l.dead, 0);
  if (dead) alerts.push({ level: 'critical', text: `${dead} task(s) in the dead letter queue in the last 24 hours` });
  if (queue.lanes.live.oldestQueuedSeconds !== null && queue.lanes.live.oldestQueuedSeconds > 10) alerts.push({ level: 'critical', text: 'Live lane work has waited over 10 s' });
  if (counts.failed24 > 0 && counts.failed24 >= counts.completed24) alerts.push({ level: 'warning', text: 'More executions failed than completed in the last 24 hours' });
  if (counts.awaiting) alerts.push({ level: 'warning', text: `${counts.awaiting} execution(s) waiting for an approval` });
  if (local.mode !== 'cloudOnly' && !local.servers.some((s) => s.online)) alerts.push({ level: 'warning', text: 'Local AI is enabled but no server is online: calls fall back to the cloud' });
  const missing = unimplementedHandlers();
  if (missing.length) alerts.push({ level: 'warning', text: `Handlers not bound on this server: ${missing.join(', ')}` });
  return {
    counts, daily, models, local, alerts, queue: queue.lanes, worker: workerState(),
    slots: { agents: agentSlotsInUse(), models: modelSlotsInUse() },
    failures: failures.map((f) => ({ id: f.id, workflow: f.workflow, error: f.error, finishedAt: f.finished_at.toISOString() })),
  };
}

// The local models each registered server says it has installed and loaded (its heartbeat): discovered, never assumed
export async function localStatus() {
  const settings = await getLocalAiSettings().catch(() => null);
  const servers = await listLocalAiServers().catch(() => []);
  return {
    mode: settings?.mode ?? 'cloudOnly',
    servers: servers.map((s) => {
      const live = liveServer(s.id);
      const hb = live.heartbeat;
      const fresh = !!live.receivedAt && Date.now() - live.receivedAt < 30_000;
      return {
        id: s.id, label: s.label, enabled: s.enabled, online: fresh && hb?.runtime === 'ok',
        installedModels: hb?.installedModels ?? [], loadedModels: hb?.loadedModels ?? [], activeRequests: hb?.activeRequests ?? 0,
        maxConcurrency: s.maxConcurrency, freeMemoryBytes: hb?.freeMemoryBytes ?? null, totalMemoryBytes: hb?.totalMemoryBytes ?? null,
        circuit: live.circuit.status,
      };
    }),
  };
}

// ---- Agent Registry ----

export async function registry() {
  const configs = await readAgentConfigs();
  const stats = await query<{ agent_id: string; runs: number; failed: number; p50: number | null; cost: number; last: Date | null }>(
    `SELECT agent_id, count(*)::int AS runs, count(*) FILTER (WHERE status = 'failed')::int AS failed,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms)::int AS p50, coalesce(sum(cost_usd), 0)::float AS cost, max(started_at) AS last
     FROM racingcoach."AgentStudioNodeRuns" WHERE started_at > now() - interval '30 days' AND agent_id IS NOT NULL GROUP BY 1`
  );
  const byAgent = new Map(stats.map((s) => [s.agent_id, s]));
  const missing = new Set(unimplementedHandlers());
  return CATALOG.map((agent) => {
    const record = configs.get(agent.id);
    const s = byAgent.get(agent.id);
    return {
      ...agent,
      version: record?.version ?? 0,
      config: record?.config ?? defaultAgentConfig(agent),
      updatedAt: record?.updatedAt ?? null,
      stats: s ? { runs: s.runs, failed: s.failed, successRate: s.runs ? (s.runs - s.failed) / s.runs : null, p50Ms: s.p50, costUsd: s.cost, lastRunAt: s.last?.toISOString() ?? null } : null,
      unbound: [...missing].some((h) => h.startsWith(agent.id)),
    };
  });
}

export async function updateAgent(admin: User, agentId: string, config: unknown, note: string) {
  if (!catalogAgent(agentId)) throw new StudioError('notFound', 'No such agent', 404);
  return saveAgentConfig(agentId, config, note.slice(0, 300), admin.id);
}

// ---- Performance & Evaluation ----

export async function performance() {
  await ensureAgentStudio();
  const rows = await query<{ agent_id: string; target: string | null; model: string | null; runs: number; failed: number; p50: number | null; p95: number | null; cost: number; tokens: number }>(
    `SELECT agent_id, target, model, count(*)::int AS runs, count(*) FILTER (WHERE status = 'failed')::int AS failed,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms)::int AS p50,
            percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms)::int AS p95,
            coalesce(sum(cost_usd), 0)::float AS cost, coalesce(sum(coalesce(input_tokens,0) + coalesce(output_tokens,0)), 0)::int AS tokens
     FROM racingcoach."AgentStudioNodeRuns" WHERE started_at > now() - interval '30 days' AND agent_id IS NOT NULL
     GROUP BY 1, 2, 3 ORDER BY 1, runs DESC`
  );
  // QA verdicts: how often the first answer passed, and how many rewrites it took
  const qa = await query<{ node_id: string; workflow: string; checks: number; passed: number; unchanged: number }>(
    `SELECT r.node_id, w.name AS workflow, count(*)::int AS checks, count(*) FILTER (WHERE r.outcome = 'pass')::int AS passed,
            count(*) FILTER (WHERE (r.validation->>'unchanged')::boolean)::int AS unchanged
     FROM racingcoach."AgentStudioNodeRuns" r
     JOIN racingcoach."AgentStudioExecutions" e ON e.id = r.execution_id
     JOIN racingcoach."AgentStudioWorkflows" w ON w.id = e.workflow_id
     WHERE r.node_kind = 'evaluator' AND r.started_at > now() - interval '30 days' GROUP BY 1, 2`
  );
  const benchmarks = await query<{ id: number; dataset: string; agent_id: string; model: string; cases: number; passed: number; avg_latency_ms: number | null; cost_usd: number | null; created_at: Date }>(
    `SELECT id, dataset, agent_id, model, cases, passed, avg_latency_ms, cost_usd, created_at FROM racingcoach."AgentStudioBenchmarkRuns" ORDER BY created_at DESC LIMIT 50`
  );
  return {
    agents: rows,
    qa,
    benchmarks: benchmarks.map((b) => ({ ...b, created_at: b.created_at.toISOString() })),
    recommendations: routingRecommendations(rows),
  };
}

// Routing suggestions from measured runs only. Never applied by themselves: an Admin reads them and changes the
// agent's configuration in the Agent Registry (a new, audited version).
export function routingRecommendations(rows: { agent_id: string; target: string | null; model: string | null; runs: number; failed: number; p50: number | null; cost: number }[]) {
  const out: { agentId: string; text: string; basis: string }[] = [];
  const byAgent = new Map<string, typeof rows>();
  for (const r of rows) byAgent.set(r.agent_id, [...(byAgent.get(r.agent_id) ?? []), r]);
  for (const [agentId, list] of byAgent) {
    const local = list.filter((r) => r.target === 'local');
    const cloud = list.filter((r) => r.target === 'cloud');
    const sum = (l: typeof rows) => ({ runs: l.reduce((a, r) => a + r.runs, 0), failed: l.reduce((a, r) => a + r.failed, 0), cost: l.reduce((a, r) => a + r.cost, 0) });
    const l = sum(local), c = sum(cloud);
    if (l.runs >= 20 && c.runs >= 20) {
      const lRate = 1 - l.failed / l.runs, cRate = 1 - c.failed / c.runs;
      if (lRate >= cRate - 0.02 && c.cost > 0) out.push({ agentId, text: 'Local runs succeed as often as cloud runs: keeping Automatic routing saves cloud cost', basis: `local ${Math.round(lRate * 100)}% of ${l.runs}, cloud ${Math.round(cRate * 100)}% of ${c.runs}` });
      else if (lRate < cRate - 0.1) out.push({ agentId, text: 'Local runs fail noticeably more often: consider Cloud only for this agent', basis: `local ${Math.round(lRate * 100)}% of ${l.runs}, cloud ${Math.round(cRate * 100)}% of ${c.runs}` });
    }
    const all = sum(list);
    if (all.runs >= 20 && all.failed / all.runs > 0.2) out.push({ agentId, text: 'More than 1 run in 5 fails: look at its errors in Execution History before changing anything', basis: `${all.failed} of ${all.runs} in 30 days` });
  }
  return out;
}

// ---- Benchmarks and the Testing Lab's model comparison ----

const BENCHMARK_CASES = [
  { id: 'coaching-en', language: 'en' },
  { id: 'coaching-de', language: 'de' },
] as const;

// The Driver Coach's synthesis on the built-in fixture session, with each model, checked by the same deterministic
// QA the workflow uses. Synthetic data only: no driver's laps. Each call is a real model call (siteAiCall, counted).
export async function compareModels(admin: User, models: string[], save: boolean) {
  const picked = [...new Set(models)].filter((m): m is AiModel => isAiModel(m)).slice(0, 3);
  if (!picked.length) throw new StudioError('models', `Pick 1 to 3 of: ${AI_MODELS.join(', ')}`);
  const findings = analyzeFindings(DRY_MEASURED as never);
  const handler = handlerFor('coach.synthesize')!;
  const agent = catalogAgent('driver-coach')!;
  const configs = await readAgentConfigs();
  const config = configs.get(agent.id)?.config ?? defaultAgentConfig(agent);
  const results = [];
  for (const model of picked) {
    const cases = [];
    for (const c of BENCHMARK_CASES) {
      const started = Date.now();
      const controller = new AbortController();
      try {
        const res = await handler(
          { findings, language: c.language },
          { executionId: 'benchmark', nodeId: 'coach', subject: { ...admin, preferredLanguage: c.language } as User, mode: 'test', agent: config, signal: controller.signal, previousOutput: undefined, forceModel: model }
        );
        const verdict = res.outcome === 'success' ? checkCoaching(res.output as CoachingOutput, findings, { language: c.language }) : null;
        cases.push({ case: c.id, pass: !!verdict?.pass, issues: verdict?.issues ?? [res.error ?? 'Failed'], latencyMs: Date.now() - started, costUsd: res.metrics?.costUsd ?? 0, tokens: (res.metrics?.inputTokens ?? 0) + (res.metrics?.outputTokens ?? 0), output: res.output ?? null });
      } catch (error) {
        cases.push({ case: c.id, pass: false, issues: [error instanceof Error ? error.message.slice(0, 300) : 'Failed'], latencyMs: Date.now() - started, costUsd: 0, tokens: 0, output: null });
      }
    }
    const summary = {
      model, cases: cases.length, passed: cases.filter((c) => c.pass).length,
      avgLatencyMs: Math.round(cases.reduce((a, c) => a + c.latencyMs, 0) / cases.length), costUsd: cases.reduce((a, c) => a + c.costUsd, 0), results: cases,
    };
    if (save) {
      await query(
        `INSERT INTO racingcoach."AgentStudioBenchmarkRuns" (dataset, agent_id, model, cases, passed, avg_latency_ms, cost_usd, results) VALUES ('coaching-fixture', $1, $2, $3, $4, $5, $6, $7)`,
        [agent.id, model, summary.cases, summary.passed, summary.avgLatencyMs, summary.costUsd, JSON.stringify(cases.map((c) => ({ case: c.case, pass: c.pass, issues: c.issues, latencyMs: c.latencyMs, costUsd: c.costUsd, tokens: c.tokens })))]
      );
    }
    results.push(summary);
  }
  return results;
}

export { readQueue };
