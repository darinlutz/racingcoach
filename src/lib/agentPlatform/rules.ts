// Pure agent-platform rules (docs/agent-platform/ARCHITECTURE.md). No I/O. The worker and the website both import
// this file, so an agent can never raise its own limits: parseAgentConfig always clamps to PLATFORM_LIMITS.

export const AGENT_KINDS = [
  'resourceProbe',
  'circuitSupervisor',
  'trackResearch',
  'construction',
  'visualInspector',
  'geometryValidation',
  'performanceOptimization',
  'broadcastDirector',
  'driverDevelopment',
  'setupEngineer',
  'announcerEvaluation',
  'raceStrategy',
  'modelEvaluation',
] as const;
export type AgentKind = (typeof AGENT_KINDS)[number];
export const isAgentKind = (value: unknown): value is AgentKind =>
  typeof value === 'string' && (AGENT_KINDS as readonly string[]).includes(value);

export const JOB_STATUSES = [
  'queued',
  'claimed',
  'running',
  'paused',
  'awaiting_approval',
  'completed',
  'failed',
  'canceled',
  'rejected',
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];
export const isJobStatus = (value: unknown): value is JobStatus =>
  typeof value === 'string' && (JOB_STATUSES as readonly string[]).includes(value);

export const TERMINAL_STATUSES: readonly JobStatus[] = ['completed', 'failed', 'canceled', 'rejected'];
export const ACTIVE_STATUSES: readonly JobStatus[] = ['queued', 'claimed', 'running', 'paused', 'awaiting_approval'];
export const CLAIMABLE_STATUSES: readonly JobStatus[] = ['queued'];

export const WORKLOAD_PRIORITIES = [1, 2, 3, 4, 5, 6] as const;
export type WorkloadPriority = (typeof WORKLOAD_PRIORITIES)[number];

export const KIND_PRIORITY: Record<AgentKind, WorkloadPriority> = {
  resourceProbe: 3,
  circuitSupervisor: 5,
  trackResearch: 5,
  construction: 5,
  visualInspector: 5,
  geometryValidation: 5,
  performanceOptimization: 5,
  broadcastDirector: 5,
  driverDevelopment: 4,
  setupEngineer: 4,
  announcerEvaluation: 6,
  raceStrategy: 4,
  modelEvaluation: 6,
};

export const APPROVED_TOOLS = [
  'probe_environment',
  'blender_run',
  'vision_inspect',
  'geometry_validate',
  'record_findings',
] as const;
export type ApprovedTool = (typeof APPROVED_TOOLS)[number];
export const isApprovedTool = (value: unknown): value is ApprovedTool =>
  typeof value === 'string' && (APPROVED_TOOLS as readonly string[]).includes(value);

export const APPROVED_BLENDER_SCRIPTS = ['circuit.py', 'test_render.py', 'scene_ops.py'] as const;
export type ApprovedBlenderScript = (typeof APPROVED_BLENDER_SCRIPTS)[number];
export const isApprovedBlenderScript = (value: unknown): value is ApprovedBlenderScript =>
  typeof value === 'string' && (APPROVED_BLENDER_SCRIPTS as readonly string[]).includes(value);

export const DEFAULT_LANGUAGE_MODEL = 'qwen3-coder:30b';
export const DEFAULT_VISION_MODEL = 'qwen3-vl:8b-instruct-q8_0';

export const PLATFORM_LIMITS = {
  maxIterations: { min: 1, max: 20, fallback: 8 },
  maxRuntimeMs: { min: 30_000, max: 4 * 3_600_000, fallback: 30 * 60_000 },
  maxRetries: { min: 0, max: 5, fallback: 2 },
  maxModelCalls: { min: 1, max: 80, fallback: 24 },
  maxToolCalls: { min: 1, max: 80, fallback: 40 },
  maxOutputBytes: { min: 1024, max: 2_000_000, fallback: 200_000 },
  maxArtifactBytes: { min: 1024, max: 500_000_000, fallback: 80_000_000 },
  minImprovement: { min: 0, max: 1, fallback: 0.02 },
  maxConcurrentAgents: { min: 1, max: 4, fallback: 2 },
  leaseMs: { min: 30_000, max: 600_000, fallback: 120_000 },
  minDiskBytes: { min: 1_000_000_000, max: 200_000_000_000, fallback: 20_000_000_000 },
} as const;

