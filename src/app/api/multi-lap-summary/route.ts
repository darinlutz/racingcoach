import { NextResponse } from 'next/server';
import { aiErrorResponse } from '@/lib/aiErrors';
import { apiText, getLanguage } from '@/lib/i18n/server';
import { readRecentLapSummaries, saveLapSummary } from '@/lib/lapSummaryHistory';
import { summarizeMultiLap } from '@/lib/lapSummary';
import { aiRateLimit, type AiRateLimit } from '@/lib/rateLimits';
import { getCurrentUser } from '@/lib/session';
import { readJsonLimited } from '@/lib/requestBody';
import { getUnits } from '@/lib/unitsServer';

// Multi-lap statistics for one track are a few KB; anything much bigger isn't a multi-lap analysis
const MAX_STATS_CHARS = 20000;

export async function POST(request: Request) {
  let limit: AiRateLimit | null = null;
  try {
    const body = await readJsonLimited(request, 1024 * 1024).catch(() => ({}));
    const stats = body.stats;
    const track = typeof body.track === 'string' && body.track.trim() ? body.track.trim().slice(0, 200) : 'the track';

    if (!stats || typeof stats !== 'string' || !stats.trim()) {
      return NextResponse.json({ error: 'Missing multi-lap statistics to analyze' }, { status: 400 });
    }
    if (stats.length > MAX_STATS_CHARS) {
      return NextResponse.json({ error: 'Multi-lap statistics are too long to analyze' }, { status: 400 });
    }

    if (!process.env.OPENAI_API_KEY) {
      console.error('OPENAI_API_KEY is not configured');
      return NextResponse.json({ error: 'OpenAI API key not configured' }, { status: 500 });
    }

    // Signed-in users only, so visitors can't run the AI
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: (await apiText()).logInAi }, { status: 401 });
    }
    limit = await aiRateLimit(request, 'multiLapSummary', user);
    if (limit.response) return limit.response;
    const units = await getUnits(user);
    const language = await getLanguage(user);
    const recent = await readRecentLapSummaries(user.id, 'multiLap', track);
    const summary = await limit.track(() => summarizeMultiLap(stats, track, language, units, recent));

    // Kept for signed-in users, like Debrief Coach runs. Saving is extra, so a failure is logged rather than costing
    // them the summary.
    try {
      await saveLapSummary(user.id, 'multiLap', track, stats, summary);
    } catch (error) {
      console.error('Save lap summary error:', error);
    }

    return NextResponse.json({ success: true, summary }, { status: 200 });
  } catch (error) {
    console.error('Multi-lap summary error:', error);
    await limit?.refund();
    return aiErrorResponse(error, 'Failed to analyze the laps');
  }
}
