import { handlerSpec } from './handlerSpecs.ts';
import {
  CONDITION_OPS,
  EDGE_KINDS,
  HANDLER_KINDS,
  LIMIT_CEILINGS,
  NODE_KINDS,
  PRIORITIES,
  type ConditionOp,
  type EdgeDef,
  type EdgeKind,
  type GraphDefinition,
  type GraphLimits,
  type NodeDef,
  type NodeKind,
  type Outcome,
  type RunState,
} from './types.ts';

// The graph engine's pure half (docs/agent-studio.md, Graph semantics): validation, and the deterministic scheduler
// the orchestrator (engine.ts) drives. No I/O, no clock of its own (times are passed in), so every rule is tested by
// scripts/agent-studio.test.mjs and the browser can validate a draft with exactly the server's rules.

export const MAX_NODES = 80;
export const MAX_EDGES = 200;
export const MAX_LOOP_ITERATIONS = 10;
export const DEFAULT_LOOP_ITERATIONS = 3;

// Which edges each kind of node may start
const EDGES_FROM: Record<NodeKind, readonly EdgeKind[]> = {
  trigger: ['next'],
  agent: ['next', 'failure', 'timeout'],
  model: ['next', 'failure', 'timeout'],
  tool: ['next', 'failure', 'timeout'],
  calculation: ['next', 'failure'],
  condition: ['true', 'false'],
  parallel: ['next'],
  merge: ['next'],
  evaluator: ['pass', 'fail', 'exhausted', 'failure', 'timeout'],
  loop: ['next', 'exhausted'],
  approval: ['approved', 'rejected'],
  output: ['next'],
  success: [],
  failure: [],
};

export type GraphIssue = { code: string; message: string; nodeId?: string; edgeId?: string };

const ID = /^[a-zA-Z][a-zA-Z0-9_-]{0,40}$/;
const PATH = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z0-9_]+)*$/;