export type AgentConfig = {
  name: string;
  description: string;
  enabled: boolean;
  objective: string;
  instructions: string;
  languageModel: string;
  visionModel: string;
  modelParameters: Record<string, unknown>;
  allowedTools: ApprovedTool[];
  allowedDataSources: string[];
  memoryPermissions: { readShared: boolean; writeShared: boolean; readUser: boolean; writeUser: boolean };
  maxIterations: number;
  maxRuntimeMs: number;
  maxRetries: number;
  maxModelCalls: number;
  maxToolCalls: number;
  maxOutputBytes: number;
  maxArtifactBytes: number;
  minImprovement: number;
  successCriteria: string;
  resourceLimits: { exclusiveBlender: boolean };
  priority: WorkloadPriority;
  schedule: string | null;
  cloudFallback: boolean;
  requireApproval: boolean;
  artifactRetentionDays: number;
};

export type PlatformSettings = {
  pauseBackground: boolean;
  emergencyStop: boolean;
  overnightProcessing: boolean;
  quietHours: { startMinute: number; endMinute: number; timeZone: string } | null;
  maxConcurrentAgents: number;
  minDiskBytes: number;
  defaultCloudFallback: boolean;
};

export const DEFAULT_PLATFORM_SETTINGS: PlatformSettings = {
  pauseBackground: false,
  emergencyStop: false,
  overnightProcessing: true,
  quietHours: { startMinute: 22 * 60, endMinute: 7 * 60, timeZone: 'America/New_York' },
  maxConcurrentAgents: PLATFORM_LIMITS.maxConcurrentAgents.fallback,
  minDiskBytes: PLATFORM_LIMITS.minDiskBytes.fallback,
  defaultCloudFallback: false,
};

const clamp = (value: unknown, limits: { min: number; max: number; fallback: number }) => {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? Math.min(limits.max, Math.max(limits.min, n)) : limits.fallback;
};

const asString = (value: unknown, fallback: string, max = 4000) =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : fallback;

const asBool = (value: unknown, fallback: boolean) => (typeof value === 'boolean' ? value : fallback);

