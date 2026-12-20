import { NextResponse } from 'next/server';
import { labAdmin, labBody, unavailable } from '@/lib/aiLab/routeHelpers';
import { decideJob, getCheckpoint, getJob, listArtifacts, listEvents, pauseJob, requestCancel, resumeJob, retryJob } from '@/lib/agentPlatform/store';

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { denied } = await labAdmin();
  if (denied) return denied;
  const { id } = await context.params;
  try {
    const job = await getJob(id);
    if (!job) return NextResponse.json({ error: 'notFound' }, { status: 404 });
    const [events, checkpoint, artifacts] = await Promise.all([listEvents(id), getCheckpoint(id), listArtifacts(id)]);
    return NextResponse.json({ job, events, checkpoint, artifacts });
  } catch (error) {
    return unavailable(error);
  }
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { user, denied } = await labAdmin();
  if (denied) return denied;
  const { id } = await context.params;
  const body = await labBody(request);
  if (body instanceof NextResponse) return body;
  const action = typeof body.action === 'string' ? body.action : '';
  try {
    if (action === 'cancel') return NextResponse.json({ job: await requestCancel(id, user.id) });
    if (action === 'pause') return NextResponse.json({ job: await pauseJob(id, user.id) });
    if (action === 'resume') return NextResponse.json({ job: await resumeJob(id, user.id) });
    if (action === 'retry') return NextResponse.json({ job: await retryJob(id, user.id) });
    if (action === 'approve') return NextResponse.json({ job: await decideJob(id, user.id, 'approve') });
    if (action === 'reject') return NextResponse.json({ job: await decideJob(id, user.id, 'reject') });
    return NextResponse.json({ error: 'unknownAction' }, { status: 400 });
  } catch (error) {
    if (action === 'approve' && error instanceof Error && /^(Landscape settings|Legacy Blender|Track Studio changed|Terrain detail|No additional trees|Road Atlanta|Geometry check|No suitable|No further)/.test(error.message)) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    if (error instanceof Error && (error.message === 'notFound' || error.message === 'badStatus')) {
      return NextResponse.json({ error: error.message }, { status: error.message === 'notFound' ? 404 : 409 });
    }
    return unavailable(error);
  }
}
