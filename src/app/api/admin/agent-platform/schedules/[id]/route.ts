import { NextResponse } from 'next/server';
import { labAdmin, labBody, unavailable } from '@/lib/aiLab/routeHelpers';
import { deleteSchedule, saveSchedule } from '@/lib/agentPlatform/store';

export async function PUT(request: Request, context: { params: Promise<{ id: string }> }) {
  const { user, denied } = await labAdmin();
  if (denied) return denied;
  const { id } = await context.params;
  const body = await labBody(request);
  if (body instanceof NextResponse) return body;
  const numericId = Number(id);
  if (!Number.isInteger(numericId) || numericId < 1) return NextResponse.json({ error: 'notFound' }, { status: 404 });
  try {
    const schedule = await saveSchedule(
      numericId,
      {
        enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
        cron: typeof body.cron === 'string' ? body.cron : undefined,
      },
      user.id
    );
    return NextResponse.json({ schedule });
  } catch (error) {
    if (error instanceof Error && error.message === 'notFound') return NextResponse.json({ error: 'notFound' }, { status: 404 });
    if (error instanceof Error && error.message === 'cron') return NextResponse.json({ error: 'cron' }, { status: 400 });
    return unavailable(error);
  }
}

export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { user, denied } = await labAdmin();
  if (denied) return denied;
  const { id } = await context.params;
  const numericId = Number(id);
  if (!Number.isInteger(numericId) || numericId < 1) return NextResponse.json({ error: 'notFound' }, { status: 404 });
  try {
    await deleteSchedule(numericId, user.id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof Error && error.message === 'notFound') return NextResponse.json({ error: 'notFound' }, { status: 404 });
    return unavailable(error);
  }
}
