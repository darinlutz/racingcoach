import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { query } from '@/lib/db';
import { runExecutionStep } from './engine';
import { DEFAULT_LANE_SLOTS, LANE_BACKLOG, LANE_ORDER, LEASE_MS, laneSlots, retryDelayMs } from './queueRules';
import { appendEvent, ensureAgentStudio, saveRun } from './store';
import { laneOf, type Lane, type Priority } from './types';

// Agent Studio's durable priority queue (docs/agent-studio.md, Task queue): PostgreSQL, no Redis. One task is one step
// of an execution; workers claim with FOR UPDATE SKIP LOCKED, so several servers never take the same task, and hold
// a lease they renew while the step runs, so a server that stops leaves its task to be claimed again (the engine
// resumes from the checkpoint). Lanes have their own slots, so P0/P1 work never waits behind P4 work. A dedupe key
// keeps one active task per execution; an execution's idempotency key (store.ts) keeps duplicate events from
// starting anything twice.

export class QueueFullError extends Error {}

const WORKER_ID = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
const running: Record<Lane, number> = { live: 0, interactive: 0, background: 0 };
let timer: ReturnType<typeof setInterval> | null = null;
let ticking = false;

export async function enqueueExecution(executionId: string, priority: Priority, options: { delayMs?: number; deadline?: Date | null } = {}): Promise<void> {
  await ensureAgentStudio();
  const lane = laneOf(priority);
  const [{ n }] = await query<{ n: number }>(`SELECT count(*)::int AS n FROM racingcoach."AgentStudioTasks" WHERE status = 'queued' AND lane = $1`, [lane]);
  if (n >= LANE_BACKLOG[lane]) throw new QueueFullError(`The ${lane} lane has ${n} tasks waiting`);
  await query(
    `INSERT INTO racingcoach."AgentStudioTasks" (id, execution_id, priority, lane, status, run_after, deadline, dedupe_key)
     VALUES ($1, $2, $3, $4, 'queued', now() + make_interval(secs => $5), $6, $7)
     ON CONFLICT (dedupe_key) WHERE status IN ('queued','running') DO NOTHING`,
    [randomUUID(), executionId, priority, lane, (options.delayMs ?? 0) / 1000, options.deadline ?? null, `exec:${executionId}`]
  );
  startAgentStudioWorker();
  if (!options.delayMs) void tick();
}

type Task = { id: string; execution_id: string; priority: number; lane: Lane; attempts: number; max_attempts: number; deadline: Date | null };

async function claim(lane: Lane): Promise<Task | null> {
  const rows = await query<Task>(
    `UPDATE racingcoach."AgentStudioTasks" t
     SET status = 'running', attempts = attempts + 1, lease_until = now() + make_interval(secs => $3), claimed_by = $2, updated_at = now()
     WHERE id = (
       SELECT id FROM racingcoach."AgentStudioTasks"
       WHERE status = 'queued' AND lane = $1 AND run_after <= now()
       ORDER BY priority, run_after, created_at
       FOR UPDATE SKIP LOCKED LIMIT 1
     )
     RETURNING id, execution_id, priority, lane, attempts, max_attempts, deadline`,
    [lane, WORKER_ID, LEASE_MS / 1000]
  );
  return rows[0] ?? null;
}

async function finishTask(id: string, status: 'done' | 'failed' | 'dead' | 'canceled', error: string | null = null) {
  await query(`UPDATE racingcoach."AgentStudioTasks" SET status = $2, last_error = $3, lease_until = NULL, updated_at = now() WHERE id = $1`, [id, status, error]);
}

