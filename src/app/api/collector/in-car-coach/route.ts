import { NextResponse } from 'next/server';
import { z } from 'zod';
import { aiErrorResponse } from '@/lib/aiErrors';
import { authenticateCollector } from '@/lib/collectorKeys';
import { setCoachPronunciations } from '@/lib/coachVoice';
import { measureCollectorSession } from '@/lib/collectorSession';
import { sessionExpertReference, withTimeout } from '@/lib/expertReferences/engineerReference';
import { DEFAULT_LANGUAGE, LANGUAGE_LOCALES } from '@/lib/i18n/languages';
import { inCarCoachCallouts, inCarCoachPlan } from '@/lib/inCarCoach';
import { readEngineerSnapshot } from '@/lib/liveRacing';
import { weatherContextFromLive } from '@/lib/engineering/weatherContext';
import { aiRateLimit, type AiRateLimit } from '@/lib/rateLimits';
import { canUseInCarCoach } from '@/lib/roles';
import { getEnableAiFeatures } from '@/lib/siteSettings';
import { findTrackByKey, readTracks } from '@/lib/tracks';
import { DEFAULT_UNITS } from '@/lib/units';
import { readJsonLimited } from '@/lib/requestBody';
import { getInCarCoachInstructions, getUserById } from '@/lib/users';
import { radioActive } from '@/lib/liveRadio/presence';

// The telemetry collector's In-Car AI Coach (src/lib/inCarCoach.ts), authenticated with the upload key as a
// bearer token, like /api/collector/laps. For Silver and Gold members and Admins only (canUseInCarCoach): anyone else gets
// 403 { code: 'membershipRequired' } before any AI call, and the collector turns the coach off. While the Admin
// page's Enable AI Features is off, everyone gets 403 { code: 'aiFeaturesDisabled' } the same way (the collector
// asks again at the next track).

const membersOnlyResponse = () =>
  NextResponse.json(
    { error: 'The In-Car AI Coach is for Silver and Gold members', code: 'membershipRequired' },
    { status: 403 }
  );

const disabledResponse = () =>
  NextResponse.json(
    { error: 'The In-Car AI Coach is turned off on RacingCoach.app', code: 'aiFeaturesDisabled' },
    { status: 403 }
  );

// The agent makes several model calls (one per tool round)
export const maxDuration = 60;

// The next lap is coming: an Expert Reference that takes longer than this (its lap fetched from storage the first
// time in a session) is left out of this lap's callouts
const EXPERT_REFERENCE_TIMEOUT_MS = 4000;

async function userContext(request: Request) {
  const userId = await authenticateCollector(request);
  if (userId === null) return null;
  const [user, instructions] = await Promise.all([getUserById(userId), getInCarCoachInstructions(userId)]);
  return {
    userId,
    user,
    instructions,
    language: user?.preferredLanguage ?? DEFAULT_LANGUAGE,
    units: user?.units ?? DEFAULT_UNITS,
  };
}

// GET ?track=<iRacing track name>&key=<iRacing track key>: at the start of a session, the user's In-Car AI Coach Instructions turned into
// the plan the collector runs: { instructions, plan: { rules, speak, show, holdInFocusAreas, lapFeedback,
// feedbackEveryLaps }, areas: [{ name, start, end }], locale } (areas from Track Data, for areaEntry/areaExit
// rules; locale is the user's Preferred Language's, e.g. pt-BR).
export async function GET(request: Request) {
  let limit: AiRateLimit | null = null;
  try {
    const user = await userContext(request);
    if (!user) {
      return NextResponse.json({ error: 'Missing or unknown upload key' }, { status: 401 });
    }
    if (!(await getEnableAiFeatures())) return disabledResponse();
    if (!user.user || !canUseInCarCoach(user.user)) return membersOnlyResponse();
    const track = findTrackByKey(await readTracks(), new URL(request.url).searchParams.get('key'));
    const areas = [...(track?.areas ?? [])]
      .sort((a, b) => a.position - b.position)
      .map((area) => ({ name: area.name, start: area.startPoint, end: area.endPoint }));

    limit = await aiRateLimit(request, 'inCarCoachPlan', user.user);
    if (limit.response) return limit.response;
    const { pronunciations, ...plan } = await limit.track(() =>
      inCarCoachPlan(
        user.instructions,
        areas.map((area) => area.name),
        user.language,
        user.units
      )
    );
    await setCoachPronunciations(user.userId, pronunciations);
    // The locale formats the numbers the collector puts in rule texts (e.g. 1:23,456 in pt-BR) for the voice
    return NextResponse.json({ instructions: user.instructions, plan, areas, locale: LANGUAGE_LOCALES[user.language] });
  } catch (error) {
    console.error('In-Car AI Coach plan error:', error);
    await limit?.refund();
    return aiErrorResponse(error, 'Failed to set up the In-Car AI Coach');
  }
}

