import { landscapeGoal, parsePitReading, parseLandscapePlan, fallbackPlan } from './landscapePlan';
import { landscapeDraft } from './landscapeDraft';
import { curbApproval, curbGoal, curbProposal } from './curbDetect';
import { dirtApproval, dirtGoal, dirtProposal } from './dirtDetect';
import { CURB_VISION_MODEL } from '../virtualCircuit/curbColors';
import { appendVersion } from '../virtualCircuit/studioStore';
import { randomUUID } from 'node:crypto';
import { query, transaction } from '@/lib/db';
import { getUserById, ensureUserSchema } from '@/lib/users';
import { isAdmin } from '@/lib/roles';
import { customerOptedIn } from '@/lib/memory/consent';
import { isPilotKind, pilotGate, sanitizeCoachPayload } from './pilot';
import { sanitizeStrategyPayload } from './strategyEval';
import { sanitizeModelPayload } from './modelEval';
import { sanitizePerformancePayload } from './performanceEval';
import { platformReport } from './report';
import {
  isScheduleAgentId,
  parseCron,
  scheduleDue,
  scheduleObjective,
  type ScheduleAgentId,
} from './schedules';
import { MEMORY_SERVICE_NAMESPACE, memoryMayWriteUser, parseMemoryProposal, sharedNoteFromFindings, type MemoryProposal } from './memoryNotes';
import { AGENT_PLATFORM_SCHEMA } from './schema';
import {
  ACTIVE_STATUSES,
  DEFAULT_AGENTS,
  DEFAULT_PLATFORM_SETTINGS,
  PLATFORM_LIMITS,
  TERMINAL_STATUSES,
  WORKER_HEARTBEAT_STALE_MS,
  defaultConfigFor,
  duplicateKey,
  jobMayTransition,
  parseAgentConfig,
  parsePlatformSettings,
  type AgentConfig,
  type AgentKind,
  type JobStatus,
  type PlatformSettings,
  type WorkloadPriority,
} from './rules';
import type { CircuitGlbCandidate } from './environment';

const SETTINGS_KEY = 'agent_platform';
const globalForSchema = globalThis as unknown as {
  agentPlatformSchema?: Promise<void>;
  agentPlatformSchemaStatements?: number;
};

export function ensureAgentPlatformSchema(): Promise<void> {
  if (globalForSchema.agentPlatformSchemaStatements !== AGENT_PLATFORM_SCHEMA.length) {
    globalForSchema.agentPlatformSchema = undefined;
  }
  globalForSchema.agentPlatformSchema ??= (async () => {
    await ensureUserSchema();
    for (const statement of AGENT_PLATFORM_SCHEMA) await query(statement);
    await seedAgents();
    globalForSchema.agentPlatformSchemaStatements = AGENT_PLATFORM_SCHEMA.length;
  })().catch((error) => {
    globalForSchema.agentPlatformSchema = undefined;
    globalForSchema.agentPlatformSchemaStatements = undefined;
    throw error;
  });
  return globalForSchema.agentPlatformSchema;
}

async function seedAgents() {
  for (const agent of DEFAULT_AGENTS) {
    const config = defaultConfigFor(agent.kind);
    await query(
      `INSERT INTO racingcoach."AgentDefinitions" (id, kind, name, description, enabled, config)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)
       ON CONFLICT (id) DO NOTHING`,
      [agent.id, agent.kind, agent.name, agent.description, config.enabled, JSON.stringify({ ...config, name: agent.name, description: agent.description })]
    );
  }
}

export type AgentDefinition = {
  id: string;
  kind: AgentKind;
  name: string;
  description: string;
  enabled: boolean;
  config: AgentConfig;
  updatedAt: string;
};

type AgentRow = {
  id: string;
  kind: string;
  name: string;
  description: string;
  enabled: boolean;
  config: AgentConfig | string;
  updated_at: Date;
};