async function runTask(task: Task) {
  const renew = setInterval(() => {
    query(`UPDATE racingcoach."AgentStudioTasks" SET lease_until = now() + make_interval(secs => $2) WHERE id = $1 AND status = 'running'`, [task.id, LEASE_MS / 1000]).catch(() => {});
  }, LEASE_MS / 3);
  try {
    if (task.deadline && task.deadline.getTime() < Date.now()) {
      await finishTask(task.id, 'dead', 'Deadline passed before it ran');
      await saveRun(task.execution_id, { status: 'failed', error: 'Its deadline passed in the queue', finished: true });
      await appendEvent(task.execution_id, 'execution.failed', null, { stopReason: 'deadline' });
      return;
    }
    const step = await runExecutionStep(task.execution_id);
    await finishTask(task.id, 'done');
    if (step.kind === 'wait') await enqueueExecution(task.execution_id, task.priority as Priority, { delayMs: step.ms });
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 500) : 'Failed';
    console.error(`Agent Studio step of ${task.execution_id} failed:`, error);
    if (task.attempts >= task.max_attempts) {
      // Dead letter: kept for the Task Queue tab, the execution failed with the reason
      await finishTask(task.id, 'dead', message);
      await saveRun(task.execution_id, { status: 'failed', error: `Gave up after ${task.attempts} attempts: ${message}`, finished: true }).catch(() => {});
      await appendEvent(task.execution_id, 'execution.failed', null, { stopReason: 'deadLetter', error: message }).catch(() => {});
    } else {
      await query(
        `UPDATE racingcoach."AgentStudioTasks" SET status = 'queued', last_error = $2, lease_until = NULL,
           run_after = now() + make_interval(secs => $3), updated_at = now() WHERE id = $1`,
        [task.id, message, retryDelayMs(task.attempts) / 1000]
      );
    }
  } finally {
    clearInterval(renew);
  }
}

// Tasks whose server stopped holding them are claimable again (the engine resumes from the checkpoint), and
// executions whose approval was decided while no step was running
async function recover() {
  await query(
    `UPDATE racingcoach."AgentStudioTasks" SET status = 'queued', run_after = now(), lease_until = NULL, last_error = 'Lease expired: resumed', updated_at = now()
     WHERE status = 'running' AND lease_until < now()`
  );
  const decided = await query<{ id: string; priority: number }>(
    `SELECT DISTINCT e.id, e.priority FROM racingcoach."AgentStudioExecutions" e
     JOIN racingcoach."AgentStudioApprovals" a ON a.execution_id = e.id
     WHERE e.status = 'awaitingApproval' AND a.status IN ('approved','rejected')
       AND e.run_state->'nodes'->a.node_id->>'status' = 'awaitingApproval'
       AND NOT EXISTS (SELECT 1 FROM racingcoach."AgentStudioTasks" t WHERE t.execution_id = e.id AND t.status IN ('queued','running'))`
  );
  for (const e of decided) await enqueueExecution(e.id, e.priority as Priority).catch(() => {});
}

let lastRecover = 0;

export async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    await ensureAgentStudio();
    if (Date.now() - lastRecover > 15_000) {
      lastRecover = Date.now();
      await recover();
    }
    for (const lane of LANE_ORDER) {
      while (laneSlots(DEFAULT_LANE_SLOTS, running).includes(lane)) {
        const task = await claim(lane);
        if (!task) break;
        running[lane] += 1;
        void runTask(task).finally(() => {
          running[lane] -= 1;
          void tick();
        });
      }
    }
  } catch (error) {
    console.error('Agent Studio queue tick failed:', error);
  } finally {
    ticking = false;
  }
}

// Started from instrumentation.ts on the live server, and on first use anywhere else (an Admin starting a run on a
// development server); one interval per process
export function startAgentStudioWorker(): void {
  if (timer) return;
  timer = setInterval(() => void tick(), 1000);
  timer.unref?.();
}

// Executions and their records are kept 90 days (lap retention's longest), Testing Lab runs 30, finished tasks 7;
// pending approvals of executions that are gone go with them (cascade)
export async function purgeAgentStudio(): Promise<number> {
  await ensureAgentStudio();
  const gone = await query(
    `DELETE FROM racingcoach."AgentStudioExecutions"
     WHERE status IN ('completed','failed','canceled')
       AND created_at < now() - CASE WHEN mode = 'production' THEN interval '90 days' ELSE interval '30 days' END
     RETURNING id`
  );
  await query(`DELETE FROM racingcoach."AgentStudioTasks" WHERE status IN ('done','failed','canceled','dead') AND updated_at < now() - interval '7 days'`);
  await query(`DELETE FROM racingcoach."AgentStudioBenchmarkRuns" WHERE created_at < now() - interval '1 year'`);
  return gone.length;
}

