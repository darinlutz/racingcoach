// Circuit Factory's circuits by Track Type, its improvement loops, and how many each circuit has had
// (docs/agent-platform/). A loop is one Start press: a circuit-supervisor job per checked objective, all sharing
// the loop's ID in their payload. Jobs queued before loops were recorded count as one-objective runs. With
// autoReview (the default) the loop runs one step at a time and the automatic reviewer (loopReview.ts) approves or
// rejects each step's draft, so it runs through without the Admin. With publish (Save Draft, Validate, and Publish)
// the Circuit Publisher (loopPublish.ts) validates and publishes the circuit's draft once the loop has finished.

import { randomUUID } from 'node:crypto';
import { query } from '../db';
import { DEFAULT_TRACK_CATEGORY, trackCategoryRank } from '../trackCategories';
import { ensureCatalog } from '../virtualCircuit/catalog';
import { allCircuits, circuitById } from '../virtualCircuit/registry';
import { CIRCUIT_OBJECTIVES, FIRST_CIRCUIT_ID, type CircuitObjective } from './sceneOps';
import { DuplicateJobError, enqueueJob, ensureAgentPlatformSchema } from './store';
import { isRallycrossCircuit } from './dirtDetect';

export const LOOP_GROUPS = ['circuit', 'broadcast'] as const;
export type LoopGroup = (typeof LOOP_GROUPS)[number];

// Broadcast camera coverage is a Broadcast Quality agent; everything else improves the circuit's visuals or performance.
export const BROADCAST_OBJECTIVES: readonly CircuitObjective[] = ['cameras'];
export const VISUAL_OBJECTIVES: readonly CircuitObjective[] = CIRCUIT_OBJECTIVES.filter((o) => !BROADCAST_OBJECTIVES.includes(o));
// These run the approved Blender script on Road Atlanta's bundled measured outline only.
export const ROAD_ATLANTA_ONLY: readonly CircuitObjective[] = ['buildInitial', 'validate'];

export const objectivesFor = (group: LoopGroup) => (group === 'broadcast' ? BROADCAST_OBJECTIVES : VISUAL_OBJECTIVES);

export type FactoryCircuit = { id: string; name: string; category: string };

