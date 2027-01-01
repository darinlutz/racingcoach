import { NextResponse } from 'next/server';
import { getLanguage } from '@/lib/i18n/server';
import { readRaceDirectorSettings } from '@/lib/raceDirector/access';
import { CLIPS_A_CALL, commentaryUnavailable, makeClips, missingClips, readCommentary } from '@/lib/raceDirector/commentaryStore';
import { pageRoute } from '@/lib/raceDirector/pageRoute';
import { aiRateLimit } from '@/lib/rateLimits';

// Speaks the script's next lines that have no voice yet, up to CLIPS_A_CALL: { commentary, left }. The page asks until none
// is left. One unit a line; a line already spoken costs nothing
export async function POST(request: Request, { params }: { params: Promise<{ id: string; productionId: string }> }) {
  const { id, productionId } = await params;
  return pageRoute({ ids: [id, productionId], changes: true }, async (user) => {
    const unavailable = await commentaryUnavailable(user);
    if (unavailable) return NextResponse.json({ error: unavailable }, { status: 403 });
    if ((await readRaceDirectorSettings()).voices === 'off') return NextResponse.json({ error: 'voicesOff' }, { status: 403 });
    const language = await getLanguage(user);
    const needed = await missingClips(user, id, productionId, language);
    if (!needed) return null;
    const now = needed.missing.slice(0, CLIPS_A_CALL);
    if (now.length > 0) {
      const limit = await aiRateLimit(request, 'raceDirectorVoice', user, now.length);
      if (limit.response) return limit.response;
      const made = await makeClips(user.id, id, now);
      if (made === 0) {
        await limit.refund();
        return NextResponse.json({ error: 'notSpoken' }, { status: 502 });
      }
    }
    return NextResponse.json({ commentary: await readCommentary(user, id, productionId, language), left: needed.missing.length - now.length });
  });
}