// On the live server (instrumentation.ts, behind backgroundJobsEnabled): the worker, which also resumes executions a
// stopped server left, and a daily retention sweep
export function startAgentStudioJobs(): void {
  startAgentStudioWorker();
  const purge = () => purgeAgentStudio().catch((error) => console.error('Agent Studio retention sweep failed:', error));
  setTimeout(purge, 5 * 60_000).unref?.();
  setInterval(purge, 24 * 60 * 60_000).unref?.();
}

export const workerState = () => ({ workerId: WORKER_ID, running: { ...running }, slots: DEFAULT_LANE_SLOTS, started: timer !== null });

export type QueueSnapshot = {
  lanes: Record<Lane, { queued: number; running: number; dead: number; oldestQueuedSeconds: number | null }>;
  tasks: { id: string; executionId: string; workflowName: string; priority: number; lane: Lane; status: string; attempts: number; maxAttempts: number; runAfter: string; leaseUntil: string | null; claimedBy: string | null; lastError: string | null; createdAt: string; position: number | null }[];
};

export async function readQueue(): Promise<QueueSnapshot> {
  await ensureAgentStudio();
  const rows = await query<{ id: string; execution_id: string; workflow_name: string; priority: number; lane: Lane; status: string; attempts: number; max_attempts: number; run_after: Date; lease_until: Date | null; claimed_by: string | null; last_error: string | null; created_at: Date }>(
    `SELECT t.id, t.execution_id, w.name AS workflow_name, t.priority, t.lane, t.status, t.attempts, t.max_attempts, t.run_after, t.lease_until, t.claimed_by, t.last_error, t.created_at
     FROM racingcoach."AgentStudioTasks" t
     JOIN racingcoach."AgentStudioExecutions" e ON e.id = t.execution_id
     JOIN racingcoach."AgentStudioWorkflows" w ON w.id = e.workflow_id
     WHERE t.status IN ('queued','running') OR t.updated_at > now() - interval '24 hours'
     ORDER BY CASE t.status WHEN 'running' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END, t.priority, t.run_after, t.created_at
     LIMIT 200`
  );
  const lanes = Object.fromEntries(LANE_ORDER.map((l) => [l, { queued: 0, running: 0, dead: 0, oldestQueuedSeconds: null as number | null }])) as QueueSnapshot['lanes'];
  const positions: Record<Lane, number> = { live: 0, interactive: 0, background: 0 };
  const tasks = rows.map((r) => {
    const lane = lanes[r.lane];
    if (r.status === 'queued') {
      lane.queued += 1;
      const age = (Date.now() - r.created_at.getTime()) / 1000;
      lane.oldestQueuedSeconds = Math.max(lane.oldestQueuedSeconds ?? 0, Math.round(age));
    }
    if (r.status === 'running') lane.running += 1;
    if (r.status === 'dead') lane.dead += 1;
    return {
      id: r.id, executionId: r.execution_id, workflowName: r.workflow_name, priority: r.priority, lane: r.lane, status: r.status, attempts: r.attempts,
      maxAttempts: r.max_attempts, runAfter: r.run_after.toISOString(), leaseUntil: r.lease_until?.toISOString() ?? null, claimedBy: r.claimed_by,
      lastError: r.last_error, createdAt: r.created_at.toISOString(), position: r.status === 'queued' ? ++positions[r.lane] : null,
    };
  });
  return { lanes, tasks };
}

export async function cancelTask(id: string): Promise<boolean> {
  const rows = await query(`UPDATE racingcoach."AgentStudioTasks" SET status = 'canceled', updated_at = now() WHERE id = $1 AND status = 'queued' RETURNING id`, [id]);
  return rows.length > 0;
}

// A dead-lettered task's execution, tried again from its checkpoint
export async function requeueDead(id: string): Promise<boolean> {
  const rows = await query<{ execution_id: string; priority: number }>(
    `SELECT execution_id, priority FROM racingcoach."AgentStudioTasks" WHERE id = $1 AND status = 'dead'`,
    [id]
  );
  if (!rows[0]) return false;
  await query(`UPDATE racingcoach."AgentStudioExecutions" SET status = 'running', finished_at = NULL, error = NULL WHERE id = $1 AND status = 'failed'`, [rows[0].execution_id]);
  await enqueueExecution(rows[0].execution_id, rows[0].priority as Priority);
  return true;
}