const bodySchema = z.object({
  clientLapIds: z.array(z.uuid()).min(1).max(30),
  briefing: z.string().max(8000).catch(''),
  recentCallouts: z.array(z.string().max(300)).max(10).default([]),
});

// POST { clientLapIds, recentCallouts }: the session's laps uploaded so far (by clientLapId, oldest first) and what
// the coach said recently. Answers { callouts: [{ text, sound }] } (1: the coach talks once per lap), or
// 404 when none of the laps have been uploaded.
export async function POST(request: Request) {
  let limit: AiRateLimit | null = null;
  try {
    const user = await userContext(request);
    if (!user) {
      return NextResponse.json({ error: 'Missing or unknown upload key' }, { status: 401 });
    }
    if (!(await getEnableAiFeatures())) return disabledResponse();
    if (!user.user || !canUseInCarCoach(user.user)) return membersOnlyResponse();
    const parsed = bodySchema.safeParse(await readJsonLimited(request, 256 * 1024).catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Expected { clientLapIds: [uuid, ...], recentCallouts: [string, ...] }' }, { status: 400 });
    }
    // While the driver's Live Radio is connected its decision engine does the coaching through the one engineer
    // voice: no callouts, no AI call, nothing counted (docs/live-radio.md, Unified Race Engineer)
    if (radioActive(user.userId)) return NextResponse.json({ callouts: [], routedToLiveRadio: true });
    if (!process.env.OPENAI_API_KEY) {
      console.error('OPENAI_API_KEY is not configured');
      return NextResponse.json({ error: 'The AI coach isn’t available right now' }, { status: 500 });
    }

    // The driver's role: an Admin's targets follow their Live target (an expert reference) like the overlay's
    const measured = await measureCollectorSession(user.userId, parsed.data.clientLapIds, user.user.role);
    if (!measured) {
      return NextResponse.json({ error: 'None of those laps have been uploaded' }, { status: 404 });
    }

    limit = await aiRateLimit(request, 'inCarCoachCallouts', user.user);
    if (limit.response) return limit.response;
    const snapshot = readEngineerSnapshot(user.userId);
    // An Expert Reference of this car and track (Admins only, as the library is), with a short limit as the next lap
    // is coming
    const expertReference = await withTimeout(
      sessionExpertReference(user.user, measured, snapshot, user.units),
      EXPERT_REFERENCE_TIMEOUT_MS
    );
    const { callouts, steps } = await limit.track(() =>
      inCarCoachCallouts({
        instructions: user.instructions,
        track: measured.track,
        car: measured.car,
        laps: measured.laps,
        session: measured.session,
        carRpmLimit: measured.carRpmLimit,
        briefing: parsed.data.briefing,
        recentCallouts: parsed.data.recentCallouts,
        language: user.language,
        units: user.units,
        tires: measured.tires,
        // the live track conditions and tires, while the driver is live (src/lib/engineering/weatherContext.ts)
        weather: snapshot ? weatherContextFromLive(snapshot, Date.now()) : null,
        expertReference,
      })
    );
    console.log(
      `In-Car AI Coach: user ${user.userId}, ${measured.laps.length} laps, ${callouts.length} callouts (${steps.join(', ') || 'no tools'})` +
        (expertReference ? ', with an expert reference' : '') +
        (measured.targetSource === 'expertReference' ? ', targets from the live target' : '')
    );
    return NextResponse.json({ callouts });
  } catch (error) {
    console.error('In-Car AI Coach error:', error);
    await limit?.refund();
    return aiErrorResponse(error, 'Failed to coach these laps');
  }
}
