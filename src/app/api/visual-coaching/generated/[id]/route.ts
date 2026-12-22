import { NextResponse } from 'next/server';
import { deleteGeneratedLesson, GeneratedLessonError, generatedLessonPayload } from '@/lib/visualCoaching/generatedLessons';
import { LessonNotAvailableError, StaleLessonError } from '@/lib/visualCoaching/lessonSource';
import { visualCoachingViewer } from '../../guard';

type Params = { params: Promise<{ id: string }> };

const lessonId = async (params: Params['params']) => {
  const { id } = await params;
  return /^\d{1,9}$/.test(id) ? Number(id) : null;
};

// One of the signed-in Admin's own ready lessons from the Visual Lesson Generator, as a LessonPayload: measured again
// from the same lap and reference, refused (409 stale) when the evidence is no longer exactly what it was written from
export async function GET(_request: Request, { params }: Params) {
  const ctx = await visualCoachingViewer();
  if (!ctx) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const id = await lessonId(params);
  if (id === null) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  try {
    const payload = await generatedLessonPayload(ctx.viewer, id, ctx.units);
    return NextResponse.json(payload, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    if (error instanceof GeneratedLessonError) {
      return NextResponse.json({ error: error.reason, reason: error.reason }, { status: error.reason === 'notFound' ? 404 : 409 });
    }
    if (error instanceof StaleLessonError) return NextResponse.json({ error: 'stale', reason: 'stale' }, { status: 409 });
    if (error instanceof LessonNotAvailableError) return NextResponse.json({ error: error.reason, reason: error.reason }, { status: 404 });
    console.error('Visual Lesson Generator lesson error:', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Failed to load the lesson' }, { status: 500 });
  }
}

export async function DELETE(_request: Request, { params }: Params) {
  const ctx = await visualCoachingViewer();
  if (!ctx) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const id = await lessonId(params);
  if (id === null || !(await deleteGeneratedLesson(ctx.viewer.id, id))) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  return NextResponse.json({ deleted: true });
}
