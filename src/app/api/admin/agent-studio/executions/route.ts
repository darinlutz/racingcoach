import { body, failure, json, notFound, studioAdmin } from '@/lib/agentStudio/routeHelpers';
import { startExecution, StudioError } from '@/lib/agentStudio/service';
import { listApprovals, listExecutions, type ExecutionMode } from '@/lib/agentStudio/store';
import { EXECUTION_STATUSES } from '@/lib/agentStudio/types';

// Executions. GET ?status=&workflowId=&mode=&active=1: the latest, with the approvals waiting. POST { workflowId,
// mode: production|test|dryRun, useDraft?, input?, idempotencyKey?, priority? }: starts one for the signed-in Admin's
// own account (never another driver's). Admins only.

const MODES: ExecutionMode[] = ['production', 'test', 'dryRun'];

export async function GET(request: Request) {
  if (!(await studioAdmin())) return notFound();
  try {
    const url = new URL(request.url);
    const status = url.searchParams.get('status');
    const mode = url.searchParams.get('mode');
    const workflowId = Number(url.searchParams.get('workflowId'));
    const executions = await listExecutions({
      status: status && (EXECUTION_STATUSES as readonly string[]).includes(status) ? status : undefined,
      mode: mode && (MODES as string[]).includes(mode) ? mode : undefined,
      workflowId: Number.isInteger(workflowId) && workflowId > 0 ? workflowId : undefined,
      active: url.searchParams.get('active') === '1',
      limit: Math.min(Number(url.searchParams.get('limit')) || 50, 200),
    });
    const approvals = await listApprovals(true);
    return json({
      executions,
      approvals: approvals.map((a) => ({ id: a.id, executionId: a.execution_id, nodeId: a.node_id, prompt: a.prompt, workflow: a.workflow_name, createdAt: a.created_at.toISOString() })),
    });
  } catch (error) {
    return failure(error, 'read the executions');
  }
}

export async function POST(request: Request) {
  const admin = await studioAdmin();
  if (!admin) return notFound();
  try {
    const b = await body(request);
    const workflowId = Number(b?.workflowId);
    const mode = b?.mode as ExecutionMode;
    if (!Number.isInteger(workflowId) || !MODES.includes(mode)) throw new StudioError('invalid', 'Expected { workflowId, mode }');
    const result = await startExecution(admin, {
      workflowId, mode, useDraft: b?.useDraft === true, input: b?.input,
      idempotencyKey: typeof b?.idempotencyKey === 'string' ? b.idempotencyKey : null,
      priority: typeof b?.priority === 'number' ? b.priority : undefined,
    });
    return json(result, result.created ? 201 : 200);
  } catch (error) {
    return failure(error, 'start the execution');
  }
}
