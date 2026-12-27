import type { CatalogAgent } from './catalog.ts';
import { PRIORITIES, type Priority } from './types.ts';

// An agent's editable configuration (Agent Registry), versioned in "AgentStudioAgentVersions": each save is a new
// version, and an execution keeps the versions it started with. Everything here is bounded; what an agent may touch
// (tools, permissions) isn't here at all: it's fixed in code (catalog.ts, handlerSpecs.ts), so neither an Admin nor
// an agent can widen it. No imports but types.

export type ExecutionPreference = 'auto' | 'cloud';

export type AgentConfig = {
  enabled: boolean;
  // A cloud model from AI_MODELS to use instead of AI Model Control's choice for the feature; null keeps that choice
  // (and Local AI Server Mode's routing for the feature)
  primaryModel: string | null;
  // Tried in order when the primary model fails before answering
  fallbackModels: string[];
  // auto: AI Model Control and Local AI routing; cloud: always the cloud model, never local
  executionPreference: ExecutionPreference;
  // null: the feature's own (reasoning and Claude models take none)
  temperature: number | null;
  priority: Priority;
  timeoutMs: number;
  maxRetries: number;
  maxIterations: number;
  maxCostUsd: number;
  // Runs of this agent at once, across executions, on one server
  concurrency: number;
  // Added to the agent's prompt in orchestrated runs only (fenced, never above its built-in rules)
  instructions: string;
  // A consequential node of this agent needs an approval node before it in the graph
  requiresApproval: boolean;
  notes: string;
};

export const CONFIG_BOUNDS = {
  timeoutMs: [1_000, 15 * 60_000],
  maxRetries: [0, 5],
  maxIterations: [1, 10],
  maxCostUsd: [0, 10],
  concurrency: [1, 16],
  temperature: [0, 1.5],
  instructions: 4000,
  notes: 2000,
  fallbackModels: 3,
} as const;

export function defaultAgentConfig(agent: CatalogAgent): AgentConfig {
  return {
    enabled: true,
    primaryModel: null,
    fallbackModels: [],
    executionPreference: 'auto',
    temperature: null,
    priority: agent.defaultPriority,
    timeoutMs: agent.kind === 'llm' ? 90_000 : 60_000,
    maxRetries: agent.kind === 'deterministic' ? 0 : 1,
    maxIterations: 3,
    maxCostUsd: agent.kind === 'llm' ? 0.25 : 0,
    concurrency: agent.kind === 'external' ? 1 : 4,
    instructions: '',
    requiresApproval: agent.kind === 'external',
    notes: '',
  };
}

const clamp = (value: unknown, [lo, hi]: readonly [number, number], fallback: number) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
};
const int = (value: unknown, bounds: readonly [number, number], fallback: number) => Math.round(clamp(value, bounds, fallback));

// Whatever an Admin sent, as a valid config: unknown keys dropped, numbers clamped, models only from `models`
export function parseAgentConfig(raw: unknown, agent: CatalogAgent, models: readonly string[]): AgentConfig {
  const base = defaultAgentConfig(agent);
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const model = (v: unknown) => (typeof v === 'string' && models.includes(v) ? v : null);
  const llm = agent.kind === 'llm';
  return {
    enabled: typeof r.enabled === 'boolean' ? r.enabled : base.enabled,
    primaryModel: llm ? model(r.primaryModel) : null,
    fallbackModels: llm && Array.isArray(r.fallbackModels)
      ? [...new Set(r.fallbackModels.map(model).filter((m): m is string => !!m))].slice(0, CONFIG_BOUNDS.fallbackModels)
      : [],
    executionPreference: r.executionPreference === 'cloud' ? 'cloud' : 'auto',
    temperature: llm && r.temperature !== null && r.temperature !== undefined && r.temperature !== '' ? clamp(r.temperature, CONFIG_BOUNDS.temperature, 0.4) : null,
    priority: PRIORITIES.includes(Number(r.priority) as Priority) ? (Number(r.priority) as Priority) : base.priority,
    timeoutMs: int(r.timeoutMs, CONFIG_BOUNDS.timeoutMs, base.timeoutMs),
    maxRetries: int(r.maxRetries, CONFIG_BOUNDS.maxRetries, base.maxRetries),
    maxIterations: int(r.maxIterations, CONFIG_BOUNDS.maxIterations, base.maxIterations),
    maxCostUsd: clamp(r.maxCostUsd, CONFIG_BOUNDS.maxCostUsd, base.maxCostUsd),
    concurrency: int(r.concurrency, CONFIG_BOUNDS.concurrency, base.concurrency),
    instructions: typeof r.instructions === 'string' ? r.instructions.slice(0, CONFIG_BOUNDS.instructions) : '',
    requiresApproval: typeof r.requiresApproval === 'boolean' ? r.requiresApproval : base.requiresApproval,
    notes: typeof r.notes === 'string' ? r.notes.slice(0, CONFIG_BOUNDS.notes) : '',
  };
}
