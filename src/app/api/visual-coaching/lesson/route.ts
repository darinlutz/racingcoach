import { NextResponse } from 'next/server';
import { LESSON_TEMPLATES, type LessonTemplate } from '@/lib/visualCoaching/lessonSchema';
import { buildLesson, DEFAULT_TRACK_KEY, LessonNotAvailableError } from '@/lib/visualCoaching/lessonSource';
import { cleanCar, cleanTrackKey, visualCoachingViewer } from '../guard';

// One Visual Coaching lesson (docs/visual-coaching.md): its definition, evidence and the two laps' segments of the
// focus area ?area= (its index in Track Data's order) of ?track=, for ?car= and optionally ?lap= (one of the
// signed-in Admin's own clean laps; their fastest with track positions otherwise), as ?template= (one of
// LESSON_TEMPLATES; the corner's recommended one otherwise)
export async function GET(request: Request) {
  const ctx = await visualCoachingViewer();
  if (!ctx) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const url = new URL(request.url);
  const areaIndex = Number(url.searchParams.get('area'));
  const lapParam = url.searchParams.get('lap');
  const lapId = lapParam && /^\d{1,12}$/.test(lapParam) ? Number(lapParam) : null;
  if (!Number.isInteger(areaIndex) || areaIndex < 0 || areaIndex > 200) return NextResponse.json({ error: 'Bad area' }, { status: 400 });
  const templateParam = url.searchParams.get('template');
  if (templateParam !== null && !Object.hasOwn(LESSON_TEMPLATES, templateParam)) return NextResponse.json({ error: 'Bad template' }, { status: 400 });
  const template = templateParam as LessonTemplate | null;
  try {
    const payload = await buildLesson(
      ctx.viewer,
      { trackKey: cleanTrackKey(url.searchParams.get('track'), DEFAULT_TRACK_KEY), car: cleanCar(url.searchParams.get('car')), areaIndex, lapId, template },
      ctx.text,
      ctx.units,
      ctx.language
    );
    return NextResponse.json(payload, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    if (error instanceof LessonNotAvailableError) return NextResponse.json({ error: error.reason, reason: error.reason }, { status: 404 });
    console.error('Visual Coaching lesson error:', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Failed to build the lesson' }, { status: 500 });
  }
}
