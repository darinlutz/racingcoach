import { NextResponse } from 'next/server';
import { readJsonLimited } from '@/lib/requestBody';
import { lessonKeyOf, MAX_LESSON_KEY } from '@/lib/visualCoaching/progressRules';
import { driverLevel, evaluateActivePractice, lessonFacts, listPractice, listProgress, recordPositionByKey, recordProgress } from '@/lib/visualCoaching/progressStore';
import type { LessonSource } from '@/lib/visualCoaching/payload';
import { cleanCar, cleanTrackKey, visualCoachingViewer } from '../guard';
import { lessonFromSource } from '../source';

// My Progress (docs/visual-coaching.md, Phase 6). GET: the signed-in Admin's lesson progress and bookmarks (at a track
// and car, or all), their practice exercises (active ones measured again from the laps driven since), and the teaching
// level their Driver Rating gives (read only). POST { source, event: 'open' | 'position', positionMs }: a lesson opened
// (rebuilt on the server first, so only a real lesson is recorded) or played to a position (an opened lesson only).
export async function GET(request: Request) {
  const ctx = await visualCoachingViewer();
  if (!ctx) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const url = new URL(request.url);
  const trackParam = url.searchParams.get('track');
  const trackKey = trackParam ? cleanTrackKey(trackParam, '') || undefined : undefined;
  const car = cleanCar(url.searchParams.get('car')) ?? undefined;
  try {
    const evaluate = url.searchParams.get('evaluate') !== '0';
    if (evaluate) await evaluateActivePractice(ctx.viewer);
    const [progress, practice, level] = await Promise.all([listProgress(ctx.user.id, { trackKey, car }), listPractice(ctx.user.id), driverLevel(ctx.viewer)]);
    return NextResponse.json({ progress, practice, level }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('Visual Coaching progress error:', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Failed to read progress' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const ctx = await visualCoachingViewer();
  if (!ctx) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const body = await readJsonLimited(request, 2048).catch(() => null);
  const event = body?.event;
  const positionMs = typeof body?.positionMs === 'number' && Number.isFinite(body.positionMs) ? body.positionMs : 0;
  if (event !== 'open' && event !== 'position') return NextResponse.json({ error: 'Bad event' }, { status: 400 });
  try {
    if (event === 'position') {
      const source = body?.source as LessonSource | undefined;
      const shapeOk = source && (source.kind === 'generated' ? Number.isInteger(source.id) : source.kind === 'template' && typeof source.trackKey === 'string' && typeof source.car === 'string');
      if (!shapeOk) return NextResponse.json({ error: 'Bad lesson' }, { status: 400 });
      const key = lessonKeyOf(source);
      if (key.length > MAX_LESSON_KEY) return NextResponse.json({ error: 'Bad lesson' }, { status: 400 });
      const ok = await recordPositionByKey(ctx.user.id, key, positionMs);
      return NextResponse.json({ ok }, { status: ok ? 200 : 404 });
    }
    const payload = await lessonFromSource(ctx, body?.source);
    if (payload instanceof NextResponse) return payload;
    const facts = await lessonFacts(ctx.user.id, payload);
    if (!facts || facts.key.length > MAX_LESSON_KEY) return NextResponse.json({ error: 'Bad lesson' }, { status: 400 });
    await recordProgress(ctx.user.id, facts, 'open', positionMs);
    return NextResponse.json({ ok: true, key: facts.key });
  } catch (error) {
    console.error('Visual Coaching progress error:', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Failed to save progress' }, { status: 500 });
  }
}