export function defaultConfigFor(kind: AgentKind): AgentConfig {
  const priority = KIND_PRIORITY[kind];
  return {
    name: kind,
    description: '',
    enabled:
      kind === 'resourceProbe' ||
      kind === 'circuitSupervisor' ||
      kind === 'construction' ||
      kind === 'visualInspector' ||
      kind === 'geometryValidation' ||
      kind === 'trackResearch' ||
      kind === 'broadcastDirector' ||
      kind === 'announcerEvaluation',
    objective: '',
    instructions: '',
    languageModel: DEFAULT_LANGUAGE_MODEL,
    visionModel: DEFAULT_VISION_MODEL,
    modelParameters: {},
    allowedTools: toolsFor(kind),
    allowedDataSources:
      kind === 'driverDevelopment' ||
      kind === 'setupEngineer' ||
      kind === 'raceStrategy' ||
      kind === 'modelEvaluation' ||
      kind === 'performanceOptimization'
        ? ['synthetic-fixture']
        : ['track-data', 'virtual-circuit'],
    memoryPermissions: {
      readShared: kind !== 'driverDevelopment' && kind !== 'setupEngineer',
      writeShared: kind === 'circuitSupervisor',
      readUser: false,
      writeUser: false,
    },
    maxIterations:
      kind === 'resourceProbe' ||
      kind === 'broadcastDirector' ||
      kind === 'announcerEvaluation' ||
      kind === 'driverDevelopment' ||
      kind === 'setupEngineer' ||
      kind === 'raceStrategy' ||
      kind === 'modelEvaluation' ||
      kind === 'performanceOptimization'
        ? 2
        : PLATFORM_LIMITS.maxIterations.fallback,
    maxRuntimeMs:
      kind === 'resourceProbe' ||
      kind === 'broadcastDirector' ||
      kind === 'announcerEvaluation' ||
      kind === 'driverDevelopment' ||
      kind === 'setupEngineer' ||
      kind === 'raceStrategy' ||
      kind === 'modelEvaluation' ||
      kind === 'performanceOptimization'
        ? 120_000
        : PLATFORM_LIMITS.maxRuntimeMs.fallback,
    maxRetries: PLATFORM_LIMITS.maxRetries.fallback,
    maxModelCalls:
      kind === 'resourceProbe' ||
      kind === 'broadcastDirector' ||
      kind === 'announcerEvaluation' ||
      kind === 'driverDevelopment' ||
      kind === 'setupEngineer' ||
      kind === 'raceStrategy' ||
      kind === 'modelEvaluation' ||
      kind === 'performanceOptimization'
        ? 2
        : PLATFORM_LIMITS.maxModelCalls.fallback,
    maxToolCalls:
      kind === 'resourceProbe' ||
      kind === 'broadcastDirector' ||
      kind === 'announcerEvaluation' ||
      kind === 'driverDevelopment' ||
      kind === 'setupEngineer' ||
      kind === 'raceStrategy' ||
      kind === 'modelEvaluation' ||
      kind === 'performanceOptimization'
        ? 8
        : PLATFORM_LIMITS.maxToolCalls.fallback,
    maxOutputBytes: PLATFORM_LIMITS.maxOutputBytes.fallback,
    maxArtifactBytes: PLATFORM_LIMITS.maxArtifactBytes.fallback,
    minImprovement: PLATFORM_LIMITS.minImprovement.fallback,
    successCriteria:
      kind === 'resourceProbe'
        ? 'Environment probe recorded with measured values.'
        : kind === 'broadcastDirector'
          ? 'Director policy scored on held-out ticks; camera proposals are for Admin review only.'
          : kind === 'announcerEvaluation'
            ? 'Commentary scored against events; production instructions unchanged.'
            : kind === 'driverDevelopment'
              ? 'Synthetic driver hypotheses from measured relative losses; no user memory write and no simulator write.'
              : kind === 'setupEngineer'
                ? 'Evidence-backed setup proposals for Admin review; never applied to the garage or simulator.'
                : kind === 'raceStrategy'
                  ? 'Held-out fuel and pit numbers scored; missing values stay missing; live strategy unchanged.'
                  : kind === 'modelEvaluation'
                    ? 'Held-out candidate answers scored; the production model is not promoted or changed.'
                    : kind === 'performanceOptimization'
                      ? 'Measured FPS and triangle counts from held-out samples; missing values stay missing.'
                      : 'Best validated candidate retained; Admin review required.',
    resourceLimits: { exclusiveBlender: kind === 'construction' || kind === 'circuitSupervisor' || kind === 'resourceProbe' },
    priority,
    schedule: null,
    cloudFallback: false,
    requireApproval: kind !== 'resourceProbe',
    artifactRetentionDays: 30,
  };
}

export function toolsFor(kind: AgentKind): ApprovedTool[] {
  if (kind === 'resourceProbe') return ['probe_environment', 'record_findings'];
  if (kind === 'geometryValidation') return ['geometry_validate', 'record_findings'];
  if (kind === 'visualInspector') return ['vision_inspect', 'record_findings'];
  if (kind === 'construction') return ['blender_run', 'vision_inspect', 'record_findings'];
  if (kind === 'trackResearch') return ['vision_inspect', 'record_findings'];
  if (
    kind === 'broadcastDirector' ||
    kind === 'announcerEvaluation' ||
    kind === 'modelEvaluation' ||
    kind === 'driverDevelopment' ||
    kind === 'setupEngineer' ||
    kind === 'raceStrategy' ||
    kind === 'performanceOptimization'
  )
    return ['record_findings'];
  return ['probe_environment', 'blender_run', 'vision_inspect', 'geometry_validate', 'record_findings'];
}

