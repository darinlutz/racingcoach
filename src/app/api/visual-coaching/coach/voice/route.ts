import { NextResponse } from 'next/server';
import { looksLikeWav, MAX_RADIO_BYTES, transcribeRadio } from '@/lib/driverRadio';
import { aiRateLimit, type AiRateLimit } from '@/lib/rateLimits';
import { BodyTooLargeError, readBodyLimited } from '@/lib/requestBody';
import { getEnableAiFeatures } from '@/lib/siteSettings';
import { MAX_MESSAGE_LENGTH } from '@/lib/visualCoaching/commands';
import { refusalResponse, visualCoachingViewer } from '../../guard';

// What the driver said to the Visual Coaching Coach (docs/visual-coaching.md, Phase 5): a 16 kHz mono WAV recorded
// while they held Hold to talk (src/lib/browserMicRecorder.ts), turned into text in their Preferred Language, which the
// page then sends to POST /api/visual-coaching/coach like a typed question. The recording isn't kept. Rate limited as
// visualCoachingCoach, one unit, refunded when nothing was heard; needs Enable AI Features.
export async function POST(request: Request) {
  const ctx = await visualCoachingViewer();
  if (!ctx) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  if (!(await getEnableAiFeatures())) return NextResponse.json({ error: ctx.text.coach.aiOff, aiFeaturesDisabled: true }, { status: 403 });
  const refused = await refusalResponse(ctx, 'coach');
  if (refused) return refused;
  let limit: AiRateLimit | null = null;
  try {
    const audio = await readBodyLimited(request, MAX_RADIO_BYTES).catch((error) => {
      if (error instanceof BodyTooLargeError) return null;
      throw error;
    });
    if (!audio || audio.length > MAX_RADIO_BYTES) return NextResponse.json({ error: 'Recording too long' }, { status: 413 });
    if (!looksLikeWav(audio)) return NextResponse.json({ error: 'Expected a WAV recording' }, { status: 400 });
    limit = await aiRateLimit(request, 'visualCoachingCoach', ctx.user);
    if (limit.response) return limit.response;
    const text = (await transcribeRadio(audio, ctx.language)).slice(0, MAX_MESSAGE_LENGTH);
    if (!text) {
      await limit.refund();
      return NextResponse.json({ error: ctx.text.coach.heardNothing }, { status: 422 });
    }
    return NextResponse.json({ text }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('Visual Coaching Coach transcription error:', error instanceof Error ? error.message : error);
    await limit?.refund();
    return NextResponse.json({ error: ctx.text.coach.failed }, { status: 502 });
  }
}
