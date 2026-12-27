// Agent Studio's shared types (docs/agent-studio.md). No imports, so the pure modules, the client components and
// Node's tests use it directly.

// P0 critical live events ... P4 background research and asset production (lower runs first)
export const PRIORITIES = [0, 1, 2, 3, 4] as const;
export type Priority = (typeof PRIORITIES)[number];
export const PRIORITY_LABELS: Record<Priority, string> = {
  0: 'P0 Critical live',
  1: 'P1 Live interaction',
  2: 'P2 Active session',
  3: 'P3 Post-session',
  4: 'P4 Background',
};

// Latency-sensitive work never waits behind background work: each lane has its own slots (queueRules.ts)
export type Lane = 'live' | 'interactive' | 'background';
export const laneOf = (priority: Priority): Lane => (priority <= 1 ? 'live' : priority === 2 ? 'interactive' : 'background');

export const NODE_KINDS = [
  'trigger',
  'agent',
  'model',
  'tool',
  'calculation',
  'condition',
  'parallel',
  'merge',
  'evaluator',
  'loop',
  'approval',
  'output',
  'success',
  'failure',
] as const;
export type NodeKind = (typeof NODE_KINDS)[number];

// The kinds that run a registered handler (handlers.ts on the server, HANDLER_SPECS here)
export const HANDLER_KINDS: readonly NodeKind[] = ['agent', 'model', 'tool', 'calculation', 'evaluator'];

// What an edge follows from its source node: next/success after success, failure after a failure (and timeout when
// the failure was a timeout), true/false from a condition, pass/fail from an evaluator, approved/rejected from an
// approval, exhausted from a loop that reached its limit
export const EDGE_KINDS = ['next', 'failure', 'timeout', 'true', 'false', 'pass', 'fail', 'approved', 'rejected', 'exhausted'] as const;
export type EdgeKind = (typeof EDGE_KINDS)[number];

export type ConditionOp = 'exists' | 'truthy' | 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte';
export const CONDITION_OPS: readonly ConditionOp[] = ['exists', 'truthy', 'eq', 'neq', 'gt', 'gte', 'lt', 'lte'];

export type NodeDef = {
  id: string;
  kind: NodeKind;
  label: string;
  // The handler a handler kind runs (HANDLER_SPECS)
  handler?: string;
  // Handler parameter -> state path ("session.areas", "input.userId")
  inputs?: Record<string, string>;
  // The state key the node's output is written to (each key has one writer)
  output?: string;
  // condition: { path, op, value }; loop: { maxIterations }; evaluator: { maxIterations }; output: { paths: string[] };
  // approval: { prompt }
  config?: Record<string, unknown>;
  timeoutMs?: number;
  maxRetries?: number;
  position: { x: number; y: number };
};

export type EdgeDef = { id: string; source: string; target: string; on: EdgeKind };

export type GraphLimits = {
  maxCostUsd: number;
  maxTokens: number;
  maxNodeRuns: number;
  maxDurationMs: number;
};

export type GraphDefinition = {
  schemaVersion: 1;
  // The workflow's input keys and their types (state.input)
  input: Record<string, 'string' | 'number' | 'boolean' | 'string[]' | 'number[]'>;
  nodes: NodeDef[];
  edges: EdgeDef[];
  limits: GraphLimits;
  priority: Priority;
};

export const DEFAULT_LIMITS: GraphLimits = { maxCostUsd: 0.5, maxTokens: 200_000, maxNodeRuns: 60, maxDurationMs: 10 * 60_000 };
export const LIMIT_CEILINGS: GraphLimits = { maxCostUsd: 10, maxTokens: 2_000_000, maxNodeRuns: 500, maxDurationMs: 60 * 60_000 };

export type NodeStatus = 'pending' | 'waiting' | 'running' | 'completed' | 'failed' | 'skipped' | 'retrying' | 'awaitingApproval';
export const EXECUTION_STATUSES = ['queued', 'running', 'awaitingApproval', 'completed', 'failed', 'canceled'] as const;
export type ExecutionStatus = (typeof EXECUTION_STATUSES)[number];
export const FINAL_STATUSES: readonly ExecutionStatus[] = ['completed', 'failed', 'canceled'];

// What a handler (or the engine for a structural node) reports
export type Outcome = 'success' | 'failure' | 'true' | 'false' | 'pass' | 'fail' | 'approved' | 'rejected';

export type NodeRunState = {
  status: NodeStatus;
  // Attempts of the current iteration (retries)
  attempts: number;
  // Loop and evaluator nodes: how many times their loop edge was taken
  iterations: number;
  // Every time the node completed, across iterations
  runs: number;
  outcome?: Outcome;
  error?: string;
  timedOut?: boolean;
};

export type RunUsage = { costUsd: number; tokens: number; nodeRuns: number; startedAt: number };

export type RunState = {
  nodes: Record<string, NodeRunState>;
  // Edges already followed in this pass ('active') or ruled out ('dead')
  edges: Record<string, 'active' | 'dead'>;
  state: Record<string, unknown>;
  usage: RunUsage;
  terminal?: 'success' | 'failure';
  // Why the run stopped early: a budget, a loop limit
  stopReason?: string;
  // Why the run took its fallback path without stopping: a refinement loop that ended unvalidated
  notice?: string;
  // Nodes waiting on something outside (asset.await): when to look again (ms since the epoch)
  waits?: Record<string, number>;
  // What output nodes gathered, for the execution's result
  outputs?: Record<string, Record<string, unknown>>;
};

// Departments of the Agent Registry (catalog.ts)
export const DEPARTMENTS = ['liveRacing', 'driverDevelopment', 'vehicleEngineering', 'assetProduction', 'knowledge', 'systemOperations'] as const;
export type Department = (typeof DEPARTMENTS)[number];
export const DEPARTMENT_LABELS: Record<Department, string> = {
  liveRacing: 'Live Racing Operations',
  driverDevelopment: 'Driver Development',
  vehicleEngineering: 'Vehicle Engineering',
  assetProduction: '3D Asset Production',
  knowledge: 'Knowledge and Research',
  systemOperations: 'System Operations',
};
