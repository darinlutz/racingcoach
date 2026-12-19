import { NextResponse } from 'next/server';
import { labAdmin, labBody, unavailable } from '@/lib/aiLab/routeHelpers';
import { DuplicateJobError, enqueueJob, listJobs } from '@/lib/agentPlatform/store';
import { isJobStatus } from '@/lib/agentPlatform/rules';
import { PILOT_GATE_REASONS } from '@/lib/agentPlatform/pilot';

export async function GET(request: Request) {
  const { denied } = await labAdmin();
  if (denied) return denied;
  const status = new URL(request.url).searchParams.get('status');
  try {
    const jobs = await listJobs({
      status: status === 'active' || status === 'history' || isJobStatus(status) ? status : undefined,
      limit: 100,
    });
    return NextResponse.json({ jobs });
  } catch (error) {
    return unavailable(error);
  }
}

export async function POST(request: Request) {
  const { user, denied } = await labAdmin();
  if (denied) return denied;
  const body = await labBody(request);
  if (body instanceof NextResponse) return body;
  const agentId = typeof body.agentId === 'string' ? body.agentId : '';
  const objective = typeof body.objective === 'string' ? body.objective : '';
  const circuit = typeof body.circuit === 'string' ? body.circuit : null;
  if (!agentId) return NextResponse.json({ error: 'agentId' }, { status: 400 });
  try {
    const job = await enqueueJob({
      agentId,
      objective,
      circuit,
      payload: body.payload && typeof body.payload === 'object' ? (body.payload as Record<string, unknown>) : {},
      userId: user.id,
    });
    return NextResponse.json({ job });
  } catch (error) {
    if (error instanceof DuplicateJobError) return NextResponse.json({ error: 'duplicate', existingId: error.existingId }, { status: 409 });
    if (error instanceof Error && (error.message === 'notFound' || error.message === 'disabled')) {
      return NextResponse.json({ error: error.message }, { status: error.message === 'notFound' ? 404 : 409 });
    }
    if (error instanceof Error && (PILOT_GATE_REASONS as readonly string[]).includes(error.message)) {
      return NextResponse.json({ error: error.message }, { status: 403 });
    }
    return unavailable(error);
  }
}
