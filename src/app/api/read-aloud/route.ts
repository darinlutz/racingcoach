import { NextResponse } from 'next/server';
import { getCoachVoice, synthesizeSpeech, withPronunciations } from '@/lib/coachVoice';
import { apiText } from '@/lib/i18n/server';
import { aiRateLimit, type AiRateLimit } from '@/lib/rateLimits';
import { readAloudParts, READ_ALOUD_MAX_CHARS } from '@/lib/readAloud';
import { readJsonLimited } from '@/lib/requestBody';
import { getCurrentUser } from '@/lib/session';

// Debrief Coach's and Lap Compare's read-aloud buttons (src/components/ReadAloudButton.tsx): the answer the page
// shows, spoken in the signed-in user's coach voice (the In-Car AI Coach's, with its pronunciations) and Preferred
// Language, as one MP3. Long answers are cut at sentences into parts of up to READ_ALOUD_CHUNK_CHARS (Google's
// Chirp takes at most 5000 bytes at a time), spoken in parallel and joined; MP3 frames play straight on from one
// part to the next. Rate limited as readAloud, one unit per part, against the level's limit.
export async function POST(request: Request) {
  const user = await getCurrentUser();
  const t = await apiText(user);
  let limit: AiRateLimit | null = null;
  try {
    if (!user) {
      return NextResponse.json({ error: t.logInInCarInstructions }, { status: 401 });
    }
    const body = await readJsonLimited(request, READ_ALOUD_MAX_CHARS * 4 + 1024).catch(() => null);
    const text = typeof body?.text === 'string' ? body.text : '';
    const parts = readAloudParts(text);
    if (parts.length === 0 || text.length > READ_ALOUD_MAX_CHARS) {
      return NextResponse.json({ error: t.invalidReadAloud }, { status: 400 });
    }
    limit = await aiRateLimit(request, 'readAloud', user, parts.length);
    if (limit.response) return limit.response;
    const { voice, spanishAccent, pronunciations } = await getCoachVoice(user.id);
    const audio = await Promise.all(
      parts.map((part) => synthesizeSpeech(withPronunciations(part, pronunciations), voice, user.preferredLanguage, spanishAccent, 'raceCoach', 'mp3'))
    );
    return new NextResponse(new Uint8Array(Buffer.concat(audio)), {
      headers: { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'private, no-store' },
    });
  } catch (error) {
    console.error('Read aloud error:', error);
    await limit?.refund();
    return NextResponse.json({ error: t.failedReadAloud }, { status: 502 });
  }
}
