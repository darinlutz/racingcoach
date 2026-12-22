import { NextResponse } from 'next/server';
import { readJsonLimited } from '@/lib/requestBody';
import { MAX_LESSON_KEY } from '@/lib/visualCoaching/progressRules';
import { assignPractice, lessonFacts, PracticeError } from '@/lib/visualCoaching/progressStore';
import { visualCoachingViewer } from '../guard';
import { lessonFromSource } from '../source';

// Start a lesson's practice exercise (docs/visual-coaching.md, Phase 6). POST { source }: the lesson is rebuilt on the
// server, its practice's measured value taken from the lesson's own evidence and a baseline measured from the
// driver's clean laps up to now. 409 notMeasurable (the lesson's value can't be measured), noBaseline (no lap
// measures it) or active (already practicing it). No AI call.
export async function POST(request: Request) {
  const ctx = await visualCoachingViewer();
  if (!ctx) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const body = await readJsonLimited(request, 2048).catch(() => null);
  const payload = await lessonFromSource(ctx, body?.source);
  if (payload instanceof NextResponse) return payload;
  try {
    const facts = await lessonFacts(ctx.user.id, payload);
    if (!facts || facts.key.length > MAX_LESSON_KEY) return NextResponse.json({ error: 'Bad lesson' }, { status: 400 });
    const practice = await assignPractice(ctx.viewer, payload, facts);
    return NextResponse.json({ practice }, { status: 201 });
  } catch (error) {
    if (error instanceof PracticeError) return NextResponse.json({ error: error.reason, reason: error.reason }, { status: 409 });
    console.error('Visual Coaching practice error:', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Failed to start the practice' }, { status: 500 });
  }
}
