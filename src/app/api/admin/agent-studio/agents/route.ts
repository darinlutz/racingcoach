import { AI_MODELS } from '@/lib/aiModelList';
import { failure, json, notFound, studioAdmin } from '@/lib/agentStudio/routeHelpers';
import { localStatus, registry } from '@/lib/agentStudio/service';
import { CONFIG_BOUNDS } from '@/lib/agentStudio/agentConfig';
import { DEPARTMENTS, DEPARTMENT_LABELS } from '@/lib/agentStudio/types';

// The Agent Registry: every registered agent with its current configuration version and 30 days of measured runs,
// the models it may be given (AI Model Control's, plus the local models the servers report). Admins only.
export async function GET() {
  if (!(await studioAdmin())) return notFound();
  try {
    const local = await localStatus();
    return json({
      agents: await registry(),
      models: AI_MODELS,
      localModels: [...new Set(local.servers.flatMap((s) => s.installedModels))],
      departments: DEPARTMENTS.map((d) => ({ id: d, label: DEPARTMENT_LABELS[d] })),
      bounds: CONFIG_BOUNDS,
    });
  } catch (error) {
    return failure(error, 'read the agents');
  }
}