export function parseAgentConfig(kind: AgentKind, raw: unknown): AgentConfig {
  const base = defaultConfigFor(kind);
  if (!raw || typeof raw !== 'object') return base;
  const value = raw as Record<string, unknown>;
  const tools = Array.isArray(value.allowedTools)
    ? value.allowedTools.filter(isApprovedTool).filter((tool) => base.allowedTools.includes(tool))
    : base.allowedTools;
  const priorityRaw = Number(value.priority);
  const priority = (WORKLOAD_PRIORITIES as readonly number[]).includes(priorityRaw)
    ? (priorityRaw as WorkloadPriority)
    : base.priority;
  return {
    ...base,
    name: asString(value.name, base.name, 80),
    description: asString(value.description, base.description, 500),
    enabled: asBool(value.enabled, base.enabled),
    objective: asString(value.objective, base.objective, 2000),
    instructions: asString(value.instructions, base.instructions, 8000),
    languageModel: asString(value.languageModel, base.languageModel, 80),
    visionModel: asString(value.visionModel, base.visionModel, 80),
    modelParameters: value.modelParameters && typeof value.modelParameters === 'object' && !Array.isArray(value.modelParameters)
      ? (value.modelParameters as Record<string, unknown>)
      : {},
    allowedTools: tools.length ? tools : base.allowedTools,
    allowedDataSources: Array.isArray(value.allowedDataSources)
      ? value.allowedDataSources.filter((s): s is string => typeof s === 'string').slice(0, 20)
      : base.allowedDataSources,
    memoryPermissions: {
      readShared: asBool((value.memoryPermissions as { readShared?: unknown } | undefined)?.readShared, base.memoryPermissions.readShared),
      writeShared: asBool((value.memoryPermissions as { writeShared?: unknown } | undefined)?.writeShared, base.memoryPermissions.writeShared),
      readUser: false,
      writeUser: false,
    },
    maxIterations: clamp(value.maxIterations, PLATFORM_LIMITS.maxIterations),
    maxRuntimeMs: clamp(value.maxRuntimeMs, PLATFORM_LIMITS.maxRuntimeMs),
    maxRetries: clamp(value.maxRetries, PLATFORM_LIMITS.maxRetries),
    maxModelCalls: clamp(value.maxModelCalls, PLATFORM_LIMITS.maxModelCalls),
    maxToolCalls: clamp(value.maxToolCalls, PLATFORM_LIMITS.maxToolCalls),
    maxOutputBytes: clamp(value.maxOutputBytes, PLATFORM_LIMITS.maxOutputBytes),
    maxArtifactBytes: clamp(value.maxArtifactBytes, PLATFORM_LIMITS.maxArtifactBytes),
    minImprovement: clamp(value.minImprovement, PLATFORM_LIMITS.minImprovement),
    successCriteria: asString(value.successCriteria, base.successCriteria, 2000),
    resourceLimits: { exclusiveBlender: asBool((value.resourceLimits as { exclusiveBlender?: unknown } | undefined)?.exclusiveBlender, base.resourceLimits.exclusiveBlender) },
    priority,
    schedule: typeof value.schedule === 'string' && value.schedule.trim() ? value.schedule.trim().slice(0, 80) : null,
    cloudFallback: asBool(value.cloudFallback, false),
    requireApproval: asBool(value.requireApproval, base.requireApproval),
    artifactRetentionDays: Math.round(clamp(value.artifactRetentionDays, { min: 1, max: 90, fallback: 30 })),
  };
}

export function parsePlatformSettings(raw: unknown): PlatformSettings {
  const base = DEFAULT_PLATFORM_SETTINGS;
  if (!raw || typeof raw !== 'object') return { ...base };
  const value = raw as Record<string, unknown>;
  const quiet = value.quietHours && typeof value.quietHours === 'object' ? (value.quietHours as Record<string, unknown>) : null;
  return {
    pauseBackground: asBool(value.pauseBackground, base.pauseBackground),
    emergencyStop: asBool(value.emergencyStop, base.emergencyStop),
    overnightProcessing: asBool(value.overnightProcessing, base.overnightProcessing),
    quietHours: quiet
      ? {
          startMinute: Math.round(clamp(quiet.startMinute, { min: 0, max: 24 * 60 - 1, fallback: 22 * 60 })),
          endMinute: Math.round(clamp(quiet.endMinute, { min: 0, max: 24 * 60 - 1, fallback: 7 * 60 })),
          timeZone: asString(quiet.timeZone, 'America/New_York', 64),
        }
      : value.quietHours === null
        ? null
        : base.quietHours,
    maxConcurrentAgents: Math.round(clamp(value.maxConcurrentAgents, PLATFORM_LIMITS.maxConcurrentAgents)),
    minDiskBytes: Math.round(clamp(value.minDiskBytes, PLATFORM_LIMITS.minDiskBytes)),
    defaultCloudFallback: false,
  };
}

