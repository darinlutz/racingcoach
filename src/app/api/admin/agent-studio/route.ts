import { failure, json, notFound, studioAdmin } from '@/lib/agentStudio/routeHelpers';
import { overview } from '@/lib/agentStudio/service';

// Agent Studio's Overview (docs/agent-studio.md): executions, queue lanes, model use, local AI and alerts. Admins only.
export async function GET() {
  if (!(await studioAdmin())) return notFound();
  try {
    return json(await overview());
  } catch (error) {
    return failure(error, 'read the overview');
  }
}