export function getPath(root: Record<string, unknown>, path: string): unknown {
  let value: unknown = root;
  for (const part of path.split('.')) {
    if (value === null || typeof value !== 'object') return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}

function successors(graph: GraphDefinition): Map<string, string[]> {
  const map = new Map<string, string[]>(graph.nodes.map((n) => [n.id, []]));
  for (const e of graph.edges) map.get(e.source)?.push(e.target);
  return map;
}

function reachableFrom(start: string, next: Map<string, string[]>, skip?: (from: string, to: string) => boolean): Set<string> {
  const seen = new Set<string>([start]);
  const stack = [start];
  while (stack.length) {
    const id = stack.pop()!;
    for (const to of next.get(id) ?? []) {
      if (skip?.(id, to) || seen.has(to)) continue;
      seen.add(to);
      stack.push(to);
    }
  }
  return seen;
}

// Edges that close a loop: an evaluator's fail edge, or an edge into a loop node, whose target can reach its source.
// The scheduler treats them apart (they never block a node or make it skip); any other cycle is refused by
// validateGraph, so with these left out the graph has none.
export function backEdges(graph: GraphDefinition): Set<string> {
  const next = successors(graph);
  const kind = new Map(graph.nodes.map((n) => [n.id, n.kind]));
  const result = new Set<string>();
  for (const e of graph.edges) {
    const closer = (kind.get(e.source) === 'evaluator' && e.on === 'fail') || kind.get(e.target) === 'loop';
    if (closer && (e.source === e.target || reachableFrom(e.target, next).has(e.source))) result.add(e.id);
  }
  return result;
}

const loopLimit = (node: NodeDef) => {
  const raw = Number(node.config?.maxIterations ?? DEFAULT_LOOP_ITERATIONS);
  return Number.isInteger(raw) ? raw : DEFAULT_LOOP_ITERATIONS;
};

// Every problem with a draft; an empty list means it may be tested and published
export function validateGraph(graph: GraphDefinition): GraphIssue[] {
  const issues: GraphIssue[] = [];
  const add = (code: string, message: string, at: { nodeId?: string; edgeId?: string } = {}) => issues.push({ code, message, ...at });
  if (!graph || graph.schemaVersion !== 1 || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    return [{ code: 'shape', message: 'Not a graph definition (schemaVersion 1 with nodes and edges)' }];
  }
  if (graph.nodes.length > MAX_NODES) add('size', `At most ${MAX_NODES} nodes`);
  if (graph.edges.length > MAX_EDGES) add('size', `At most ${MAX_EDGES} edges`);
  if (!PRIORITIES.includes(graph.priority)) add('priority', 'Priority must be P0 to P4');
  for (const key of Object.keys(LIMIT_CEILINGS) as (keyof GraphLimits)[]) {
    const v = graph.limits?.[key];
    if (typeof v !== 'number' || !(v > 0) || v > LIMIT_CEILINGS[key]) add('limits', `${key} must be above 0 and at most ${LIMIT_CEILINGS[key]}`);
  }
  for (const key of Object.keys(graph.input ?? {})) if (!PATH.test(key) || key.includes('.')) add('input', `Input key "${key}" isn't a plain name`);

  const byId = new Map<string, NodeDef>();
  for (const node of graph.nodes) {
    if (!ID.test(String(node.id))) add('nodeId', `Node id "${node.id}" isn't valid`, { nodeId: node.id });
    if (byId.has(node.id)) add('duplicateNode', `Two nodes are called ${node.id}`, { nodeId: node.id });
    byId.set(node.id, node);
    if (!NODE_KINDS.includes(node.kind)) add('nodeKind', `Unknown node kind ${node.kind}`, { nodeId: node.id });
  }
  const triggers = graph.nodes.filter((n) => n.kind === 'trigger');
  if (triggers.length !== 1) add('trigger', 'A graph has exactly one trigger');
  if (!graph.nodes.some((n) => n.kind === 'success')) add('terminal', 'A graph needs a success terminal');

  const edgeIds = new Set<string>();
  for (const e of graph.edges) {
    if (edgeIds.has(e.id)) add('duplicateEdge', `Two edges are called ${e.id}`, { edgeId: e.id });
    edgeIds.add(e.id);
    const source = byId.get(e.source);
    const target = byId.get(e.target);
    if (!source || !target) {
      add('danglingEdge', `Edge ${e.id} joins a node that doesn't exist`, { edgeId: e.id });
      continue;
    }
    if (!EDGE_KINDS.includes(e.on) || !EDGES_FROM[source.kind]?.includes(e.on)) {
      add('edgeKind', `A ${source.kind} node can't start a "${e.on}" edge`, { edgeId: e.id, nodeId: source.id });
    }
    if (target.kind === 'trigger') add('edgeIntoTrigger', 'Nothing may lead back into the trigger', { edgeId: e.id });
  }
  const dupOutcome = new Map<string, number>();
  for (const e of graph.edges) {
    if (e.on === 'next' || e.on === 'failure' || e.on === 'timeout') continue;
    const key = `${e.source}:${e.on}`;
    dupOutcome.set(key, (dupOutcome.get(key) ?? 0) + 1);
  }
  for (const [key, count] of dupOutcome) if (count > 1) add('edgeKind', `Only one "${key.split(':')[1]}" edge may leave ${key.split(':')[0]}`, { nodeId: key.split(':')[0] });
  if (issues.some((i) => i.code === 'danglingEdge' || i.code === 'duplicateNode')) return issues;

  // Every node reachable from the trigger, and every node but a terminal leading somewhere
  const next = successors(graph);
  if (triggers.length === 1) {
    const reachable = reachableFrom(triggers[0].id, next);
    for (const node of graph.nodes) if (!reachable.has(node.id)) add('unreachable', `${node.label || node.id} can't be reached from the trigger`, { nodeId: node.id });
  }
  for (const node of graph.nodes) {
    if (node.kind === 'success' || node.kind === 'failure') continue;
    if (!graph.edges.some((e) => e.source === node.id)) add('deadEnd', `${node.label || node.id} leads nowhere`, { nodeId: node.id });
  }
  for (const node of graph.nodes) {
    const outs = graph.edges.filter((e) => e.source === node.id);
    if (node.kind === 'condition' && !(outs.some((e) => e.on === 'true') && outs.some((e) => e.on === 'false'))) {
      add('branches', 'A condition needs a true and a false edge', { nodeId: node.id });
    }
    if (node.kind === 'evaluator' && !outs.some((e) => e.on === 'pass')) add('branches', 'An evaluator needs a pass edge', { nodeId: node.id });
    if (node.kind === 'approval' && !(outs.some((e) => e.on === 'approved') && outs.some((e) => e.on === 'rejected'))) {
      add('branches', 'An approval needs approved and rejected edges', { nodeId: node.id });
    }
    if (node.kind === 'loop' && !outs.some((e) => e.on === 'exhausted')) add('branches', 'A loop needs an exhausted edge', { nodeId: node.id });
  }

  // Loops: only an evaluator's fail edge or an edge into a loop node may close one, within a limit
  const back = backEdges(graph);
  for (const e of graph.edges) {
    if (!back.has(e.id)) continue;
    const source = byId.get(e.source)!;
    const target = byId.get(e.target)!;
    const closer = source.kind === 'evaluator' ? source : target;
    const limit = loopLimit(closer);
    if (limit < 1 || limit > MAX_LOOP_ITERATIONS) add('loopLimit', `Loop limit must be 1 to ${MAX_LOOP_ITERATIONS}`, { nodeId: closer.id });
  }
  // Without the edges that close loops, what's left must have no cycle at all
  const forward = new Map<string, string[]>(graph.nodes.map((n) => [n.id, []]));
  for (const e of graph.edges) if (!back.has(e.id)) forward.get(e.source)!.push(e.target);
  const state = new Map<string, 1 | 2>();
  const visit = (id: string): boolean => {
    if (state.get(id) === 1) return true;
    if (state.get(id) === 2) return false;
    state.set(id, 1);
    for (const to of forward.get(id)!) if (visit(to)) return true;
    state.set(id, 2);
    return false;
  };
  if (graph.nodes.some((n) => visit(n.id))) add('cycle', 'The graph has a cycle that no evaluator fail edge or loop node bounds');

  // Handlers, their inputs and outputs: each state key has one writer, and an input is the workflow's or a key
  // written by a node that runs before it
  const writers = new Map<string, string>();
  for (const node of graph.nodes) {
    if (!node.output) continue;
    if (!PATH.test(node.output) || node.output.includes('.') || node.output === 'input') {
      add('output', `Output key "${node.output}" isn't a plain name other than input`, { nodeId: node.id });
    } else if (writers.has(node.output)) {
      add('stateOwner', `"${node.output}" is written by both ${writers.get(node.output)} and ${node.id}`, { nodeId: node.id });
    } else writers.set(node.output, node.id);
  }
  const ancestors = (id: string) => {
    const result = new Set<string>();
    const stack = [id];
    while (stack.length) {
      const at = stack.pop()!;
      for (const e of graph.edges) if (e.target === at && !result.has(e.source)) { result.add(e.source); stack.push(e.source); }
    }
    return result;
  };
  for (const node of graph.nodes) {
    if (HANDLER_KINDS.includes(node.kind)) {
      const spec = handlerSpec(node.handler);
      if (!spec) {
        add('handler', `${node.label || node.id} has no handler`, { nodeId: node.id });
        continue;
      }
      if (!spec.kinds.includes(node.kind)) add('handler', `${spec.label} can't run as a ${node.kind} node`, { nodeId: node.id });
      const up = ancestors(node.id);
      for (const param of spec.inputs) {
        const path = node.inputs?.[param.name];
        if (!path) {
          if (param.required) add('inputMissing', `${node.label || node.id} needs its "${param.name}" input mapped`, { nodeId: node.id });
          continue;
        }
        if (!PATH.test(path)) {
          add('inputPath', `"${path}" isn't a state path`, { nodeId: node.id });
          continue;
        }
        const root = path.split('.')[0];
        if (root === 'input') {
          const key = path.split('.')[1];
          if (!key || !(key in (graph.input ?? {}))) add('inputPath', `The workflow has no input "${key ?? ''}"`, { nodeId: node.id });
        } else if (!writers.has(root)) {
          add('inputPath', `Nothing writes "${root}"`, { nodeId: node.id });
        } else if (param.required && !up.has(writers.get(root)!) && writers.get(root) !== node.id) {
          add('schema', `"${root}" is written by ${writers.get(root)}, which doesn't run before ${node.id}`, { nodeId: node.id });
        }
      }
      for (const key of Object.keys(node.inputs ?? {})) if (!spec.inputs.some((p) => p.name === key)) add('inputUnknown', `${spec.label} takes no "${key}" input`, { nodeId: node.id });
    }
    if (node.kind === 'condition') {
      const op = node.config?.op as ConditionOp;
      if (!CONDITION_OPS.includes(op)) add('condition', 'Pick a comparison', { nodeId: node.id });
      if (typeof node.config?.path !== 'string' || !PATH.test(node.config.path)) add('condition', 'A condition needs a state path', { nodeId: node.id });
    }
    if (node.timeoutMs !== undefined && !(node.timeoutMs >= 1000 && node.timeoutMs <= 15 * 60_000)) add('timeout', 'Timeout must be 1 s to 15 min', { nodeId: node.id });
    if (node.maxRetries !== undefined && !(Number.isInteger(node.maxRetries) && node.maxRetries >= 0 && node.maxRetries <= 5)) add('retries', 'Retries must be 0 to 5', { nodeId: node.id });
  }
  return issues;
}

// Publishing also refuses nodes whose handler isn't implemented on the server yet
export function publishIssues(graph: GraphDefinition): GraphIssue[] {
  const issues = validateGraph(graph);
  for (const node of graph.nodes ?? []) {
    const spec = handlerSpec(node.handler);
    if (spec && !spec.bound) issues.push({ code: 'unbound', message: `${spec.label} isn't implemented on the server yet`, nodeId: node.id });
  }
  return issues;
}

// ---- The scheduler ----

export function initRun(graph: GraphDefinition, input: Record<string, unknown>, now: number): RunState {
  const run: RunState = {
    nodes: Object.fromEntries(graph.nodes.map((n) => [n.id, { status: 'pending', attempts: 0, iterations: 0, runs: 0 }])),
    edges: {},
    state: { input },
    usage: { costUsd: 0, tokens: 0, nodeRuns: 0, startedAt: now },
  };
  return run;
}

export function evaluateCondition(node: NodeDef, state: Record<string, unknown>): boolean {
  const value = getPath(state, String(node.config?.path ?? ''));
  const target = node.config?.value;
  switch (node.config?.op as ConditionOp) {
    case 'exists': return value !== undefined && value !== null;
    case 'truthy': return Array.isArray(value) ? value.length > 0 : Boolean(value);
    case 'eq': return value === target || (typeof value === 'number' && Number(target) === value);
    case 'neq': return !(value === target || (typeof value === 'number' && Number(target) === value));
    case 'gt': return Number(value) > Number(target);
    case 'gte': return Number(value) >= Number(target);
    case 'lt': return Number(value) < Number(target);
    case 'lte': return Number(value) <= Number(target);
    default: return false;
  }
}

export function resolveInputs(node: NodeDef, state: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(node.inputs ?? {}).map(([name, path]) => [name, getPath(state, path)]));
}

