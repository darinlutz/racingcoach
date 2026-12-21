import { ratingCoachContext } from '@/lib/driverRating/coachContext';
import { NextResponse } from 'next/server';
import { aiErrorResponse } from '@/lib/aiErrors';
import { carRpmLimit } from '@/lib/carData';
import { DebriefError, debriefSessionSchema, runDebriefCoach } from '@/lib/debriefCoach';
import { hasTargetLapTargets } from '@/lib/lapData';
import { readRecentDebriefAdvice, saveDebrief } from '@/lib/debriefHistory';
import { recordBrowserEvent } from '@/lib/marketing/events';
import { COACH_MEMORY_TIMEOUTS, coachMemory } from '@/lib/memory/coachMemory';
import { getCurrentUser } from '@/lib/session';
import { apiText, getLanguage } from '@/lib/i18n/server';
import { aiRateLimit, type AiRateLimit } from '@/lib/rateLimits';
import { readJsonLimited } from '@/lib/requestBody';
import { getUnits } from '@/lib/unitsServer';
import { z } from 'zod';
import { weatherContextFromLaps } from '@/lib/engineering/weatherContext';

// Each recorded lap's weather and tires (src/lib/collectorLaps.ts's LapConditions) and when it was completed, which
// the page sends beside the session; dropped lap files have none
const lapWeatherSchema = z
  .array(
    z.object({
      conditions: z
        .object({
          trackTempC: z.number().nullish(),
          airTempC: z.number().nullish(),
          relativeHumidity: z.number().nullish(),
          windVelocity: z.number().nullish(),
          windDirection: z.number().nullish(),
          precipitation: z.number().min(0).max(1).nullish(),
          trackWetness: z.number().int().min(0).max(20).nullish(),
          declaredWet: z.boolean().nullish(),
          tireCompound: z.number().int().nullish(),
          tireCompoundType: z.string().max(50).nullish(),
        })
        .nullable(),
      completedAt: z.string().max(40).nullable(),
    })
  )
  .max(100);

// The agent makes several model calls (one per tool round), so give it more than the default
export const maxDuration = 60;

export async function POST(request: Request) {
  const t = await apiText();
  let limit: AiRateLimit | null = null;
  try {
    const body = await readJsonLimited(request, 4 * 1024 * 1024).catch(() => ({}));
    const parsed = debriefSessionSchema.safeParse(body.session);

    if (!parsed.success) {
      return NextResponse.json(
        { error: t.debriefSessionInvalid },
        { status: 400 }
      );
    }
    if (!parsed.data.areas.some((area) => area.runs.length > 0)) {
      return NextResponse.json({ error: t.nothingMeasured }, { status: 400 });
    }
    // The focus areas' targets come from the user's Target Lap of this track; the page asks for one first
    if (!hasTargetLapTargets(parsed.data.areas)) {
      return NextResponse.json({ error: t.debriefNoTargetLap, code: 'noTargetLap' }, { status: 409 });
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
    limit = await aiRateLimit(request, 'debriefCoach', user);
    if (limit.response) return limit.response;
    // For the shifting tool; without it the coach falls back to the RPM in the laps
    const rpmLimit = await carRpmLimit(parsed.data.car).catch(() => null);
    const [language, units] = await Promise.all([getLanguage(user), getUnits(user)]);
    // The session's weather from its recorded laps (engineering/weatherContext.ts); null when none of them say
    const lapWeather = lapWeatherSchema.safeParse(body.weather);
    const weather =
      lapWeather.success && lapWeather.data.some((l) => l.conditions)
        ? weatherContextFromLaps(
            lapWeather.data
              .map((l) => ({ conditions: l.conditions, completedAt: l.completedAt ? Date.parse(l.completedAt) || null : null }))
              .sort((a, b) => (a.completedAt ?? 0) - (b.completedAt ?? 0)),
            Date.now(),
            parsed.data.car
          )
        : null;
    // What the driver's last debriefs of this track and car said, so this one doesn't say it the same way again
    // and what the Memory Service has for this driver (their own memories, with AI Memory on, and the shared ones);
    // '' when there's none or it's slow
    const [recentAdvice, memory, rating] = await Promise.all([
      readRecentDebriefAdvice(user.id, parsed.data.track, parsed.data.car).catch((error) => {
        console.error('Failed to read recent debriefs:', error);
        return [];
      }),
      coachMemory(
        user.id,
        `Session debrief at ${parsed.data.track} in the ${parsed.data.car}, focus areas ${parsed.data.areas.map((area) => area.name).join(', ')}. ` +
          'The driver’s goals, what they are working on and how they like to be coached.',
        COACH_MEMORY_TIMEOUTS.debrief
      ),
      ratingCoachContext(user, COACH_MEMORY_TIMEOUTS.debrief),
    ]);
    const { debrief, steps, optimalLap } = await limit.track(() =>
      runDebriefCoach(parsed.data, language, units, rpmLimit, weather, recentAdvice, [memory, rating].filter(Boolean).join("\n"))
    );

    await recordBrowserEvent({ userId: user.id, name: 'first_ai_debrief', key: `first_ai_debrief:${user.id}` })
      .catch(() => console.error('Unable to record debrief milestone'));
    // Kept for signed-in users (e.g. for the Discord bot's /coach debrief). Saving is extra, so a failure
    // is logged rather than costing them the debrief.
    try {
      if (user) await saveDebrief(user.id, parsed.data, debrief);
    } catch (error) {
      console.error('Save debrief error:', error);
    }

    // optimalLap is the theoretical lap's plan (src/lib/optimalLap.ts), which the browser stitches from the lap CSVs
    return NextResponse.json({ success: true, debrief, steps, optimalLap }, { status: 200 });
  } catch (error) {
    console.error('Debrief coach error:', error);
    await limit?.refund();
    if (error instanceof DebriefError) {
      return NextResponse.json({ error: error.reason === 'noFixes' ? t.debriefNoFixes : t.debriefFixesDropped }, { status: 500 });
    }
    return aiErrorResponse(error, t.failedDebrief, t.aiOutOfCredits);
  }
}
