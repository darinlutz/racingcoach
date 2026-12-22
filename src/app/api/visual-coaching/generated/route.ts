import { NextResponse } from 'next/server';
import { listGeneratedLessons } from '@/lib/visualCoaching/generatedLessons';
import { DEFAULT_TRACK_KEY } from '@/lib/visualCoaching/lessonSource';
import { cleanCar, cleanTrackKey, visualCoachingViewer } from '../guard';

// The signed-in Admin's lessons from the Visual Lesson Generator at ?track= (and ?car=), newest first, with each one's
// status, for the AI Lessons tab, which polls it while any is being written
export async function GET(request: Request) {
  const ctx = await visualCoachingViewer();
  if (!ctx) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const url = new URL(request.url);
  try {
    const lessons = await listGeneratedLessons(ctx.viewer.id, {
      trackKey: cleanTrackKey(url.searchParams.get('track'), DEFAULT_TRACK_KEY),
      car: cleanCar(url.searchParams.get('car')),
    });
    return NextResponse.json({ lessons }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('Visual Lesson Generator list error:', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Failed to list the lessons' }, { status: 500 });
  }
}
