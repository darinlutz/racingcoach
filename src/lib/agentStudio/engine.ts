import { getUserById } from '@/lib/users';
import { scrub } from '@/lib/errorFingerprint';
import { query } from '@/lib/db';
import type { AgentConfig } from './agentConfig';
import { catalogAgent } from './catalog';
import { applyResult, getPath, markRunning, overBudget, readyNodes, resolveInputs, resumeRun, runOutcome, evaluateCondition } from './graph';
import { handlerFor, type HandlerResult } from './handlers';
import { handlerSpec } from './handlerSpecs';
import { appendEvent, insertNodeRun, openApproval, readExecution, saveRun, type ExecutionRow } from './store';
import { HANDLER_KINDS, type GraphDefinition, type NodeDef, type RunState } from './types';

// The Master Orchestrator (docs/agent-studio.md): a deterministic service, not a model. It takes one step of an
// execution at a time (queue.ts claims the task): resumes nodes a stopped server left running, runs every ready node
// (independent ones concurrently), follows edges, checkpoints the run state after each node, enforces the graph's
// budgets and each agent's timeout, retries and concurrency, opens approvals, and finishes the execution. The graph
// rules themselves are graph.ts's, pure and tested.

export type StepResult = { kind: 'done' } | { kind: 'paused' } | { kind: 'wait'; ms: number };

const agentSlots = new Map<string, { active: number; waiting: (() => void)[] }>();
async function withAgentSlot<T>(agentId: string, limit: number, work: () => Promise<T>): Promise<T> {
  const s = agentSlots.get(agentId) ?? { active: 0, waiting: [] };
  agentSlots.set(agentId, s);
  while (s.active >= limit) await new Promise<void>((resolve) => s.waiting.push(resolve));
  s.active += 1;
  try {
    return await work();
  } finally {
    s.active -= 1;
    s.waiting.shift()?.();
  }
}
export const agentSlotsInUse = () => Object.fromEntries([...agentSlots].map(([k, v]) => [k, { active: v.active, waiting: v.waiting.length }]));

class TimeoutError extends Error {}

function withTimeout<T>(promise: Promise<T>, ms: number, controller: AbortController): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new TimeoutError(`Timed out after ${Math.round(ms / 1000)} s`));
      }, ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Whether an approved approval node runs before this node (a consequential agent that requires approval needs one)
function approvedUpstream(graph: GraphDefinition, run: RunState, nodeId: string): boolean {
  const seen = new Set<string>();
  const stack = [nodeId];
  while (stack.length) {
    const at = stack.pop()!;
    for (const e of graph.edges) {
      if (e.target !== at || seen.has(e.source)) continue;
      seen.add(e.source);
      const source = graph.nodes.find((n) => n.id === e.source)!;
      if (source.kind === 'approval' && run.nodes[source.id].outcome === 'approved') return true;
      stack.push(e.source);
    }
  }
  return false;
}

const summarize = (inputs: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(inputs).map(([k, v]) => [
      k,
      v === undefined || v === null ? null : Array.isArray(v) ? `${v.length} items` : typeof v === 'object' ? `{${Object.keys(v).slice(0, 8).join(', ')}}` : String(v).slice(0, 120),
    ])
  );

// Runs one handler node with its agent's timeout and retries; never throws
async function runHandlerNode(exec: ExecutionRow, node: NodeDef, run: RunState, subject: NonNullable<Awaited<ReturnType<typeof getUserById>>>): Promise<HandlerResult & { attempts: number }> {
  const spec = handlerSpec(node.handler)!;
  const handler = handlerFor(node.handler);
  const agent = catalogAgent(spec.agentId);
  const config: AgentConfig | undefined = exec.agentConfigs[spec.agentId];
  if (!handler || !agent || !config) return { outcome: 'failure', error: `Handler ${node.handler} isn't available on this server`, attempts: 1 };
  if (!config.enabled) return { outcome: 'failure', error: `${agent.name} is disabled in the Agent Registry`, attempts: 1 };
  if (spec.consequential && config.requiresApproval && exec.mode === 'production' && !approvedUpstream(exec.graph, run, node.id)) {
    return { outcome: 'failure', error: `${agent.name} requires an approval before it acts, and none was given on this path`, attempts: 1 };
  }
  const inputs = resolveInputs(node, run.state);
  const timeoutMs = node.timeoutMs ?? config.timeoutMs;
  const maxRetries = node.maxRetries ?? config.maxRetries;
  let last: HandlerResult = { outcome: 'failure', error: 'Not run' };
  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    if (attempt > 1) {
      await appendEvent(exec.id, 'node.retrying', node.id, { attempt, error: last.error ?? null });
      await sleep(Math.min(8000, 1000 * 2 ** (attempt - 2)));
    }
    const controller = new AbortController();
    try {
      last = await withAgentSlot(spec.agentId, config.concurrency, () =>
        withTimeout(
          handler(inputs, {
            executionId: exec.id, nodeId: node.id, subject, mode: exec.mode, agent: config, signal: controller.signal,
            previousOutput: node.output ? run.state[node.output] : undefined,
          }),
          timeoutMs,
          controller
        )
      );
      if (last.outcome !== 'failure') return { ...last, inputSummary: last.inputSummary ?? summarize(inputs), attempts: attempt };
    } catch (error) {
      last = { outcome: 'failure', error: error instanceof Error ? error.message.slice(0, 500) : 'Failed', timedOut: error instanceof TimeoutError } as HandlerResult & { timedOut?: boolean };
    }
    if (spec.consequential) break;
  }
  return { ...last, inputSummary: last.inputSummary ?? summarize(inputs), attempts: maxRetries + 1 };
}