export async function listFactoryCircuits(): Promise<{ categories: string[]; circuits: FactoryCircuit[] }> {
  await ensureCatalog();
  const circuits = allCircuits();
  const rows = await query<{ track_key: string; track_category: string }>(
    `SELECT track_key, track_category FROM racingcoach."Tracks" WHERE track_key = ANY($1::text[]) AND track_category IS NOT NULL`,
    [circuits.map((c) => c.trackKeys[0])]
  );
  const category = new Map(rows.map((row) => [row.track_key, row.track_category]));
  const list = circuits
    .map((c) => ({ id: c.id, name: c.name, category: category.get(c.trackKeys[0]) ?? DEFAULT_TRACK_CATEGORY }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
  const categories = [...new Set(list.map((c) => c.category))].sort((a, b) => trackCategoryRank(a) - trackCategoryRank(b) || a.localeCompare(b));
  return { categories, circuits: list };
}

type StatusCounts = { applied: number; awaiting: number; inProgress: number; failed: number; rejected: number; canceled: number };
export type GroupStats = { loops: number; earlierRuns: number; lastRunAt: string | null; jobs: StatusCounts };
export type LoopSummary = {
  id: string;
  group: LoopGroup;
  at: string;
  objectives: string[];
  statuses: Record<string, string>;
  // Save Draft, Validate, and Publish: null when not asked for; 'waiting' until the loop has finished
  publish: { status: string; note: string | null; revision: number | null } | null;
};

function bucket(status: string): keyof StatusCounts {
  if (status === 'completed') return 'applied';
  if (status === 'awaiting_approval') return 'awaiting';
  if (status === 'failed') return 'failed';
  if (status === 'rejected') return 'rejected';
  if (status === 'canceled') return 'canceled';
  return 'inProgress';
}

const empty = (): GroupStats => ({ loops: 0, earlierRuns: 0, lastRunAt: null, jobs: { applied: 0, awaiting: 0, inProgress: 0, failed: 0, rejected: 0, canceled: 0 } });

export async function circuitLoopStats(circuit: string): Promise<{ groups: Record<LoopGroup, GroupStats>; recent: LoopSummary[] }> {
  await ensureAgentPlatformSchema();
  const groups: Record<LoopGroup, GroupStats> = { circuit: empty(), broadcast: empty() };
  const loops = await query<{
    id: string; grp: LoopGroup; objectives: string[]; created_at: Date;
    publish: boolean; publish_status: string | null; publish_note: string | null; published_revision: number | null;
  }>(
    `SELECT id, grp, objectives, created_at, publish, publish_status, publish_note, published_revision FROM racingcoach."CircuitImprovementLoops" WHERE circuit = $1 ORDER BY created_at DESC`,
    [circuit]
  );
  // Every circuit-supervisor job on this circuit, in a recorded loop or from before loops were recorded
  const jobs = await query<{ status: string; objective: string | null; loop_id: string | null; created_at: Date }>(
    `SELECT status, payload->>'objective' AS objective, payload->>'loopId' AS loop_id, created_at
       FROM racingcoach."AgentJobs"
      WHERE circuit = $1 AND agent_id = 'circuit-supervisor' AND payload->>'pipeline' = 'circuit'`,
    [circuit]
  );
  const groupOf = (objective: string | null): LoopGroup =>
    objective && (BROADCAST_OBJECTIVES as readonly string[]).includes(objective) ? 'broadcast' : 'circuit';
  const statuses = new Map<string, Record<string, string>>();
  for (const job of jobs) {
    const group = groups[groupOf(job.objective)];
    group.jobs[bucket(job.status)]++;
    if (job.loop_id) {
      const entry = statuses.get(job.loop_id) ?? {};
      if (job.objective) entry[job.objective] = job.status;
      statuses.set(job.loop_id, entry);
    } else {
      group.earlierRuns++;
      const at = job.created_at.toISOString();
      if (!group.lastRunAt || at > group.lastRunAt) group.lastRunAt = at;
    }
  }
  for (const loop of loops) {
    const group = groups[loop.grp];
    group.loops++;
    const at = loop.created_at.toISOString();
    if (!group.lastRunAt || at > group.lastRunAt) group.lastRunAt = at;
  }
  const recent = loops.slice(0, 10).map((loop) => ({
    id: loop.id,
    group: loop.grp,
    at: loop.created_at.toISOString(),
    objectives: loop.objectives,
    statuses: statuses.get(loop.id) ?? {},
    publish: loop.publish ? { status: loop.publish_status ?? 'waiting', note: loop.publish_note, revision: loop.published_revision } : null,
  }));
  return { groups, recent };
}

export type LoopStart = {
  loopId: string | null;
  queued: { objective: CircuitObjective; jobId: string }[];
  refused: { objective: CircuitObjective; reason: string }[];
};

export async function startImprovementLoop(input: {
  circuit: string;
  group: LoopGroup;
  objectives: CircuitObjective[];
  labels: Partial<Record<CircuitObjective, string>>;
  userId: number;
  autoReview?: boolean;
  publish?: boolean;
}): Promise<LoopStart> {
  const autoReview = input.autoReview !== false;
  await ensureAgentPlatformSchema();
  await ensureCatalog();
  const base = circuitById(input.circuit);
  if (!base) throw new Error('unknownCircuit');
  // On a Rallycross layout, Improve Track Surface reads its dirt sections from the satellite map (dirtDetect.ts)
  const rallycross = input.objectives.includes('surface') && (await isRallycrossCircuit(base).catch(() => false));
  const allowed = objectivesFor(input.group);
  const objectives = [...new Set(input.objectives)].filter((o) => allowed.includes(o));
  if (!objectives.length) throw new Error('noObjectives');
  const loopId = randomUUID();
  const queued: LoopStart['queued'] = [];
  const refused: LoopStart['refused'] = [];
  for (const objective of objectives) {
    if (base.id !== FIRST_CIRCUIT_ID && ROAD_ATLANTA_ONLY.includes(objective)) {
      refused.push({ objective, reason: 'roadAtlantaOnly' });
      continue;
    }
    try {
      const job = await enqueueJob({
        agentId: 'circuit-supervisor',
        objective: `${input.labels[objective] ?? objective} · ${base.name}`.slice(0, 2000),
        circuit: base.id,
        payload: { pipeline: 'circuit', objective, loopId, autoReview, attempt: 1, ...(objective === 'surface' && rallycross ? { rallycross: true } : {}) },
        userId: input.userId,
      });
      queued.push({ objective, jobId: job.id });
    } catch (error) {
      refused.push({ objective, reason: error instanceof DuplicateJobError ? 'duplicate' : error instanceof Error ? error.message : 'failed' });
    }
  }
  if (!queued.length) return { loopId: null, queued, refused };
  await query(
    `INSERT INTO racingcoach."CircuitImprovementLoops" (id, circuit, grp, objectives, job_ids, publish) VALUES ($1, $2, $3, $4::text[], $5::uuid[], $6)`,
    [loopId, base.id, input.group, queued.map((q) => q.objective), queued.map((q) => q.jobId), input.publish === true]
  );
  return { loopId, queued, refused };
}

// A step the automatic reviewer runs again joins its loop
export async function addLoopJob(loopId: string, jobId: string): Promise<void> {
  await query(`UPDATE racingcoach."CircuitImprovementLoops" SET job_ids = array_append(job_ids, $2::uuid) WHERE id = $1`, [loopId, jobId]);
}
