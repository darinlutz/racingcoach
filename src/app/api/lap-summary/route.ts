import { NextResponse } from 'next/server';
import { z } from 'zod';
import { aiErrorResponse } from '@/lib/aiErrors';
import { lapDrivingLinesSchema } from '@/lib/lapDrivingLineSchema';
import { readRecentLapSummaries, saveLapSummary } from '@/lib/lapSummaryHistory';
import { summarizeLapComparison } from '@/lib/lapSummary';
import { apiText, getLanguage } from '@/lib/i18n/server';
import { getCurrentUser } from '@/lib/session';
import { aiRateLimit, type AiRateLimit } from '@/lib/rateLimits';
import { readJsonLimited } from '@/lib/requestBody';
import { canUseLapSummary, isAdmin } from '@/lib/roles';
import { expertReferenceContext, expertReferenceRequestSchema } from '@/lib/expertReferences/lapCompareSummary';
import { findingFactsSchema } from '@/lib/track3d/findingSchema';
import { mapFeaturesOf } from '@/lib/track3d/mapServices';
import { getUnits } from '@/lib/unitsServer';

// Focus-area text for one track is a few KB; anything much bigger isn't a lap comparison
const MAX_COMPARISON_CHARS = 20000;

export async function POST(request: Request) {
  const t = await apiText();
  let limit: AiRateLimit | null = null;
  try {
    const body = await readJsonLimited(request, 1024 * 1024).catch(() => ({}));
    const comparison = body.comparison;
    const track = typeof body.track === 'string' && body.track.trim() ? body.track.trim().slice(0, 200) : 'the track';

    if (!comparison || typeof comparison !== 'string' || !comparison.trim()) {
      return NextResponse.json({ error: t.missingComparison }, { status: 400 });
    }
    if (comparison.length > MAX_COMPARISON_CHARS) {
      return NextResponse.json({ error: t.comparisonTooLong }, { status: 400 });
    }
    // The focus areas' driving lines, for the coach's analyze_driving_line tool; every focus area's name
    const lines = lapDrivingLinesSchema.safeParse(body.lines ?? []);
    const areaNames = z.array(z.string().max(100)).max(50).safeParse(body.areaNames ?? []);
    // The two slowest focus areas, for the "2 things to work on" (from the page's own ranking)
    const practiceAreas = z.array(z.string().max(100)).max(2).safeParse(body.practiceAreas ?? []);
    if (!lines.success || !areaNames.success || !practiceAreas.success) {
      return NextResponse.json({ error: t.invalidDrivingLines }, { status: 400 });
    }
    // 3D Track Analysis's measured findings (docs/track-3d-analysis.md, phase 6), for the paragraphs' Show on 3D Map
    const findings = findingFactsSchema.safeParse(body.findings ?? []);
    // The Target lap is one of the Admin's Expert References: its id and the Compare lap's recorded conditions
    const expertReference = expertReferenceRequestSchema.safeParse(body.expertReference ?? null);
    if (!findings.success || !expertReference.success) {
      return NextResponse.json({ error: t.invalidDrivingLines }, { status: 400 });
    }

    if (!process.env.OPENAI_API_KEY) {
      console.error('OPENAI_API_KEY is not configured');
      return NextResponse.json({ error: t.aiNotConfigured }, { status: 500 });
    }

    // Signed-in users only, so visitors can't run the AI
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: t.logInAi }, { status: 401 });
    }
    // Silver and Gold members and Admins only, before any AI call
    if (!canUseLapSummary(user)) {
      return NextResponse.json({ error: t.lapSummaryMembersOnly, code: 'membershipRequired' }, { status: 403 });
    }
    const aiMap = (await mapFeaturesOf(user)).includes('aiMapIntegration');
    limit = await aiRateLimit(request, 'lapSummary', user);
    if (limit.response) return limit.response;
    const [language, units, recent] = await Promise.all([getLanguage(user), getUnits(user), readRecentLapSummaries(user.id, 'lap', track)]);
    // Admins only, and only a reference they may see (read with its owner and sharing checks); anyone else's request
    // is summarized as before
    const referenceContext =
      expertReference.data && isAdmin(user.role) ? await expertReferenceContext({ id: user.id, role: user.role }, expertReference.data, units) : null;
    const names = areaNames.data.length > 0 ? areaNames.data : lines.data.map((l) => l.area);
    const known = new Map(names.map(a => [a.trim().toLowerCase(), a]));
    const requestedPractice = [...new Set(practiceAreas.data.map(a => a.trim().toLowerCase()))];
    if (requestedPractice.length !== practiceAreas.data.length || requestedPractice.some(a => !known.has(a))) {
      await limit.refund();
      return NextResponse.json({ error: t.invalidDrivingLines }, { status: 400 });
    }
    const { summary, references, practice } = await limit.track(() =>
      summarizeLapComparison(
        comparison,
        track,
        language,
        units,
        lines.data,
        areaNames.data.length > 0 ? areaNames.data : lines.data.map((l) => l.area),
        recent,
        // Only for those whose level has AI Race Engineer map integration (3D Map Services); for anyone else the
        // summary is as before
        aiMap ? findings.data : [],
        requestedPractice.map(a => known.get(a)!),
        referenceContext
      )
    );

    // Kept for signed-in users, like Debrief Coach runs. Saving is extra, so a failure is logged rather than costing
    // them the summary.
    try {
      await saveLapSummary(user.id, 'lap', track, comparison, [summary, ...practice.map((p) => `${p.area}: ${p.text}`)].join('\n\n'));
    } catch (error) {
      console.error('Save lap summary error:', error);
    }

    return NextResponse.json({ success: true, summary, references, practice }, { status: 200 });
  } catch (error) {
    console.error('Lap summary error:', error);
    await limit?.refund();
    return aiErrorResponse(error, t.failedLapSummary, t.aiOutOfCredits);
  }
}
