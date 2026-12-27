import { body, failure, json, notFound, studioAdmin } from '@/lib/agentStudio/routeHelpers';
import { updateAgent } from '@/lib/agentStudio/service';
import { listAgentVersions } from '@/lib/agentStudio/store';

// One agent: its configuration versions (GET) and a new version (PUT { config, note }). A version is immutable;
// executions keep the one they started with. Admins only.
const AGENT_ID = /^[a-z][a-z0-9-]{1,60}$/;

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await studioAdmin())) return notFound();
  const { id } = await params;
  if (!AGENT_ID.test(id)) return notFound();
  try {
    const versions = await listAgentVersions(id);
    return json({ versions });
  } catch (error) {
    return failure(error, 'read the agent versions');
  }
}

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await studioAdmin();
  if (!admin) return notFound();
  const { id } = await params;
  if (!AGENT_ID.test(id)) return notFound();
  try {
    const b = await body(request);
    if (!b || typeof b.config !== 'object' || b.config === null) return json({ error: 'Expected { config, note }' }, 400);
    return json({ agent: await updateAgent(admin, id, b.config, typeof b.note === 'string' ? b.note : '') });
  } catch (error) {
    return failure(error, 'save the agent');
  }
}
