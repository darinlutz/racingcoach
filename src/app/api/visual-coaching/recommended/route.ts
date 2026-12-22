import { NextResponse } from 'next/server';
import { DEFAULT_TRACK_KEY, recommendedLessons } from '@/lib/visualCoaching/lessonSource';
import { cleanCar, cleanTrackKey, visualCoachingViewer } from '../guard';

// Recommended Lessons (docs/visual-coaching.md): a lesson card per focus area of the track, for the signed-in Admin's
// fastest clean lap of a car against the Expert Reference of the same car and layout, the biggest measured loss first.
// ?track= (Track Data's key, Paul Ricard by default) and ?car= (one of their cars there)
export async function GET(request: Request) {
  const ctx = await visualCoachingViewer();
  if (!ctx) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const url = new URL(request.url);
  try {
    const result = await recommendedLessons(
      ctx.viewer,
      { trackKey: cleanTrackKey(url.searchParams.get('track'), DEFAULT_TRACK_KEY), car: cleanCar(url.searchParams.get('car')) },
      ctx.text,
      ctx.units,
      ctx.language
    );
    return NextResponse.json(result, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('Visual Coaching recommended lessons error:', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Failed to build the lessons' }, { status: 500 });
  }
}