function finalResult(exec: ExecutionRow, run: RunState) {
  const outputs: Record<string, unknown> = {};
  for (const node of exec.graph.nodes) {
    if (node.kind !== 'output' || run.nodes[node.id].status !== 'completed') continue;
    const paths = Array.isArray(node.config?.paths) ? (node.config!.paths as string[]) : [];
    outputs[node.id] = Object.fromEntries(paths.map((p) => [p, getPath(run.state, p) ?? null]));
  }
  return { outputs, terminal: run.terminal ?? null, stopReason: run.stopReason ?? null, notice: run.notice ?? null };
}

// One step of an execution; queue.ts calls it with the task's lease held
export async function runExecutionStep(executionId: string): Promise<StepResult> {
  const exec = await readExecution(executionId);
  if (!exec || ['completed', 'failed', 'canceled'].includes(exec.status)) return { kind: 'done' };
  const graph = exec.graph;
  const run = exec.runState;

  if (exec.cancelRequested) {
    await query(`UPDATE racingcoach."AgentStudioApprovals" SET status = 'canceled' WHERE execution_id = $1 AND status = 'pending'`, [exec.id]);
    for (const st of Object.values(run.nodes)) if (['pending', 'running', 'waiting', 'retrying', 'awaitingApproval'].includes(st.status)) st.status = st.status === 'pending' ? 'skipped' : 'failed';
    await saveRun(exec.id, { status: 'canceled', runState: run, finished: true, error: 'Canceled by an Admin' });
    await appendEvent(exec.id, 'execution.canceled', null, {});
    return { kind: 'done' };
  }

  const subject = exec.subjectUserId ? await getUserById(exec.subjectUserId) : null;
  if (!subject) {
    await saveRun(exec.id, { status: 'failed', error: 'The driver’s account no longer exists', finished: true });
    return { kind: 'done' };
  }

  if (exec.status === 'queued') {
    await saveRun(exec.id, { status: 'running', started: true });
    await appendEvent(exec.id, 'execution.started', null, { priority: exec.priority, mode: exec.mode });
  } else if (exec.status === 'awaitingApproval') {
    await saveRun(exec.id, { status: 'running' });
  }
  for (const id of resumeRun(run)) await appendEvent(exec.id, 'node.resumed', id, {});

  // Decided approvals become the approval node's outcome
  const decided = await query<{ node_id: string; status: string; note: string }>(
    `SELECT DISTINCT ON (node_id) node_id, status, note FROM racingcoach."AgentStudioApprovals"
     WHERE execution_id = $1 AND status IN ('approved','rejected') ORDER BY node_id, decided_at DESC`,
    [exec.id]
  );
  for (const d of decided) {
    if (run.nodes[d.node_id]?.status !== 'awaitingApproval') continue;
    const taken = applyResult(graph, run, d.node_id, { outcome: d.status === 'approved' ? 'approved' : 'rejected' });
    await appendEvent(exec.id, 'node.completed', d.node_id, { outcome: d.status, edges: taken.map((e) => e.id), note: d.note });
  }

  // Waiting nodes whose time has come may run again
  const now = Date.now();
  for (const [id, until] of Object.entries(run.waits ?? {})) {
    if (until <= now && run.nodes[id]?.status === 'waiting') {
      run.nodes[id].status = 'pending';
      delete run.waits![id];
    }
  }

  let saving = Promise.resolve();
  const checkpoint = () => {
    saving = saving.then(() => saveRun(exec.id, { runState: run })).catch((e) => console.error('Agent Studio checkpoint failed:', e));
    return saving;
  };

  for (let batch = 0; batch < 500; batch++) {
    const budget = overBudget(graph.limits, run, Date.now());
    if (budget) {
      run.stopReason = budget;
      await appendEvent(exec.id, 'execution.budget', null, { reason: budget });
      break;
    }
    const cancel = await query<{ cancel_requested: boolean }>(`SELECT cancel_requested FROM racingcoach."AgentStudioExecutions" WHERE id = $1`, [exec.id]);
    if (cancel[0]?.cancel_requested) {
      await checkpoint();
      return runExecutionStep(exec.id);
    }
    const ready = readyNodes(graph, run);
    if (ready.length === 0) break;

    await Promise.all(
      ready.map(async (id) => {
        const node = graph.nodes.find((n) => n.id === id)!;
        markRunning(run, id);
        const iteration = run.nodes[id].runs;
        await appendEvent(exec.id, 'node.started', id, { kind: node.kind, iteration });
        const started = new Date();
        if (node.kind === 'approval') {
          run.nodes[id].status = 'awaitingApproval';
          await openApproval(exec.id, id, String(node.config?.prompt ?? `Approve ${node.label}?`));
          await appendEvent(exec.id, 'node.awaitingApproval', id, { prompt: node.config?.prompt ?? null });
          await checkpoint();
          return;
        }
        let result: HandlerResult & { attempts?: number };
        if (HANDLER_KINDS.includes(node.kind)) {
          result = await runHandlerNode(exec, node, run, subject);
          // Provider errors can quote a request: never store a key, token or address in the run or its events
          if (result.error) result.error = scrub(result.error);
        } else if (node.kind === 'condition') {
          result = { outcome: evaluateCondition(node, run.state) ? 'true' : 'false' };
        } else {
          result = { outcome: 'success' };
        }
        const finished = new Date();
        const spec = handlerSpec(node.handler);
        if (result.waitMs && result.outcome === 'success') {
          // Not finished outside: look again later without holding a worker
          run.nodes[id].status = 'waiting';
          run.waits = { ...(run.waits ?? {}), [id]: Date.now() + result.waitMs };
          if (node.output && result.output !== undefined) run.state[node.output] = result.output;
          await appendEvent(exec.id, 'node.waiting', id, { untilMs: result.waitMs, output: result.output ?? null });
          await checkpoint();
          return;
        }
        const m = result.metrics;
        run.usage.nodeRuns += 1;
        run.usage.costUsd += m?.costUsd ?? 0;
        run.usage.tokens += (m?.inputTokens ?? 0) + (m?.outputTokens ?? 0);
        const final = node.kind === 'evaluator' && result.outcome === 'fail' && (result.output as { unchanged?: boolean } | undefined)?.unchanged === true;
        const taken = applyResult(graph, run, id, { outcome: result.outcome, output: result.output, error: result.error, timedOut: (result as { timedOut?: boolean }).timedOut, final });
        if (spec) {
          await insertNodeRun({
            executionId: exec.id, nodeId: id, nodeKind: node.kind, handler: node.handler ?? null, agentId: spec.agentId,
            agentVersion: exec.agentVersions[spec.agentId] ?? 0, iteration, attempt: result.attempts ?? 1,
            status: result.outcome === 'failure' ? 'failed' : 'completed', outcome: result.outcome, model: m?.model ?? null, provider: m?.provider ?? null,
            target: m?.target ?? (spec.usesModel ? null : 'none'), inputSummary: result.inputSummary ?? null, output: result.output ?? null,
            validation: result.validation ?? null, error: result.error ?? null, inputTokens: m?.inputTokens ?? null, outputTokens: m?.outputTokens ?? null,
            costUsd: m?.costUsd ?? null, latencyMs: finished.getTime() - started.getTime(), startedAt: started, finishedAt: finished,
          }).catch((e) => console.error('Agent Studio node run record failed:', e));
        }
        await appendEvent(exec.id, result.outcome === 'failure' ? 'node.failed' : 'node.completed', id, {
          outcome: result.outcome,
          edges: taken.map((e) => e.id),
          error: result.error ?? null,
          ms: finished.getTime() - started.getTime(),
          model: m?.model ?? null,
          target: m?.target ?? null,
          costUsd: m?.costUsd ?? null,
          tokens: m ? m.inputTokens + m.outputTokens : null,
          loopedBack: taken.some((e) => e.on === 'fail'),
        });
        await checkpoint();
      })
    );
  }
  await saving;

  const outcome = runOutcome(graph, run);
  const waits = Object.entries(run.waits ?? {}).filter(([id]) => run.nodes[id]?.status === 'waiting');
  if (waits.length && !run.terminal && !run.stopReason) {
    await saveRun(exec.id, { status: 'running', runState: run });
    return { kind: 'wait', ms: Math.max(1000, Math.min(...waits.map(([, t]) => t)) - Date.now()) };
  }
  if (outcome === 'awaitingApproval') {
    await saveRun(exec.id, { status: 'awaitingApproval', runState: run });
    await appendEvent(exec.id, 'execution.awaitingApproval', null, {});
    return { kind: 'paused' };
  }
  const status = outcome === 'completed' ? 'completed' : 'failed';
  await saveRun(exec.id, {
    status,
    runState: run,
    result: finalResult(exec, run),
    error: status === 'failed' ? run.stopReason ?? run.notice ?? (run.terminal === 'failure' ? 'Reached a failure terminal' : 'Stopped before a terminal') : null,
    finished: true,
  });
  await appendEvent(exec.id, `execution.${status}`, null, { stopReason: run.stopReason ?? null, notice: run.notice ?? null, costUsd: run.usage.costUsd, tokens: run.usage.tokens, nodeRuns: run.usage.nodeRuns });
  return { kind: 'done' };
}
