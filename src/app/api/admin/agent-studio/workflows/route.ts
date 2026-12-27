import { body, failure, json, notFound, studioAdmin } from '@/lib/agentStudio/routeHelpers';
import { HANDLER_SPECS } from '@/lib/agentStudio/handlerSpecs';
import { unimplementedHandlers } from '@/lib/agentStudio/handlers';
import { StudioError } from '@/lib/agentStudio/service';
import { createWorkflow, listWorkflows } from '@/lib/agentStudio/store';
import { WORKFLOW_TEMPLATES } from '@/lib/agentStudio/templates';
import { DEFAULT_LIMITS, EDGE_KINDS, NODE_KINDS, type GraphDefinition } from '@/lib/agentStudio/types';

// Workflows (GET: every workflow with the Graph Builder's palette: node kinds, edge kinds, handlers and templates;
// POST { key, name, description, template? }: a new workflow, its draft a template's graph or an empty one).
// Admins only.
export async function GET() {
  if (!(await studioAdmin())) return notFound();
  try {
    const missing = new Set(unimplementedHandlers());
    return json({
      workflows: await listWorkflows(),
      palette: {
        nodeKinds: NODE_KINDS,
        edgeKinds: EDGE_KINDS,
        handlers: HANDLER_SPECS.map((s) => ({ ...s, available: s.bound && !missing.has(s.id) })),
        templates: WORKFLOW_TEMPLATES.map((t) => ({ key: t.key, name: t.name, description: t.description })),
      },
    });
  } catch (error) {
    return failure(error, 'read the workflows');
  }
}

const KEY = /^[a-z0-9][a-z0-9-]{1,60}$/;

export async function POST(request: Request) {
  const admin = await studioAdmin();
  if (!admin) return notFound();
  try {
    const b = await body(request);
    const key = typeof b?.key === 'string' ? b.key.trim() : '';
    const name = typeof b?.name === 'string' ? b.name.trim() : '';
    if (!KEY.test(key) || !name) throw new StudioError('invalid', 'A key (lowercase letters, digits and dashes) and a name are needed');
    const template = typeof b?.template === 'string' ? WORKFLOW_TEMPLATES.find((t) => t.key === b.template) : undefined;
    const graph: GraphDefinition = template
      ? structuredClone(template.graph)
      : {
          schemaVersion: 1, input: {}, priority: 3, limits: { ...DEFAULT_LIMITS },
          nodes: [
            { id: 'start', kind: 'trigger', label: 'Start', position: { x: 0, y: 0 } },
            { id: 'done', kind: 'success', label: 'Done', position: { x: 0, y: 200 } },
          ],
          edges: [{ id: 'e1', source: 'start', target: 'done', on: 'next' }],
        };
    const id = await createWorkflow({ key, name, description: typeof b?.description === 'string' ? b.description : '', trigger: template?.trigger ?? 'Manual', graph }, admin.id).catch((error) => {
      if ((error as { code?: string }).code === '23505') throw new StudioError('duplicate', 'A workflow with that key exists', 409);
      throw error;
    });
    return json({ id }, 201);
  } catch (error) {
    return failure(error, 'create the workflow');
  }
}