function mapAgent(row: AgentRow): AgentDefinition {
  const config = parseAgentConfig(row.kind as AgentKind, typeof row.config === 'string' ? JSON.parse(row.config) : row.config);
  return {
    id: row.id,
    kind: row.kind as AgentKind,
    name: row.name,
    description: row.description,
    enabled: row.enabled,
    config,
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function listAgents(): Promise<AgentDefinition[]> {
  await ensureAgentPlatformSchema();
  const rows = await query<AgentRow>(`SELECT id, kind, name, description, enabled, config, updated_at FROM racingcoach."AgentDefinitions" ORDER BY name`);
  return rows.map(mapAgent);
}

export async function getAgent(id: string): Promise<AgentDefinition | null> {
  await ensureAgentPlatformSchema();
  const rows = await query<AgentRow>(`SELECT id, kind, name, description, enabled, config, updated_at FROM racingcoach."AgentDefinitions" WHERE id = $1`, [id]);
  return rows[0] ? mapAgent(rows[0]) : null;
}

export async function saveAgent(id: string, patch: Partial<AgentConfig> & { enabled?: boolean }, userId: number): Promise<AgentDefinition> {
  const current = await getAgent(id);
  if (!current) throw new Error('notFound');
  const next = parseAgentConfig(current.kind, { ...current.config, ...patch, enabled: patch.enabled ?? current.enabled });
  const enabled = patch.enabled ?? current.enabled;
  await query(
    `UPDATE racingcoach."AgentDefinitions" SET name = $2, description = $3, enabled = $4, config = $5::jsonb, updated_at = now() WHERE id = $1`,
    [id, next.name, next.description, enabled, JSON.stringify(next)]
  );
  await audit(userId, 'saveAgent', id, 'ok', { enabled });
  const saved = await getAgent(id);
  if (!saved) throw new Error('notFound');
  return saved;
}

export type JobRecord = {
  id: string;
  agentId: string;
  kind: string;
  status: JobStatus;
  priority: WorkloadPriority;
  objective: string;
  circuit: string | null;
  config: AgentConfig;
  payload: Record<string, unknown>;
  result: Record<string, unknown> | null;
  error: string | null;
  iteration: number;
  modelCalls: number;
  toolCalls: number;
  createdBy: number | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  leaseUntil: string | null;
  claimedBy: string | null;
  cancelRequested: boolean;
  approvalRequired: boolean;
};

type JobRow = {
  id: string;
  agent_id: string;
  kind: string;
  status: JobStatus;
  priority: number;
  objective: string;
  circuit: string | null;
  config: AgentConfig | string;
  payload: Record<string, unknown> | string;
  result: Record<string, unknown> | string | null;
  error: string | null;
  iteration: number;
  model_calls: number;
  tool_calls: number;
  created_by: number | null;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
  lease_until: Date | null;
  claimed_by: string | null;
  cancel_requested: boolean;
  approval_required: boolean;
};

const json = <T>(value: T | string): T => (typeof value === 'string' ? JSON.parse(value) : value);

function mapJob(row: JobRow): JobRecord {
  return {
    id: row.id,
    agentId: row.agent_id,
    kind: row.kind,
    status: row.status,
    priority: row.priority as WorkloadPriority,
    objective: row.objective,
    circuit: row.circuit,
    config: parseAgentConfig(row.kind as AgentKind, json(row.config)),
    payload: json(row.payload),
    result: row.result ? json(row.result) : null,
    error: row.error,
    iteration: row.iteration,
    modelCalls: row.model_calls,
    toolCalls: row.tool_calls,
    createdBy: row.created_by,
    createdAt: row.created_at.toISOString(),
    startedAt: row.started_at?.toISOString() ?? null,
    finishedAt: row.finished_at?.toISOString() ?? null,
    leaseUntil: row.lease_until?.toISOString() ?? null,
    claimedBy: row.claimed_by,
    cancelRequested: row.cancel_requested,
    approvalRequired: row.approval_required,
  };
}

const JOB_SELECT = `id, agent_id, kind, status, priority, objective, circuit, config, payload, result, error, iteration, model_calls, tool_calls, created_by, created_at, started_at, finished_at, lease_until, claimed_by, cancel_requested, approval_required`;

export class DuplicateJobError extends Error {
  constructor(public existingId: string) {
    super('duplicate');
    this.name = 'DuplicateJobError';
  }
}

export async function enqueueJob(input: {
  agentId: string;
  objective: string;
  circuit?: string | null;
  payload?: Record<string, unknown>;
  userId: number | null;
}): Promise<JobRecord> {
  const agent = await getAgent(input.agentId);
  if (!agent) throw new Error('notFound');
  if (!agent.enabled) throw new Error('disabled');
  let payload: Record<string, unknown> = input.payload && typeof input.payload === 'object' ? { ...input.payload } : {};
  if (isPilotKind(agent.kind)) {
    if (input.userId == null) throw new Error('notPilot');
    const user = await getUserById(input.userId);
    if (!user) throw new Error('notFound');
    const gate = pilotGate({
      requesterIsAdmin: isAdmin(user.role),
      requesterEmail: user.emailAddress,
      subjectEmail: user.emailAddress,
      subjectEmailVerified: user.emailVerified,
      memoryConsent: await customerOptedIn(user.id),
      kind: agent.kind,
    });
    if (!gate.ok) throw new Error(gate.reason);
    payload = sanitizeCoachPayload(agent.kind);
  }
  if (agent.kind === 'raceStrategy') payload = sanitizeStrategyPayload();
  if (agent.kind === 'modelEvaluation') payload = sanitizeModelPayload();
  if (agent.kind === 'performanceOptimization') payload = sanitizePerformancePayload();
  const objective = input.objective.trim().slice(0, 2000) || agent.config.objective || agent.description;
  const circuit = input.circuit?.trim().slice(0, 80) || null;
  const key = duplicateKey(agent.id, objective, circuit);
  const id = randomUUID();
  try {
    await query(
      `INSERT INTO racingcoach."AgentJobs"
         (id, agent_id, kind, status, priority, objective, circuit, idempotency_key, config, payload, created_by, approval_required)
       VALUES ($1,$2,$3,'queued',$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11)`,
      [
        id,
        agent.id,
        agent.kind,
        agent.config.priority,
        objective,
        circuit,
        key,
        JSON.stringify(agent.config),
        JSON.stringify(payload),
        input.userId,
        agent.config.requireApproval,
      ]
    );
  } catch (error) {
    if ((error as { code?: string }).code === '23505') {
      const existing = await query<{ id: string }>(
        `SELECT id FROM racingcoach."AgentJobs" WHERE idempotency_key = $1 AND status = ANY($2)`,
        [key, [...ACTIVE_STATUSES]]
      );
      throw new DuplicateJobError(existing[0]?.id ?? '');
    }
    throw error;
  }
  await addEvent(id, 'enqueued', { objective, circuit });
  await audit(input.userId, 'enqueue', id, 'ok', { agentId: agent.id });
  const job = await getJob(id);
  if (!job) throw new Error('notFound');
  return job;
}

export async function getJob(id: string): Promise<JobRecord | null> {
  await ensureAgentPlatformSchema();
  const rows = await query<JobRow>(`SELECT ${JOB_SELECT} FROM racingcoach."AgentJobs" WHERE id = $1`, [id]);
  return rows[0] ? mapJob(rows[0]) : null;
}

export async function listJobs(filter: { status?: JobStatus | 'active' | 'history'; limit?: number }): Promise<JobRecord[]> {
  await ensureAgentPlatformSchema();
  const limit = Math.min(200, Math.max(1, filter.limit ?? 50));
  let sql = `SELECT ${JOB_SELECT} FROM racingcoach."AgentJobs"`;
  const params: unknown[] = [];
  if (filter.status === 'active') {
    sql += ` WHERE status = ANY($1)`;
    params.push([...ACTIVE_STATUSES]);
  } else if (filter.status === 'history') {
    sql += ` WHERE status = ANY($1)`;
    params.push([...TERMINAL_STATUSES]);
  } else if (filter.status) {
    sql += ` WHERE status = $1`;
    params.push(filter.status);
  }
  sql += ` ORDER BY created_at DESC LIMIT ${limit}`;
  return (await query<JobRow>(sql, params)).map(mapJob);
}

export async function countsByStatus(): Promise<Record<string, number>> {
  await ensureAgentPlatformSchema();
  const rows = await query<{ status: string; n: string }>(`SELECT status, count(*)::text AS n FROM racingcoach."AgentJobs" GROUP BY status`);
  return Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
}

export async function recoverExpiredLeases(): Promise<number> {
  await ensureAgentPlatformSchema();
  const rows = await query<{ id: string }>(
    `UPDATE racingcoach."AgentJobs"
        SET status = 'queued', claimed_by = NULL, lease_until = NULL
      WHERE status IN ('claimed','running') AND lease_until IS NOT NULL AND lease_until < now() AND cancel_requested = false
      RETURNING id`
  );
  for (const row of rows) await addEvent(row.id, 'leaseExpired', {});
  const canceled = await query<{ id: string }>(
    `UPDATE racingcoach."AgentJobs"
        SET status = 'canceled', finished_at = now(), claimed_by = NULL, lease_until = NULL
      WHERE status IN ('claimed','running') AND lease_until IS NOT NULL AND lease_until < now() AND cancel_requested = true
      RETURNING id`
  );
  for (const row of canceled) await addEvent(row.id, 'canceled', { reason: 'leaseExpired' });
  return rows.length + canceled.length;
}

export async function claimJob(serverId: string, allowedPriorities: WorkloadPriority[]): Promise<JobRecord | null> {
  await recoverExpiredLeases();
  return transaction(async (client) => {
    const rows = await client.query<JobRow>(
      `SELECT ${JOB_SELECT} FROM racingcoach."AgentJobs"
        WHERE status = 'queued' AND cancel_requested = false AND priority = ANY($1)
          -- A loop reviewed automatically runs one step at a time, each built on the one approved before it
          AND NOT (payload->>'autoReview' = 'true' AND payload ? 'loopId' AND EXISTS (
            SELECT 1 FROM racingcoach."AgentJobs" s
             WHERE s.payload->>'loopId' = "AgentJobs".payload->>'loopId' AND s.id <> "AgentJobs".id
               AND s.status IN ('claimed', 'running', 'awaiting_approval')))
        ORDER BY priority ASC, created_at ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1`,
      [allowedPriorities]
    );
    const row = rows.rows[0];
    if (!row) return null;
    const leaseMs = PLATFORM_LIMITS.leaseMs.fallback;
    await client.query(
      `UPDATE racingcoach."AgentJobs"
          SET status = 'claimed', claimed_by = $2, lease_until = now() + make_interval(secs => $3), started_at = COALESCE(started_at, now())
        WHERE id = $1`,
      [row.id, serverId, leaseMs / 1000]
    );
    await client.query(`INSERT INTO racingcoach."AgentJobEvents" (job_id, type, detail) VALUES ($1, 'claimed', $2::jsonb)`, [
      row.id,
      JSON.stringify({ serverId }),
    ]);
    const next = await client.query<JobRow>(`SELECT ${JOB_SELECT} FROM racingcoach."AgentJobs" WHERE id = $1`, [row.id]);
    return next.rows[0] ? mapJob(next.rows[0]) : null;
  });
}

export async function renewLease(jobId: string, serverId: string): Promise<JobRecord | null> {
  const rows = await query<JobRow>(
    `UPDATE racingcoach."AgentJobs"
        SET status = 'running', lease_until = now() + make_interval(secs => $3)
      WHERE id = $1 AND claimed_by = $2 AND status IN ('claimed','running') AND cancel_requested = false
      RETURNING ${JOB_SELECT}`,
    [jobId, serverId, PLATFORM_LIMITS.leaseMs.fallback / 1000]
  );
  return rows[0] ? mapJob(rows[0]) : null;
}

export async function saveCheckpoint(jobId: string, serverId: string, step: string, state: Record<string, unknown>, usage: { iteration?: number; modelCalls?: number; toolCalls?: number }) {
  const job = await getJob(jobId);
  if (!job || job.claimedBy !== serverId) throw new Error('notClaimed');
  if (job.cancelRequested) throw new Error('canceled');
  await query(
    `INSERT INTO racingcoach."AgentCheckpoints" (job_id, step, state, updated_at)
     VALUES ($1, $2, $3::jsonb, now())
     ON CONFLICT (job_id) DO UPDATE SET step = EXCLUDED.step, state = EXCLUDED.state, updated_at = now()`,
    [jobId, step.slice(0, 80), JSON.stringify(state)]
  );
  await query(
    `UPDATE racingcoach."AgentJobs" SET iteration = COALESCE($2, iteration), model_calls = COALESCE($3, model_calls), tool_calls = COALESCE($4, tool_calls) WHERE id = $1`,
    [jobId, usage.iteration ?? null, usage.modelCalls ?? null, usage.toolCalls ?? null]
  );
  await addEvent(jobId, 'checkpoint', { step });
}

export async function completeJob(jobId: string, serverId: string, result: Record<string, unknown>, awaitingApproval: boolean) {
  const job = await getJob(jobId);
  if (!job || job.claimedBy !== serverId || job.cancelRequested) throw new Error('notClaimed');
  const goal = landscapeGoal(job);
  if (dirtGoal(job)) {
    const findings = result.findings as Record<string, unknown> | undefined;
    try {
      const proposal = await dirtProposal(job.circuit!, findings?.dirtAnswers);
      result = { note: proposal.summary, sections: proposal.sections, before: proposal.before, counts: proposal.counts,
        confidence: proposal.confidence, readings: proposal.readings, baseRevision: proposal.baseRevision, planner: CURB_VISION_MODEL, draft: true };
      awaitingApproval = true;
    } catch (error) {
      return failJob(jobId, serverId, error instanceof Error ? error.message : 'Track surface detection failed');
    }
  }
  if (curbGoal(job)) {
    const findings = result.findings as Record<string, unknown> | undefined;
    try {
      const proposal = await curbProposal(job.circuit!, findings?.curbAnswer);
      result = { note: proposal.summary, colors: proposal.colors, before: proposal.before, confidence: proposal.confidence,
        notes: proposal.notes, baseRevision: proposal.baseRevision, planner: CURB_VISION_MODEL, draft: true };
      awaitingApproval = true;
    } catch (error) {
      return failJob(jobId, serverId, error instanceof Error ? error.message : 'Curb color detection failed');
    }
  }
  if (goal) {
    const findings = result.findings as Record<string, unknown> | undefined;
    const proposed = parseLandscapePlan(findings?.landscapePlan);
    const plan = proposed ?? fallbackPlan;
    try {
      const reading = parsePitReading(findings?.pitReading);
      const draft = await landscapeDraft(job.circuit!, goal, plan, reading);
      result = { note: draft.summary, report: draft.report, baseRevision: draft.expected, plan,
        pitReading: reading, planner: reading ? CURB_VISION_MODEL : proposed ? job.config.languageModel : 'Geometry rules', draft: true };
      awaitingApproval = true;
    } catch (error) {
      return failJob(jobId, serverId, error instanceof Error ? error.message : 'Landscape build failed');
    }
  }
  const next: JobStatus = awaitingApproval ? 'awaiting_approval' : 'completed';
  const rows = await query<JobRow>(
    `UPDATE racingcoach."AgentJobs"
        SET status = $3, result = $4::jsonb, finished_at = CASE WHEN $3 = 'completed' THEN now() ELSE finished_at END,
            claimed_by = CASE WHEN $3 = 'completed' THEN NULL ELSE claimed_by END,
            lease_until = CASE WHEN $3 = 'completed' THEN NULL ELSE lease_until END
      WHERE id = $1 AND claimed_by = $2 AND status IN ('claimed','running') AND NOT cancel_requested
      RETURNING ${JOB_SELECT}`,
    [jobId, serverId, next, JSON.stringify(result)]
  );
  if (!rows[0]) throw new Error('notClaimed');
  await addEvent(jobId, next === 'completed' ? 'completed' : 'awaitingApproval', { keys: Object.keys(result) });
  await ingestJobMemory(jobId, result, rows[0].circuit);
}

export async function addArtifacts(
  jobId: string,
  items: { kind: string; path: string; sha256?: string | null; bytes?: number | null; glb?: Buffer | null }[]
) {
  for (const item of items.slice(0, 40)) {
    await query(
      `INSERT INTO racingcoach."AgentArtifacts" (id, job_id, kind, path, sha256, bytes, glb) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [randomUUID(), jobId, item.kind.slice(0, 40), item.path.slice(0, 1000), item.sha256 ?? null, item.bytes ?? null, item.glb ?? null]
    );
  }
}

export async function attachGlbBySha256(sha256: string, glb: Buffer): Promise<boolean> {
  await ensureAgentPlatformSchema();
  const rows = await query<{ id: string }>(
    `UPDATE racingcoach."AgentArtifacts" a
        SET glb = $2, bytes = $3
      FROM racingcoach."AgentJobs" j
     WHERE a.job_id = j.id AND a.kind = 'glb' AND a.sha256 = $1
       AND j.status IN ('completed','awaiting_approval')
       AND (a.glb IS NULL OR octet_length(a.glb) = 0)
     RETURNING a.id`,
    [sha256, glb, glb.length]
  );
  return rows.length > 0;
}

export async function listArtifacts(jobId: string) {
  await ensureAgentPlatformSchema();
  return query<{ id: string; kind: string; path: string; sha256: string | null; bytes: number | null; created_at: Date }>(
    `SELECT id, kind, path, sha256, bytes, created_at FROM racingcoach."AgentArtifacts" WHERE job_id = $1 ORDER BY created_at`,
    [jobId]
  );
}

export async function getArtifact(id: string) {
  await ensureAgentPlatformSchema();
  const rows = await query<{
    id: string;
    job_id: string;
    kind: string;
    path: string;
    sha256: string | null;
    bytes: number | null;
    glb: Buffer | null;
    circuit: string | null;
    status: JobStatus;
  }>(
    `SELECT a.id, a.job_id, a.kind, a.path, a.sha256, a.bytes, a.glb, j.circuit, j.status
       FROM racingcoach."AgentArtifacts" a
       JOIN racingcoach."AgentJobs" j ON j.id = a.job_id
      WHERE a.id = $1`,
    [id]
  );
  return rows[0] ?? null;
}

export async function listCircuitGlbCandidates(circuit: string): Promise<CircuitGlbCandidate[]> {
  await ensureAgentPlatformSchema();
  const rows = await query<{
    artifact_id: string;
    job_id: string;
    status: JobStatus;
    created_at: Date;
    path: string;
    bytes: number | null;
    payload: Record<string, unknown> | string;
  }>(
    `SELECT a.id AS artifact_id, j.id AS job_id, j.status, COALESCE(j.finished_at, j.created_at) AS created_at, a.path, a.bytes, j.payload
       FROM racingcoach."AgentArtifacts" a
       JOIN racingcoach."AgentJobs" j ON j.id = a.job_id
      WHERE j.circuit = $1 AND a.kind = 'glb' AND j.status = ANY($2)
        AND a.glb IS NOT NULL AND octet_length(a.glb) > 0
      ORDER BY COALESCE(j.finished_at, j.created_at) DESC
      LIMIT 20`,
    [circuit, ['completed']]
  );
  return rows.map((row) => {
    const payload = json<Record<string, unknown>>(row.payload);
    return {
      artifactId: row.artifact_id,
      jobId: row.job_id,
      status: row.status,
      createdAt: row.created_at.toISOString(),
      path: row.path,
      bytes: row.bytes,
      hasPayload: true,
      payloadObjective: typeof payload.objective === 'string' ? payload.objective : undefined,
    };
  });
}

export async function failJob(jobId: string, serverId: string, error: string) {
  const rows = await query<JobRow>(
    `UPDATE racingcoach."AgentJobs"
        SET status = 'failed', error = $3, finished_at = now(), claimed_by = NULL, lease_until = NULL
      WHERE id = $1 AND claimed_by = $2 AND status IN ('claimed','running')
      RETURNING ${JOB_SELECT}`,
    [jobId, serverId, error.slice(0, 2000)]
  );
  if (!rows[0]) throw new Error('notClaimed');
  await addEvent(jobId, 'failed', { error: error.slice(0, 500) });
}

export async function requestCancel(jobId: string, userId: number): Promise<JobRecord> {
  const job = await getJob(jobId);
  if (!job) throw new Error('notFound');
  if (!jobMayTransition(job.status, 'canceled') && job.status !== 'running' && job.status !== 'claimed') throw new Error('badStatus');
  if (job.status === 'queued' || job.status === 'paused') {
    await query(`UPDATE racingcoach."AgentJobs" SET status = 'canceled', finished_at = now(), cancel_requested = true WHERE id = $1`, [jobId]);
  } else {
    await query(`UPDATE racingcoach."AgentJobs" SET cancel_requested = true WHERE id = $1`, [jobId]);
  }
  await addEvent(jobId, 'cancelRequested', {});
  await audit(userId, 'cancel', jobId, 'ok', {});
  const next = await getJob(jobId);
  if (!next) throw new Error('notFound');
  return next;
}

export async function pauseJob(jobId: string, userId: number): Promise<JobRecord> {
  const job = await getJob(jobId);
  if (!job) throw new Error('notFound');
  if (job.status === 'queued') {
    await query(`UPDATE racingcoach."AgentJobs" SET status = 'paused' WHERE id = $1`, [jobId]);
  } else if (job.status === 'running' || job.status === 'claimed') {
    await query(`UPDATE racingcoach."AgentJobs" SET cancel_requested = true WHERE id = $1`, [jobId]);
  } else throw new Error('badStatus');
  await addEvent(jobId, 'paused', {});
  await audit(userId, 'pause', jobId, 'ok', {});
  const next = await getJob(jobId);
  if (!next) throw new Error('notFound');
  return next;
}

export async function resumeJob(jobId: string, userId: number): Promise<JobRecord> {
  const job = await getJob(jobId);
  if (!job) throw new Error('notFound');
  if (job.status !== 'paused') throw new Error('badStatus');
  await query(`UPDATE racingcoach."AgentJobs" SET status = 'queued', cancel_requested = false WHERE id = $1`, [jobId]);
  await addEvent(jobId, 'resumed', {});
  await audit(userId, 'resume', jobId, 'ok', {});
  const next = await getJob(jobId);
  if (!next) throw new Error('notFound');
  return next;
}

export async function retryJob(jobId: string, userId: number): Promise<JobRecord> {
  const job = await getJob(jobId);
  if (!job) throw new Error('notFound');
  if (job.status !== 'failed' && job.status !== 'canceled' && job.status !== 'rejected') throw new Error('badStatus');
  return enqueueJob({ agentId: job.agentId, objective: job.objective, circuit: job.circuit, payload: job.payload, userId });
}

// review: set when Circuit Factory's automatic reviewer decided (loopReview.ts), kept in the result and the event
export async function decideJob(
  jobId: string,
  userId: number,
  decision: 'approve' | 'reject',
  review?: { reviewer: string; reason: string; byModel: boolean }
): Promise<JobRecord> {
  const job = await getJob(jobId);
  if (!job) throw new Error('notFound');
  if (job.status !== 'awaiting_approval') throw new Error('badStatus');
  const status: JobStatus = decision === 'approve' ? 'completed' : 'rejected';
  const goal = landscapeGoal(job);
  const sql = `UPDATE racingcoach."AgentJobs" SET status = $2, finished_at = now(), claimed_by = NULL,
    lease_until = NULL, result = COALESCE($3::jsonb, result)
    WHERE id = $1 AND status = 'awaiting_approval' AND NOT cancel_requested RETURNING id`;
  if (dirtGoal(job) && decision === 'approve') {
    const draft = await dirtApproval(job.circuit!, job.result);
    const saved = await appendVersion(draft.config, draft.expected, userId, async (client, revision) => {
      const updated = await client.query(sql, [jobId, status, JSON.stringify({ ...job.result, revision })]);
      if (!updated.rowCount) throw new Error('badStatus');
    });
    if (!saved) throw new Error('Track Studio changed during approval. Retry approval.');
  } else if (curbGoal(job) && decision === 'approve') {
    const draft = await curbApproval(job.circuit!, job.result);
    const saved = await appendVersion(draft.config, draft.expected, userId, async (client, revision) => {
      const updated = await client.query(sql, [jobId, status, JSON.stringify({ ...job.result, revision })]);
      if (!updated.rowCount) throw new Error('badStatus');
    });
    if (!saved) throw new Error('Track Studio changed during approval. Retry approval.');
  } else if (goal && decision === 'approve') {
    const plan = parseLandscapePlan(job.result?.plan);
    if (!plan) throw new Error('Legacy Blender run. Reject it and run the landscape job again.');
    const draft = await landscapeDraft(job.circuit!, goal, plan, parsePitReading(job.result?.pitReading));
    // Independent vegetation and terrain jobs may finish together. Rebase only if the
    // settings the reviewer is approving are unchanged. Never replace manual changes.
    const from = (job.result?.report as { from?: typeof draft.report.from })?.from;
    const now = draft.report.from;
    const affectsTrees = ['vegetation', 'visual', 'complete', 'performance'].includes(goal);
    const affectsTerrain = ['terrain', 'visual', 'complete', 'performance'].includes(goal);
    const proposedChanges = (job.result?.report as { changes?: string[] })?.changes;
    if (!from || (affectsTerrain && from.detail !== now.detail) ||
        (affectsTrees && (from.density !== now.density || from.cover !== now.cover || from.clearance !== now.clearance)) ||
        JSON.stringify(proposedChanges) !== JSON.stringify(draft.report.changes)) {
      throw new Error('Landscape settings changed. Reject this proposal and run it again.');
    }
    const config = { ...draft.config, factorySummary: draft.summary };
    const saved = await appendVersion(config, draft.expected, userId, async (client, revision) => {
      const result = { ...job.result, note: draft.summary, report: draft.report, baseRevision: draft.expected, revision };
      const updated = await client.query(sql, [jobId, status, JSON.stringify(result)]);
      if (!updated.rowCount) throw new Error('badStatus');
    });
    if (!saved) throw new Error('Track Studio changed during approval. Retry approval.');
  } else {
    if (!(await query(sql, [jobId, status, null])).length) throw new Error('badStatus');
  }
  if (review) {
    await query(`UPDATE racingcoach."AgentJobs" SET result = COALESCE(result, '{}'::jsonb) || jsonb_build_object('review', $2::jsonb) WHERE id = $1`, [
      jobId,
      JSON.stringify({ ...review, decision, at: new Date().toISOString() }),
    ]);
  }
  await addEvent(jobId, decision, review ?? {});
  await audit(userId, review ? `auto${decision === 'approve' ? 'Approve' : 'Reject'}` : decision, jobId, 'ok', review ?? {});
  const next = await getJob(jobId);
  if (!next) throw new Error('notFound');
  return next;
}

export async function addEvent(jobId: string, type: string, detail: Record<string, unknown>) {
  await query(`INSERT INTO racingcoach."AgentJobEvents" (job_id, type, detail) VALUES ($1, $2, $3::jsonb)`, [jobId, type, JSON.stringify(detail)]);
}

export async function listEvents(jobId: string, limit = 100) {
  await ensureAgentPlatformSchema();
  return query<{ at: Date; type: string; detail: unknown }>(
    `SELECT at, type, detail FROM racingcoach."AgentJobEvents" WHERE job_id = $1 ORDER BY at DESC LIMIT $2`,
    [jobId, limit]
  );
}

export async function getCheckpoint(jobId: string) {
  await ensureAgentPlatformSchema();
  const rows = await query<{ step: string; state: unknown; updated_at: Date }>(
    `SELECT step, state, updated_at FROM racingcoach."AgentCheckpoints" WHERE job_id = $1`,
    [jobId]
  );
  return rows[0] ?? null;
}

export async function recordWorkerHeartbeat(serverId: string, payload: Record<string, unknown>) {
  await ensureAgentPlatformSchema();
  await query(
    `INSERT INTO racingcoach."AgentWorkerHeartbeats" (server_id, received_at, payload)
     VALUES ($1, now(), $2::jsonb)
     ON CONFLICT (server_id) DO UPDATE SET received_at = now(), payload = EXCLUDED.payload`,
    [serverId, JSON.stringify(payload)]
  );
}

export async function listWorkerHeartbeats() {
  await ensureAgentPlatformSchema();
  const rows = await query<{ server_id: string; received_at: Date; payload: Record<string, unknown> }>(
    `SELECT server_id, received_at, payload FROM racingcoach."AgentWorkerHeartbeats"`
  );
  const now = Date.now();
  return rows.map((row) => ({
    serverId: row.server_id,
    receivedAt: row.received_at.toISOString(),
    stale: now - row.received_at.getTime() > WORKER_HEARTBEAT_STALE_MS,
    payload: json(row.payload),
  }));
}

export async function getSettings(): Promise<PlatformSettings> {
  await ensureUserSchema();
  const rows = await query<{ value: string }>(`SELECT value FROM racingcoach."SiteSettings" WHERE key = $1`, [SETTINGS_KEY]);
  if (!rows[0]) return { ...DEFAULT_PLATFORM_SETTINGS };
  try {
    return parsePlatformSettings(JSON.parse(rows[0].value));
  } catch {
    return { ...DEFAULT_PLATFORM_SETTINGS };
  }
}

export async function saveSettings(settings: PlatformSettings, userId: number): Promise<PlatformSettings> {
  await ensureUserSchema();
  const next = parsePlatformSettings(settings);
  await query(
    `INSERT INTO racingcoach."SiteSettings" (key, value, updated_by) VALUES ($1, $2, $3)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [SETTINGS_KEY, JSON.stringify(next), userId]
  );
  await audit(userId, 'saveSettings', SETTINGS_KEY, 'ok', { emergencyStop: next.emergencyStop, pauseBackground: next.pauseBackground });
  return next;
}

export type MemoryNote = {
  id: string;
  scope: string;
  key: string;
  body: string;
  confidence: number | null;
  provenance: string;
  approved: boolean;
  createdAt: string;
};

export async function listMemories(limit = 50): Promise<MemoryNote[]> {
  await ensureAgentPlatformSchema();
  const rows = await query<{
    id: string;
    scope: string;
    key: string;
    body: string;
    confidence: number | null;
    provenance: string;
    approved: boolean;
    created_at: Date;
  }>(
    `SELECT id, scope, key, body, confidence, provenance, approved, created_at FROM racingcoach."AgentMemories" ORDER BY created_at DESC LIMIT $1`,
    [limit]
  );
  return rows.map((row) => ({
    id: row.id,
    scope: row.scope,
    key: row.key,
    body: row.body,
    confidence: row.confidence,
    provenance: row.provenance,
    approved: row.approved,
    createdAt: row.created_at.toISOString(),
  }));
}

async function ingestJobMemory(jobId: string, result: Record<string, unknown>, circuit: string | null) {
  const findings = result.findings && typeof result.findings === 'object' ? result.findings : result;
  const proposal = sharedNoteFromFindings(findings, jobId, circuit);
  if (!proposal) return;
  if (memoryMayWriteUser({ writeUser: true })) return;
  await query(
    `INSERT INTO racingcoach."AgentMemories" (id, scope, key, body, confidence, provenance, job_id, approved)
     VALUES ($1, $2, $3, $4, $5, $6, $7, false)`,
    [randomUUID(), proposal.scope, proposal.key, proposal.body, proposal.confidence, proposal.provenance, jobId]
  );
}

export async function approveMemory(id: string, userId: number): Promise<MemoryNote> {
  await ensureAgentPlatformSchema();
  const rows = await query<{
    id: string;
    scope: string;
    key: string;
    body: string;
    confidence: number | null;
    provenance: string;
    approved: boolean;
    created_at: Date;
  }>(
    `UPDATE racingcoach."AgentMemories" SET approved = true WHERE id = $1 RETURNING id, scope, key, body, confidence, provenance, approved, created_at`,
    [id]
  );
  if (!rows[0]) throw new Error('notFound');
  const note: MemoryNote = {
    id: rows[0].id,
    scope: rows[0].scope,
    key: rows[0].key,
    body: rows[0].body,
    confidence: rows[0].confidence,
    provenance: rows[0].provenance,
    approved: rows[0].approved,
    createdAt: rows[0].created_at.toISOString(),
  };
  const parsed = parseMemoryProposal({ scope: note.scope, key: note.key, body: note.body, confidence: note.confidence }, note.provenance);
  if (!('error' in parsed)) await publishSharedNote(parsed, userId);
  await audit(userId, 'approveMemory', id, 'ok', { key: note.key });
  return note;
}

export async function rejectMemory(id: string, userId: number): Promise<void> {
  await ensureAgentPlatformSchema();
  const rows = await query<{ id: string }>(`DELETE FROM racingcoach."AgentMemories" WHERE id = $1 RETURNING id`, [id]);
  if (!rows[0]) throw new Error('notFound');
  await audit(userId, 'rejectMemory', id, 'ok', {});
}

async function publishSharedNote(note: MemoryProposal, userId: number): Promise<void> {
  try {
    const memory = await import('@/lib/memory/store');
    const namespaces = await memory.listNamespaces({ refs: [MEMORY_SERVICE_NAMESPACE] });
    const ns = namespaces.find((n) => n.path === MEMORY_SERVICE_NAMESPACE && !n.isCustomerData);
    if (!ns) return;
    const cats = await memory.listCategories();
    const cat = cats.find((c) => c.enabled) ?? cats[0];
    if (!cat) return;
    await memory.createMemory(
      {
        namespaceId: ns.id,
        categoryId: cat.id,
        title: note.key,
        content: note.body,
        confidence: note.confidence ?? 0.4,
        sourceApplication: 'agent-platform',
        sourceType: 'api',
        sourceReference: note.provenance,
        ownerUserId: null,
        status: 'Active',
      },
      { userId, system: 'agent-platform' }
    );
  } catch (error) {
    console.error('Agent memory publish skipped:', error instanceof Error ? error.message : error);
  }
}

export type ScheduleRecord = {
  id: number;
  agentId: string;
  cron: string;
  payload: Record<string, unknown>;
  enabled: boolean;
  lastEnqueuedAt: string | null;
};

function mapSchedule(row: {
  id: number;
  agent_id: string;
  cron: string;
  payload: unknown;
  enabled: boolean;
  last_enqueued_at: Date | null;
}): ScheduleRecord {
  return {
    id: Number(row.id),
    agentId: row.agent_id,
    cron: row.cron,
    payload: row.payload && typeof row.payload === 'object' && !Array.isArray(row.payload) ? (row.payload as Record<string, unknown>) : {},
    enabled: row.enabled,
    lastEnqueuedAt: row.last_enqueued_at ? row.last_enqueued_at.toISOString() : null,
  };
}

export async function listSchedules(): Promise<ScheduleRecord[]> {
  await ensureAgentPlatformSchema();
  const rows = await query<{ id: number; agent_id: string; cron: string; payload: unknown; enabled: boolean; last_enqueued_at: Date | null }>(
    `SELECT id, agent_id, cron, payload, enabled, last_enqueued_at FROM racingcoach."AgentSchedules" ORDER BY id`
  );
  return rows.map(mapSchedule);
}

export async function createSchedule(
  input: { agentId: string; cron: string; enabled?: boolean },
  userId: number
): Promise<ScheduleRecord> {
  await ensureAgentPlatformSchema();
  if (!isScheduleAgentId(input.agentId)) throw new Error('notSchedulable');
  const cron = parseCron(input.cron);
  if ('error' in cron) throw new Error('cron');
  const rows = await query<{ id: number; agent_id: string; cron: string; payload: unknown; enabled: boolean; last_enqueued_at: Date | null }>(
    `INSERT INTO racingcoach."AgentSchedules" (agent_id, cron, payload, enabled)
     VALUES ($1, $2, '{}'::jsonb, $3)
     RETURNING id, agent_id, cron, payload, enabled, last_enqueued_at`,
    [input.agentId, input.cron.trim(), input.enabled === true]
  );
  await audit(userId, 'createSchedule', String(rows[0].id), 'ok', { agentId: input.agentId, cron: input.cron.trim() });
  return mapSchedule(rows[0]);
}

export async function saveSchedule(id: number, patch: { enabled?: boolean; cron?: string }, userId: number): Promise<ScheduleRecord> {
  const current = (await listSchedules()).find((row) => row.id === id);
  if (!current) throw new Error('notFound');
  const cronText = patch.cron ?? current.cron;
  const parsed = parseCron(cronText);
  if ('error' in parsed) throw new Error('cron');
  const enabled = typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled;
  const rows = await query<{ id: number; agent_id: string; cron: string; payload: unknown; enabled: boolean; last_enqueued_at: Date | null }>(
    `UPDATE racingcoach."AgentSchedules" SET cron = $2, enabled = $3 WHERE id = $1
     RETURNING id, agent_id, cron, payload, enabled, last_enqueued_at`,
    [id, cronText.trim(), enabled]
  );
  if (!rows[0]) throw new Error('notFound');
  await audit(userId, 'saveSchedule', String(id), 'ok', { enabled });
  return mapSchedule(rows[0]);
}

export async function deleteSchedule(id: number, userId: number): Promise<void> {
  const rows = await query<{ id: number }>(`DELETE FROM racingcoach."AgentSchedules" WHERE id = $1 RETURNING id`, [id]);
  if (!rows[0]) throw new Error('notFound');
  await audit(userId, 'deleteSchedule', String(id), 'ok', {});
}

export async function tickSchedules(now = new Date()): Promise<{ enqueued: string[]; skipped: number }> {
  const settings = await getSettings();
  if (settings.emergencyStop) return { enqueued: [], skipped: 0 };
  const schedules = await listSchedules();
  const enqueued: string[] = [];
  let skipped = 0;
  for (const schedule of schedules) {
    if (!scheduleDue({ agentId: schedule.agentId, cron: schedule.cron, enabled: schedule.enabled, lastEnqueuedAt: schedule.lastEnqueuedAt ? new Date(schedule.lastEnqueuedAt) : null, now })) {
      skipped += 1;
      continue;
    }
    try {
      const job = await enqueueJob({
        agentId: schedule.agentId,
        objective: scheduleObjective(schedule.agentId as ScheduleAgentId),
        payload: schedule.payload,
        userId: null,
      });
      await query(`UPDATE racingcoach."AgentSchedules" SET last_enqueued_at = $2 WHERE id = $1`, [schedule.id, now.toISOString()]);
      enqueued.push(job.id);
    } catch (error) {
      if (error instanceof DuplicateJobError || (error instanceof Error && (error.message === 'disabled' || error.message === 'notFound'))) {
        skipped += 1;
        continue;
      }
      throw error;
    }
  }
  return { enqueued, skipped };
}

async function audit(userId: number | null, action: string, target: string, outcome: string, detail: Record<string, unknown>) {
  await query(`INSERT INTO racingcoach."AgentAuditLog" (user_id, action, target, outcome, detail) VALUES ($1,$2,$3,$4,$5::jsonb)`, [
    userId,
    action,
    target,
    outcome,
    JSON.stringify(detail),
  ]);
}

export async function purgeExpiredArtifacts(retentionDays = 30): Promise<number> {
  await ensureAgentPlatformSchema();
  const days = Math.min(90, Math.max(1, Math.round(retentionDays)));
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const rows = await query<{ id: string }>(`DELETE FROM racingcoach."AgentArtifacts" WHERE created_at < $1 RETURNING id`, [cutoff.toISOString()]);
  return rows.length;
}

export async function platformStatusReport() {
  const [counts, workers, jobs, memories, schedules] = await Promise.all([
    countsByStatus(),
    listWorkerHeartbeats(),
    listJobs({ limit: 25 }),
    listMemories(25),
    listSchedules(),
  ]);
  return platformReport({
    generatedAt: new Date().toISOString(),
    worker: workers[0]
      ? {
          serverId: workers[0].serverId,
          receivedAt: workers[0].receivedAt,
          stale: workers[0].stale,
          payload: {
            blenderBusy: workers[0].payload.blenderBusy ?? null,
            ollamaBusy: workers[0].payload.ollamaBusy ?? null,
            freeDiskBytes: workers[0].payload.freeDiskBytes ?? null,
            freeMemoryBytes: workers[0].payload.freeMemoryBytes ?? null,
            runningAgents: workers[0].payload.runningAgents ?? null,
            agentVersion: workers[0].payload.agentVersion ?? null,
          },
        }
      : null,
    counts,
    jobs: jobs.map((job) => ({
      id: job.id,
      agentId: job.agentId,
      kind: job.kind,
      status: job.status,
      objective: job.objective,
      circuit: job.circuit,
      createdAt: job.createdAt,
      finishedAt: job.finishedAt,
    })),
    memories: memories.map((m) => ({ id: m.id, key: m.key, approved: m.approved })),
    schedules: schedules.map((s) => ({ id: s.id, agentId: s.agentId, enabled: s.enabled, lastEnqueuedAt: s.lastEnqueuedAt })),
  });
}

export async function overview() {
  const [agents, counts, workers, settings, recent] = await Promise.all([
    listAgents(),
    countsByStatus(),
    listWorkerHeartbeats(),
    getSettings(),
    listJobs({ limit: 12 }),
  ]);
  const worker = workers[0] ?? null;
  return {
    settings,
    worker,
    heartbeatStaleMs: WORKER_HEARTBEAT_STALE_MS,
    agents: agents.map((a) => ({ id: a.id, kind: a.kind, name: a.name, enabled: a.enabled, priority: a.config.priority })),
    counts,
    recent,
    now: new Date().toISOString(),
  };
}
