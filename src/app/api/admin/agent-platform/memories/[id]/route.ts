import { NextResponse } from 'next/server';
import { labAdmin, labBody, unavailable } from '@/lib/aiLab/routeHelpers';
import { approveMemory, rejectMemory } from '@/lib/agentPlatform/store';

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { user, denied } = await labAdmin();
  if (denied) return denied;
  const { id } = await context.params;
  const body = await labBody(request);
  if (body instanceof NextResponse) return body;
  try {
    if (body.action === 'approve') {
      const memory = await approveMemory(id, user.id);
      return NextResponse.json({ memory });
    }
    if (body.action === 'reject') {
      await rejectMemory(id, user.id);
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ error: 'action' }, { status: 400 });
  } catch (error) {
    if (error instanceof Error && error.message === 'notFound') return NextResponse.json({ error: 'notFound' }, { status: 404 });
    return unavailable(error);
  }
}
