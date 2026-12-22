import { NextResponse } from 'next/server';
import { readJsonLimited } from '@/lib/requestBody';
import { MAX_LESSON_KEY } from '@/lib/visualCoaching/progressRules';
import { lessonFacts, setSaved, unsaveByKey } from '@/lib/visualCoaching/progressStore';
import { visualCoachingViewer } from '../guard';
import { lessonFromSource } from '../source';

// Saved Lessons (docs/visual-coaching.md, Phase 6). POST { source }: bookmark a lesson (rebuilt on the server first);
// DELETE ?key=: remove a bookmark by its lesson key, which works even when the lesson's laps are gone.
export async function POST(request: Request) {
  const ctx = await visualCoachingViewer();
  if (!ctx) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const body = await readJsonLimited(request, 2048).catch(() => null);
  const payload = await lessonFromSource(ctx, body?.source);
  if (payload instanceof NextResponse) return payload;
  try {
    const facts = await lessonFacts(ctx.user.id, payload);
    if (!facts || facts.key.length > MAX_LESSON_KEY) return NextResponse.json({ error: 'Bad lesson' }, { status: 400 });
    await setSaved(ctx.user.id, facts, true);
    return NextResponse.json({ ok: true, key: facts.key });
  } catch (error) {
    console.error('Visual Coaching save error:', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Failed to save the lesson' }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const ctx = await visualCoachingViewer();
  if (!ctx) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const key = new URL(request.url).searchParams.get('key');
  if (!key || key.length > MAX_LESSON_KEY) return NextResponse.json({ error: 'Bad lesson' }, { status: 400 });
  try {
    const ok = await unsaveByKey(ctx.user.id, key);
    return NextResponse.json({ ok }, { status: ok ? 200 : 404 });
  } catch (error) {
    console.error('Visual Coaching unsave error:', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Failed to remove the lesson' }, { status: 500 });
  }
}
