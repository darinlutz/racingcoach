import { body, failure, GRAPH_BODY_LIMIT, idParam, json, notFound, studioAdmin } from '@/lib/agentStudio/routeHelpers';
import { publishIssues, validateGraph } from '@/lib/agentStudio/graph';
import { StudioError } from '@/lib/agentStudio/service';
import { listWorkflowVersions, publishDraft, readWorkflow, restoreVersion, saveDraft } from '@/lib/agentStudio/store';
import type { GraphDefinition } from '@/lib/agentStudio/types';

// One workflow. GET: the draft, its problems and the published versions. PUT { graph, name?, description?,
// expectedUpdatedAt }: saves the draft (409 when someone saved since). POST { action: 'validate', graph } |
// { action: 'publish', note } | { action: 'restore', version }. Publishing freezes the draft as a new immutable
// version; executions run the version they started with. Admins only.

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await studioAdmin())) return notFound();
  const id = await idParam(params);
  if (!id) return notFound();
  try {
    const workflow = await readWorkflow(id);
    if (!workflow) return notFound();
    const versions = await listWorkflowVersions(id);
    return json({
      workflow,
      issues: publishIssues(workflow.draft),
      versions: versions.map((v) => ({ version: v.version, note: v.note, publishedAt: v.published_at.toISOString(), nodes: v.graph.nodes.length })),
    });
  } catch (error) {
    return failure(error, 'read the workflow');
  }
}

function graphOf(value: unknown): GraphDefinition {
  const graph = value as GraphDefinition;
  const shape = validateGraph(graph).filter((i) => i.code === 'shape' || i.code === 'size');
  if (shape.length) throw new StudioError('shape', shape[0].message);
  return graph;
}

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await studioAdmin())) return notFound();
  const id = await idParam(params);
  if (!id) return notFound();
  try {
    const b = await body(request, GRAPH_BODY_LIMIT);
    if (!b) throw new StudioError('invalid', 'Expected { graph, expectedUpdatedAt }');
    const graph = graphOf(b.graph);
    const updatedAt = await saveDraft(
      id,
      graph,
      { name: typeof b.name === 'string' && b.name.trim() ? b.name.trim() : undefined, description: typeof b.description === 'string' ? b.description : undefined },
      typeof b.expectedUpdatedAt === 'string' ? b.expectedUpdatedAt : null
    );
    if (!updatedAt) throw new StudioError('stale', 'Someone saved this draft since you opened it; reload it first', 409);
    return json({ updatedAt, issues: publishIssues(graph) });
  } catch (error) {
    return failure(error, 'save the draft');
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await studioAdmin();
  if (!admin) return notFound();
  const id = await idParam(params);
  if (!id) return notFound();
  try {
    const b = await body(request, GRAPH_BODY_LIMIT);
    if (b?.action === 'validate') return json({ issues: publishIssues(graphOf(b.graph)) });
    if (b?.action === 'publish') {
      const result = await publishDraft(id, typeof b.note === 'string' ? b.note : '', admin.id);
      if ('issues' in result) return json({ error: 'The draft has problems', issues: result.issues }, 422);
      return json(result);
    }
    if (b?.action === 'restore' && typeof b.version === 'number') {
      if (!(await restoreVersion(id, b.version))) return notFound();
      return json({ restored: b.version });
    }
    throw new StudioError('invalid', 'Unknown action');
  } catch (error) {
    return failure(error, 'update the workflow');
  }
}
