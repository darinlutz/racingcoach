import { NextResponse } from 'next/server';
import { readJsonLimited } from '@/lib/requestBody';
import { deletePractice, evaluateActivePractice, listPractice, stopPractice } from '@/lib/visualCoaching/progressStore';
import { visualCoachingViewer } from '../../guard';

type Params = { params: Promise<{ id: string }> };

const idOf = async (params: Params['params']) => {
  const n = Number((await params).id);
  return Number.isInteger(n) && n > 0 ? n : null;
};

// One practice exercise of the signed-in Admin's (docs/visual-coaching.md, Phase 6). POST { action: 'evaluate' }
// measures it again from the laps driven since it started; { action: 'stop' } ends it. DELETE removes it.
export async function POST(request: Request, { params }: Params) {
  const ctx = await visualCoachingViewer();
  if (!ctx) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const id = await idOf(params);
  const body = await readJsonLimited(request, 256).catch(() => null);
  if (!id) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  try {
    if (body?.action === 'stop') {
      const ok = await stopPractice(ctx.user.id, id);
      return NextResponse.json({ ok }, { status: ok ? 200 : 404 });
    }
    if (body?.action !== 'evaluate') return NextResponse.json({ error: 'Bad action' }, { status: 400 });
    await evaluateActivePractice(ctx.viewer, id);
    const [practice] = await listPractice(ctx.user.id, { id });
    return practice ? NextResponse.json({ practice }) : NextResponse.json({ error: 'Not found' }, { status: 404 });
  } catch (error) {
    console.error('Visual Coaching practice error:', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Failed to update the practice' }, { status: 500 });
  }
}

export async function DELETE(_request: Request, { params }: Params) {
  const ctx = await visualCoachingViewer();
  if (!ctx) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const id = await idOf(params);
  if (!id) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  try {
    const ok = await deletePractice(ctx.user.id, id);
    return NextResponse.json({ ok }, { status: ok ? 200 : 404 });
  } catch (error) {
    console.error('Visual Coaching practice delete error:', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Failed to delete the practice' }, { status: 500 });
  }
}
