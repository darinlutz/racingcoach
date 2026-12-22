import { NextResponse } from 'next/server';
import { GeneratedLessonError, generatedLessonPayload } from '@/lib/visualCoaching/generatedLessons';
import { LESSON_TEMPLATES, type LessonTemplate } from '@/lib/visualCoaching/lessonSchema';
import { buildLesson, LessonNotAvailableError, StaleLessonError } from '@/lib/visualCoaching/lessonSource';
import type { LessonPayload } from '@/lib/visualCoaching/payload';
import { cleanCar, cleanTrackKey, type visualCoachingViewer } from './guard';

type Ctx = NonNullable<Awaited<ReturnType<typeof visualCoachingViewer>>>;

// The lesson a request names by its source (the payload's `source`), built again on the server for the signed-in
// Admin: { kind: 'template', trackKey, car, areaIndex, lapId, template } or { kind: 'generated', id }. Never the
// lesson's text or evidence from the page. A NextResponse when it can't be: 400 for a source that isn't one, 404 when
// the laps or the lesson are gone, 409 when it no longer validates or was rebuilt for another lap (stale).
export async function lessonFromSource(ctx: Ctx, source: unknown): Promise<LessonPayload | NextResponse> {
  const s = (typeof source === 'object' && source !== null ? source : {}) as Record<string, unknown>;
  let payload: LessonPayload;
  try {
    if (s.kind === 'generated' && Number.isInteger(s.id) && (s.id as number) > 0) {
      payload = await generatedLessonPayload(ctx.viewer, s.id as number, ctx.units);
    } else if (
      s.kind === 'template' &&
      Number.isInteger(s.areaIndex) && (s.areaIndex as number) >= 0 && (s.areaIndex as number) <= 200 &&
      Number.isInteger(s.lapId) && (s.lapId as number) > 0 &&
      typeof s.template === 'string' && Object.hasOwn(LESSON_TEMPLATES, s.template)
    ) {
      payload = await buildLesson(
        ctx.viewer,
        {
          trackKey: cleanTrackKey(typeof s.trackKey === 'string' ? s.trackKey : null, ''),
          car: cleanCar(typeof s.car === 'string' ? s.car : null),
          areaIndex: s.areaIndex as number,
          lapId: s.lapId as number,
          template: s.template as LessonTemplate,
        },
        ctx.text,
        ctx.units,
        ctx.language
      );
    } else {
      return NextResponse.json({ error: 'Bad lesson' }, { status: 400 });
    }
  } catch (error) {
    if (error instanceof GeneratedLessonError) return NextResponse.json({ error: error.reason, reason: error.reason }, { status: error.reason === 'notFound' ? 404 : 409 });
    if (error instanceof StaleLessonError) return NextResponse.json({ error: 'stale', reason: 'stale' }, { status: 409 });
    if (error instanceof LessonNotAvailableError) return NextResponse.json({ error: error.reason, reason: error.reason }, { status: 404 });
    console.error('Visual Coaching lesson source error:', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Failed to build the lesson' }, { status: 500 });
  }
  if (payload.validation.length > 0) return NextResponse.json({ error: 'invalid', reason: 'invalid' }, { status: 409 });
  // The lesson asked for must be the one rebuilt (a template lesson rebuilt for another lap is not the one playing)
  if (s.kind === 'template' && payload.definition.telemetry.driverLapId !== s.lapId) {
    return NextResponse.json({ error: 'stale', reason: 'stale' }, { status: 409 });
  }
  return payload;
}
