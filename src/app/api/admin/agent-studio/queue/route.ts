import { body, failure, json, notFound, studioAdmin } from '@/lib/agentStudio/routeHelpers';
import { cancelTask, readQueue, requeueDead, workerState } from '@/lib/agentStudio/queue';
import { StudioError } from '@/lib/agentStudio/service';

// The Task Queue: lanes, waiting, running and dead-lettered tasks (GET), and POST { action: 'cancel' | 'requeue',
// taskId } (cancel a waiting task; try a dead-lettered execution again from its checkpoint). Admins only.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET() {
  if (!(await studioAdmin())) return notFound();
  try {
    return json({ ...(await readQueue()), worker: workerState() });
  } catch (error) {
    return failure(error, 'read the queue');
  }
}

export async function POST(request: Request) {
  if (!(await studioAdmin())) return notFound();
  try {
    const b = await body(request);
    const taskId = typeof b?.taskId === 'string' && UUID.test(b.taskId) ? b.taskId : null;
    if (!taskId) throw new StudioError('invalid', 'Expected a taskId');
    if (b?.action === 'cancel') {
      if (!(await cancelTask(taskId))) throw new StudioError('notQueued', 'That task isn’t waiting', 409);
    } else if (b?.action === 'requeue') {
      if (!(await requeueDead(taskId))) throw new StudioError('notDead', 'That task isn’t in the dead letter queue', 409);
    } else throw new StudioError('invalid', 'Unknown action');
    return json({ ok: true });
  } catch (error) {
    return failure(error, 'change the queue');
  }
}
