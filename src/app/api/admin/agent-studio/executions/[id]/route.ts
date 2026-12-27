import { body, failure, json, notFound, studioAdmin, uuidParam } from '@/lib/agentStudio/routeHelpers';
import { cancel, decide, retry, StudioError } from '@/lib/agentStudio/service';
import { readEvents, readExecution, readNodeRuns } from '@/lib/agentStudio/store';

// One execution. GET: its frozen graph, run state, result, every node attempt and the event log (Execution History's
// replay reads only these: nothing runs again). POST { action: 'cancel' } | { action: 'retry', nodeId } |
// { action: 'approve' | 'reject', nodeId, note? }. Admins only.

const NODE_ID = /^[A-Za-z][A-Za-z0-9_-]{0,40}$/;

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await studioAdmin())) return notFound();
  const id = await uuidParam(params);
  if (!id) return notFound();
  try {
    const execution = await readExecution(id);
    if (!execution) return notFound();
    const [runs, events] = await Promise.all([readNodeRuns(id), readEvents(id, 0, 2000)]);
    return json({
      execution,
      nodeRuns: runs.map((r) => ({
        id: Number(r.id), nodeId: r.node_id, nodeKind: r.node_kind, handler: r.handler, agentId: r.agent_id, agentVersion: r.agent_version,
        iteration: r.iteration, attempt: r.attempt, status: r.status, outcome: r.outcome, model: r.model, provider: r.provider, target: r.target,
        inputSummary: r.input_summary, output: r.output, validation: r.validation, error: r.error, inputTokens: r.input_tokens,
        outputTokens: r.output_tokens, costUsd: r.cost_usd, latencyMs: r.latency_ms, startedAt: r.started_at.toISOString(),
        finishedAt: r.finished_at?.toISOString() ?? null,
      })),
      events,
    });
  } catch (error) {
    return failure(error, 'read the execution');
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await studioAdmin();
  if (!admin) return notFound();
  const id = await uuidParam(params);
  if (!id) return notFound();
  try {
    const b = await body(request);
    const nodeId = typeof b?.nodeId === 'string' && NODE_ID.test(b.nodeId) ? b.nodeId : null;
    switch (b?.action) {
      case 'cancel':
        await cancel(id);
        break;
      case 'retry':
        if (!nodeId) throw new StudioError('invalid', 'Expected a nodeId');
        await retry(id, nodeId);
        break;
      case 'approve':
      case 'reject':
        if (!nodeId) throw new StudioError('invalid', 'Expected a nodeId');
        await decide(admin, id, nodeId, b.action === 'approve', typeof b.note === 'string' ? b.note : '');
        break;
      default:
        throw new StudioError('invalid', 'Unknown action');
    }
    return json({ ok: true });
  } catch (error) {
    return failure(error, 'change the execution');
  }
}
