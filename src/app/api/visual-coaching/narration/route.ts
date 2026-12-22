import { NextResponse } from 'next/server';
import { aiRateLimit, type AiRateLimit } from '@/lib/rateLimits';
import { readJsonLimited } from '@/lib/requestBody';
import { makeMissingClips, missingSegments, narratedLesson, planNarration } from '@/lib/visualCoaching/narrationStore';
import { refusalResponse, visualCoachingViewer } from '../guard';
import { lessonFromSource } from '../source';

// A narrated Visual Coaching lesson (docs/visual-coaching.md, Phase 4). The body names a lesson, never its text:
// { source: { kind: 'template', trackKey, car, areaIndex, lapId, template } } or { source: { kind: 'generated', id } }.
// The server builds that lesson again for the signed-in Admin, speaks each narration segment in their coach voice
// (clips already made are reused, so a lesson played again costs nothing), and answers the lesson retimed to the real
// audio with each clip's place on it and a private URL for its audio (narration/audio/[id]). Rate limited as
// visualLessonNarration, one unit per clip to make; refunded when no clip could be made. A segment without a clip plays as
// captions only.
export async function POST(request: Request) {
  const ctx = await visualCoachingViewer();
  if (!ctx) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const body = await readJsonLimited(request, 2048).catch(() => null);
  const payload = await lessonFromSource(ctx, body?.source);
  if (payload instanceof NextResponse) return payload;

  let limit: AiRateLimit | null = null;
  try {
    const plan = await planNarration(ctx.user.id, payload, ctx.language);
    const missing = missingSegments(plan).length;
    if (missing > 0) {
      // Clips already made are reused for nothing; only new ones meet the entitlements and monthly limits (the page
      // then plays the lesson with captions only)
      const refused = await refusalResponse(ctx, 'narration');
      if (refused) return refused;
      limit = await aiRateLimit(request, 'visualLessonNarration', ctx.user, missing);
      if (limit.response) return limit.response;
      const { made } = await makeMissingClips(plan);
      // Only the clips made count against the limit
      if (made === 0) await limit.refund();
    }
    const narrated = narratedLesson(payload, plan);
    if (narrated.validation.length > 0) console.error('Visual Coaching narration: the retimed lesson failed validation:', narrated.validation);
    return NextResponse.json(
      { definition: narrated.definition, clips: narrated.clips, missing: narrated.missing, provider: narrated.provider },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (error) {
    console.error('Visual Coaching narration error:', error instanceof Error ? error.message : error);
    await limit?.refund();
    return NextResponse.json({ error: 'Failed to narrate the lesson' }, { status: 502 });
  }
}
