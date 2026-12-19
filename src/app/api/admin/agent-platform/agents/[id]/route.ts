import { NextResponse } from 'next/server';
import { labAdmin, labBody, unavailable } from '@/lib/aiLab/routeHelpers';
import { getAgent, saveAgent } from '@/lib/agentPlatform/store';

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { denied } = await labAdmin();
  if (denied) return denied;
  const { id } = await context.params;
  try {
    const agent = await getAgent(id);
    if (!agent) return NextResponse.json({ error: 'notFound' }, { status: 404 });
    return NextResponse.json({ agent });
  } catch (error) {
    return unavailable(error);
  }
}

export async function PUT(request: Request, context: { params: Promise<{ id: string }> }) {
  const { user, denied } = await labAdmin();
  if (denied) return denied;
  const { id } = await context.params;
  const body = await labBody(request);
  if (body instanceof NextResponse) return body;
  try {
    const agent = await saveAgent(id, body, user.id);
    return NextResponse.json({ agent });
  } catch (error) {
    if (error instanceof Error && error.message === 'notFound') return NextResponse.json({ error: 'notFound' }, { status: 404 });
    return unavailable(error);
  }
}