// The nodes that may start now. Nothing new starts once a terminal was reached or the run stopped
export function readyNodes(graph: GraphDefinition, run: RunState): string[] {
  if (run.terminal || run.stopReason) return [];
  const back = backEdges(graph);
  const ready: string[] = [];
  for (const node of graph.nodes) {
    const st = run.nodes[node.id];
    if (st.status !== 'pending') continue;
    if (node.kind === 'trigger') {
      if (st.runs === 0) ready.push(node.id);
      continue;
    }
    const incoming = graph.edges.filter((e) => e.target === node.id);
    const forward = incoming.filter((e) => !back.has(e.id));
    const active = incoming.some((e) => run.edges[e.id] === 'active');
    if (node.kind === 'merge') {
      if (forward.every((e) => run.edges[e.id] !== undefined) && active) ready.push(node.id);
    } else if (active) ready.push(node.id);
  }
  return ready;
}

// Marks nodes whose every forward way in is ruled out as skipped, and their edges dead, until nothing changes
function propagateSkips(graph: GraphDefinition, run: RunState, back: Set<string>) {
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of graph.nodes) {
      const st = run.nodes[node.id];
      if (st.status !== 'pending' || node.kind === 'trigger') continue;
      const incoming = graph.edges.filter((e) => e.target === node.id);
      const forward = incoming.filter((e) => !back.has(e.id));
      if (incoming.some((e) => run.edges[e.id] === 'active')) continue;
      if (forward.length > 0 && forward.every((e) => run.edges[e.id] === 'dead')) {
        st.status = 'skipped';
        for (const e of graph.edges) if (e.source === node.id) run.edges[e.id] = 'dead';
        changed = true;
      }
    }
  }
}