export function jobMayTransition(from: JobStatus, to: JobStatus): boolean {
  if (from === to) return true;
  const allowed: Record<JobStatus, JobStatus[]> = {
    queued: ['claimed', 'paused', 'canceled'],
    claimed: ['running', 'queued', 'canceled', 'failed'],
    running: ['paused', 'awaiting_approval', 'completed', 'failed', 'canceled', 'claimed'],
    paused: ['queued', 'canceled'],
    awaiting_approval: ['completed', 'rejected', 'canceled'],
    completed: [],
    failed: ['queued'],
    canceled: ['queued'],
    rejected: ['queued'],
  };
  return allowed[from].includes(to);
}

export type ResourceSnapshot = {
  freeMemoryBytes: number | null;
  totalMemoryBytes: number | null;
  freeDiskBytes: number | null;
  ollamaBusy: boolean;
  blenderBusy: boolean;
  runningAgents: number;
};

// Whether the site's own production AI calls are running on the Mac right now: this web server's local requests in
// flight, or the gateway's fresh heartbeat reporting active requests. A model merely kept loaded by Ollama (its
// keep-alive, often a Circuit Factory step's own planner) is not busy: counting it held each loop step for minutes.
export function productionInferenceBusy(
  inFlight: number,
  heartbeat: { activeRequests: number } | null,
  receivedAt: number | null,
  now: number = Date.now(),
  staleMs = 30_000
): boolean {
  if (inFlight > 0) return true;
  if (!heartbeat || receivedAt == null || now - receivedAt > staleMs) return false;
  return heartbeat.activeRequests > 0;
}

export function shouldPauseBackground(
  settings: PlatformSettings,
  resources: ResourceSnapshot,
  priority: WorkloadPriority,
  now: Date = new Date()
): { pause: boolean; reason: string | null } {
  if (settings.emergencyStop) return { pause: true, reason: 'emergencyStop' };
  if (settings.pauseBackground && priority >= 5) return { pause: true, reason: 'pauseBackground' };
  if (resources.runningAgents >= settings.maxConcurrentAgents) return { pause: true, reason: 'maxConcurrentAgents' };
  if (resources.freeDiskBytes !== null && resources.freeDiskBytes < settings.minDiskBytes) return { pause: true, reason: 'disk' };
  if (resources.ollamaBusy && priority >= 5) return { pause: true, reason: 'ollamaBusy' };
  if (resources.blenderBusy && priority >= 5) return { pause: true, reason: 'blenderBusy' };
  if (inQuietHours(settings, now) && !settings.overnightProcessing && priority >= 5) return { pause: true, reason: 'quietHours' };
  return { pause: false, reason: null };
}

export function inQuietHours(settings: PlatformSettings, now: Date): boolean {
  const quiet = settings.quietHours;
  if (!quiet) return false;
  const minute = minutesInZone(now, quiet.timeZone);
  if (quiet.startMinute === quiet.endMinute) return false;
  if (quiet.startMinute < quiet.endMinute) return minute >= quiet.startMinute && minute < quiet.endMinute;
  return minute >= quiet.startMinute || minute < quiet.endMinute;
}

export function minutesInZone(now: Date, timeZone: string): number {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(now);
    const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
    const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
    return hour * 60 + minute;
  } catch {
    return now.getUTCHours() * 60 + now.getUTCMinutes();
  }
}

