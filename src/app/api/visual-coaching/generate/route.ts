import { NextResponse } from 'next/server';
import { aiRateLimit } from '@/lib/rateLimits';
import { readJsonLimited } from '@/lib/requestBody';
import { getEnableAiFeatures } from '@/lib/siteSettings';
import { prepareGeneratedLesson, startGeneratedLesson } from '@/lib/visualCoaching/generatedLessons';
import { LESSON_TEMPLATES, type LessonTemplate } from '@/lib/visualCoaching/lessonSchema';
import { DEFAULT_TRACK_KEY, LessonNotAvailableError } from '@/lib/visualCoaching/lessonSource';
import { cleanCar, cleanTrackKey, refusalResponse, visualCoachingViewer } from '../guard';

// Asks the Visual Lesson Generator (docs/visual-coaching.md, Phase 3) for a lesson on one corner:
// { track, car, area, template? } (template: one of LESSON_TEMPLATES, else the AI picks among the corner's lessons).
// Answers 202 with the queued lesson, which is written in the background (GET /api/visual-coaching/generated), or 200
// with the lesson already written from exactly the same evidence, which costs no AI call. 409 while another of the
// driver's lessons is being written; 403 while Enable AI Features is off or the member's level has no AI Lessons, 429
// past a monthly limit (refusalResponse).
export async function POST(request: Request) {
  const ctx = await visualCoachingViewer();
  if (!ctx) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  if (!(await getEnableAiFeatures())) return NextResponse.json({ error: ctx.text.generator.aiOff, aiFeaturesDisabled: true }, { status: 403 });
  const body = (await readJsonLimited(request, 4096).catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  const areaIndex = Number(body.area);
  if (!Number.isInteger(areaIndex) || areaIndex < 0 || areaIndex > 200) return NextResponse.json({ error: 'Bad area' }, { status: 400 });
  const templateIn = body.template ?? null;
  if (templateIn !== null && (typeof templateIn !== 'string' || !Object.hasOwn(LESSON_TEMPLATES, templateIn))) {
    return NextResponse.json({ error: 'Bad template' }, { status: 400 });
  }
  const lessonRequest = {
    trackKey: cleanTrackKey(typeof body.track === 'string' ? body.track : null, DEFAULT_TRACK_KEY),
    car: cleanCar(typeof body.car === 'string' ? body.car : null),
    areaIndex,
    template: templateIn as LessonTemplate | null,
  };
  try {
    const prepared = await prepareGeneratedLesson(ctx.viewer, lessonRequest, ctx.text, ctx.units, ctx.language);
    if (prepared.kind === 'existing') return NextResponse.json({ lesson: prepared.lesson, reused: true });
    if (prepared.kind === 'busy') return NextResponse.json({ error: ctx.text.generator.busy, reason: 'busy' }, { status: 409 });
    // A lesson already written costs nothing, so only a new one meets the entitlements and monthly limits
    const refused = await refusalResponse(ctx, 'aiLesson');
    if (refused) return refused;
    const limit = await aiRateLimit(request, 'visualLessonGenerator', ctx.user);
    if (limit.response) return limit.response;
    const lesson = await startGeneratedLesson(ctx.viewer, lessonRequest, prepared.prepared, limit, ctx.language, ctx.units);
    if (!lesson) {
      await limit.refund();
      return NextResponse.json({ error: 'noLaps', reason: 'noLaps' }, { status: 404 });
    }
    return NextResponse.json({ lesson, reused: false }, { status: 202 });
  } catch (error) {
    if (error instanceof LessonNotAvailableError) return NextResponse.json({ error: error.reason, reason: error.reason }, { status: 404 });
    console.error('Visual Lesson Generator request error:', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Failed to start the lesson' }, { status: 500 });
  }
}