// The nodes a loop runs again: reachable from the loop's start that can reach the node closing it
function loopBody(graph: GraphDefinition, from: string, to: string): Set<string> {
  const next = successors(graph);
  const prev = new Map<string, string[]>(graph.nodes.map((n) => [n.id, []]));
  for (const e of graph.edges) prev.get(e.target)!.push(e.source);
  const down = reachableFrom(from, next);
  const up = reachableFrom(to, prev);
  return new Set([...down].filter((id) => up.has(id)));
}

// final: an evaluator's fail that shouldn't loop again (the rewrite didn't change), so it ends like its limit
export type NodeResult = { outcome: Outcome; output?: unknown; error?: string; timedOut?: boolean; final?: boolean };

// The engine started a node
export function markRunning(run: RunState, nodeId: string): void {
  const st = run.nodes[nodeId];
  st.status = 'running';
  st.attempts += 1;
}

// A node finished (success, a branch, or a failure after its retries): records the output, follows its edges,
// closes loops within their limits and ends the run at a terminal. Returns the edges it took.
export function applyResult(graph: GraphDefinition, run: RunState, nodeId: string, result: NodeResult): EdgeDef[] {
  const node = graph.nodes.find((n) => n.id === nodeId)!;
  const st = run.nodes[nodeId];
  const back = backEdges(graph);
  st.outcome = result.outcome;
  st.error = result.error;
  st.timedOut = result.timedOut;
  st.runs += 1;
  st.attempts = 0;
  const failed = result.outcome === 'failure';
  st.status = failed ? 'failed' : 'completed';
  if (!failed && node.output && result.output !== undefined) run.state[node.output] = result.output;
  if (node.kind === 'success') run.terminal = run.terminal ?? 'success';
  if (node.kind === 'failure') run.terminal = run.terminal ?? 'failure';

  const outs = graph.edges.filter((e) => e.source === nodeId);
  let wanted: EdgeKind[];
  if (failed) wanted = result.timedOut && outs.some((e) => e.on === 'timeout') ? ['timeout'] : ['failure'];
  else if (result.outcome === 'success') wanted = node.kind === 'loop' ? [] : ['next'];
  else wanted = [result.outcome as EdgeKind];

  // A loop node: each arrival is an iteration; past its limit it takes exhausted
  if (node.kind === 'loop') {
    st.iterations += 1;
    wanted = st.iterations > loopLimit(node) ? ['exhausted'] : ['next'];
  }
  // An evaluator's fail edge back upstream is a refinement pass, while the limit allows
  if (node.kind === 'evaluator' && result.outcome === 'fail') {
    const failEdge = outs.find((e) => e.on === 'fail');
    if (failEdge && back.has(failEdge.id) && (st.runs >= loopLimit(node) || result.final)) {
      wanted = outs.some((e) => e.on === 'exhausted') ? ['exhausted'] : outs.some((e) => e.on === 'failure') ? ['failure'] : [];
      const why = result.final
        ? `${node.label || node.id} stopped: the rewrite didn't change, so the answer is not validated`
        : `${node.label || node.id} reached its limit of ${loopLimit(node)} passes without passing: the answer is not validated`;
      // With a fallback edge the run goes on down it and says why; with none it stops here
      if (wanted.length) run.notice = why;
      else run.stopReason = why;
    }
  }

  const taken = outs.filter((e) => wanted.includes(e.on));
  if (failed && taken.length === 0) {
    run.stopReason = run.stopReason ?? `${node.label || node.id} failed: ${result.error ?? 'no reason given'}`;
    run.terminal = run.terminal ?? 'failure';
  }
  for (const e of outs) run.edges[e.id] = taken.includes(e) ? 'active' : 'dead';
  for (const e of taken) {
    if (!back.has(e.id)) continue;
    // Closing a loop: the body runs again (its nodes pending, its edges undecided), keeping counters
    const body = loopBody(graph, e.target, e.source);
    for (const id of body) run.nodes[id].status = 'pending';
    for (const edge of graph.edges) if (body.has(edge.source) && edge.id !== e.id) delete run.edges[edge.id];
    run.edges[e.id] = 'active';
    if (node.kind === 'evaluator') st.iterations += 1;
  }
  propagateSkips(graph, run, back);
  return taken;
}

