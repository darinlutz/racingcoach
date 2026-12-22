import { NextResponse } from 'next/server';
import { bad, labAdmin, labBody, unavailable } from '@/lib/aiLab/routeHelpers';
import { circuitLoopStats, LOOP_GROUPS, listFactoryCircuits, startImprovementLoop, type LoopGroup } from '@/lib/agentPlatform/circuitLoops';
import { isCircuitObjective, type CircuitObjective } from '@/lib/agentPlatform/sceneOps';

const MAX_CIRCUITS = 50;

// GET ?type=<Track Type>: that type's circuits (and every type there is). GET ?id=<circuit>: its improvement loops.
export async function GET(request: Request) {
  const { denied } = await labAdmin();
  if (denied) return denied;
  const params = new URL(request.url).searchParams;
  try {
    const id = params.get('id');
    if (id) return NextResponse.json(await circuitLoopStats(id.slice(0, 80)));
    const { categories, circuits } = await listFactoryCircuits();
    const type = params.get('type');
    return NextResponse.json({ categories, circuits: type ? circuits.filter((c) => c.category === type) : circuits });
  } catch (error) {
    return unavailable(error);
  }
}

// POST { circuits (or circuit), group, objectives, labels, autoReview, publish }: for each circuit, queue one job per
// checked objective as one improvement loop, reviewed automatically unless autoReview is false, and validated and
// published by the Circuit Publisher once it has finished when publish is true.
export async function POST(request: Request) {
  const { user, denied } = await labAdmin();
  if (denied) return denied;
  const body = await labBody(request);
  if (body instanceof NextResponse) return body;
  const circuits = [...new Set((Array.isArray(body.circuits) ? body.circuits : [body.circuit])
    .filter((value): value is string => typeof value === 'string' && value.length > 0)
    .map((value) => value.slice(0, 80)))].slice(0, MAX_CIRCUITS);
  const group = (LOOP_GROUPS as readonly unknown[]).includes(body.group) ? (body.group as LoopGroup) : null;
  const objectives = Array.isArray(body.objectives) ? body.objectives.filter(isCircuitObjective).slice(0, 20) : [];
  const labels: Partial<Record<CircuitObjective, string>> = {};
  if (body.labels && typeof body.labels === 'object') {
    for (const [key, value] of Object.entries(body.labels as Record<string, unknown>)) {
      if (isCircuitObjective(key) && typeof value === 'string') labels[key] = value.slice(0, 200);
    }
  }
  if (!circuits.length || !group || !objectives.length) return bad('objectives');
  try {
    const loops = [];
    for (const circuit of circuits) {
      try {
        loops.push({ circuit, ...(await startImprovementLoop({ circuit, group, objectives, labels, userId: user.id, autoReview: body.autoReview !== false, publish: body.publish === true })) });
      } catch (error) {
        if (!(error instanceof Error && (error.message === 'unknownCircuit' || error.message === 'noObjectives'))) throw error;
        loops.push({ circuit, loopId: null, queued: [], refused: objectives.map((objective) => ({ objective, reason: error.message })) });
      }
    }
    return NextResponse.json({ loops });
  } catch (error) {
    return unavailable(error);
  }
}