export function loopShouldStop(usage: {
  iterations: number;
  startedAt: number;
  now: number;
  modelCalls: number;
  toolCalls: number;
  outputBytes: number;
  artifactBytes: number;
  repeatedFailures: number;
  stalled: boolean;
  diminishingReturns: boolean;
  canceled: boolean;
  config: Pick<AgentConfig, 'maxIterations' | 'maxRuntimeMs' | 'maxModelCalls' | 'maxToolCalls' | 'maxOutputBytes' | 'maxArtifactBytes'>;
}): { stop: boolean; reason: string | null } {
  if (usage.canceled) return { stop: true, reason: 'canceled' };
  if (usage.iterations >= usage.config.maxIterations) return { stop: true, reason: 'maxIterations' };
  if (usage.now - usage.startedAt >= usage.config.maxRuntimeMs) return { stop: true, reason: 'maxRuntime' };
  if (usage.modelCalls >= usage.config.maxModelCalls) return { stop: true, reason: 'maxModelCalls' };
  if (usage.toolCalls >= usage.config.maxToolCalls) return { stop: true, reason: 'maxToolCalls' };
  if (usage.outputBytes >= usage.config.maxOutputBytes) return { stop: true, reason: 'maxOutput' };
  if (usage.artifactBytes >= usage.config.maxArtifactBytes) return { stop: true, reason: 'maxArtifacts' };
  if (usage.repeatedFailures >= 3) return { stop: true, reason: 'repeatedFailures' };
  if (usage.stalled) return { stop: true, reason: 'stalled' };
  if (usage.diminishingReturns) return { stop: true, reason: 'diminishingReturns' };
  return { stop: false, reason: null };
}

export function toolAllowed(config: AgentConfig, tool: string): boolean {
  return isApprovedTool(tool) && config.allowedTools.includes(tool);
}

export function duplicateKey(agentId: string, objective: string, circuit: string | null): string {
  return `${agentId}\n${objective.trim().toLowerCase()}\n${(circuit ?? '').trim().toLowerCase()}`;
}

export const WORKER_HEARTBEAT_STALE_MS = 30_000;
export const AGENT_ID_PATTERN = /^[a-z][a-z0-9-]{1,40}$/;
export const isAgentId = (value: unknown): value is string => typeof value === 'string' && AGENT_ID_PATTERN.test(value);

export const DEFAULT_AGENTS: { id: string; kind: AgentKind; name: string; description: string }[] = [
  { id: 'resource-probe', kind: 'resourceProbe', name: 'Resource Probe', description: 'Measures Blender, Ollama, Qwen3-VL, CPU, memory and disk on this Mac.' },
  { id: 'circuit-supervisor', kind: 'circuitSupervisor', name: 'Circuit Supervisor', description: 'Plans circuit improvement loops. Drafts only; Track Studio publishes.' },
  { id: 'track-research', kind: 'trackResearch', name: 'Track Research', description: 'Inspects approved satellite and reference images with Qwen3-VL.' },
  { id: 'construction', kind: 'construction', name: '3D Construction', description: 'Runs approved Blender scripts. Never executes model-generated Python.' },
  { id: 'visual-inspector', kind: 'visualInspector', name: 'Visual Quality Inspector', description: 'Compares renders and browser screenshots with Qwen3-VL.' },
  { id: 'geometry-validation', kind: 'geometryValidation', name: 'Geometry Validation', description: 'Deterministic checks of track alignment and meshes. AI cannot override failures.' },
  { id: 'performance-optimization', kind: 'performanceOptimization', name: 'Performance Optimization', description: 'Records measured FPS from held-out samples. Does not invent FPS.' },
  { id: 'broadcast-director', kind: 'broadcastDirector', name: 'Broadcast Director', description: 'Proposes camera configurations for Admin review.' },
  { id: 'driver-development', kind: 'driverDevelopment', name: 'Driver Development', description: 'Admin-pilot only on authorized owner accounts with Memory consent. Synthetic evidence; no cross-user memory.' },
  { id: 'setup-engineer', kind: 'setupEngineer', name: 'Setup Engineer', description: 'Evidence-backed setup hypotheses for authorized Admin accounts. Never writes the simulator.' },
  { id: 'announcer-evaluation', kind: 'announcerEvaluation', name: 'Announcer Evaluation', description: 'Scores commentary against events. Does not change production instructions.' },
  { id: 'race-strategy', kind: 'raceStrategy', name: 'Race Strategy', description: 'Held-out fuel and pit numbers. Does not fabricate race data or write live strategy.' },
  { id: 'model-evaluation', kind: 'modelEvaluation', name: 'AI Model Evaluation', description: 'Held-out candidate scores. Never auto-promotes a model or changes Production Routing.' },
];