// Whether the run is over and how
export function runOutcome(graph: GraphDefinition, run: RunState): 'running' | 'completed' | 'failed' | 'awaitingApproval' {
  const statuses = Object.values(run.nodes).map((n) => n.status);
  const busy = statuses.some((s) => s === 'running' || s === 'retrying' || s === 'waiting');
  if (busy) return 'running';
  if (run.terminal === 'failure' || run.stopReason) return 'failed';
  if (run.terminal === 'success') return 'completed';
  if (statuses.includes('awaitingApproval')) return 'awaitingApproval';
  if (readyNodes(graph, run).length > 0) return 'running';
  return 'failed';
}

export function overBudget(limits: GraphLimits, run: RunState, now: number): string | null {
  if (run.usage.costUsd > limits.maxCostUsd) return `Cost budget of $${limits.maxCostUsd} reached`;
  if (run.usage.tokens > limits.maxTokens) return `Token budget of ${limits.maxTokens} reached`;
  if (run.usage.nodeRuns > limits.maxNodeRuns) return `Node run budget of ${limits.maxNodeRuns} reached`;
  if (now - run.usage.startedAt > limits.maxDurationMs) return `Time budget of ${Math.round(limits.maxDurationMs / 1000)} s reached`;
  return null;
}

// Nodes left running by a server that stopped: they start again (handlers' effects are idempotent, effects.ts)
export function resumeRun(run: RunState): string[] {
  const resumed: string[] = [];
  for (const [id, st] of Object.entries(run.nodes)) {
    if (st.status === 'running' || st.status === 'retrying') {
      st.status = 'pending';
      resumed.push(id);
    }
  }
  return resumed;
}

// A failed node an Admin retries: pending again, its failure edges undone, the run going on
export function retryNode(graph: GraphDefinition, run: RunState, nodeId: string): boolean {
  const st = run.nodes[nodeId];
  if (!st || st.status !== 'failed') return false;
  st.status = 'pending';
  st.attempts = 0;
  st.error = undefined;
  for (const e of graph.edges) if (e.source === nodeId) delete run.edges[e.id];
  // Undo the skips that followed from it
  for (const node of graph.nodes) if (run.nodes[node.id].status === 'skipped') run.nodes[node.id].status = 'pending';
  for (const e of graph.edges) if (run.nodes[e.source].status === 'pending' && e.source !== nodeId) delete run.edges[e.id];
  run.terminal = undefined;
  run.stopReason = undefined;
  run.notice = undefined;
  propagateSkips(graph, run, backEdges(graph));
  return true;
}
