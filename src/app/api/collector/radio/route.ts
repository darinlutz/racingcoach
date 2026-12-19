import { radioCoaching } from '@/lib/sessionCoaching';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { authenticateCollector } from '@/lib/collectorKeys';
import { measureCollectorSession } from '@/lib/collectorSession';
import { looksLikeWav, MAX_RADIO_BYTES, transcribeRadio } from '@/lib/driverRadio';
import { DEFAULT_LANGUAGE } from '@/lib/i18n/languages';
import { getDictionary } from '@/lib/i18n/server';
import { readEngineerSnapshot, recordDriverRadio } from '@/lib/liveRacing';
import { COACH_MEMORY_TIMEOUTS, coachMemory } from '@/lib/memory/coachMemory';
import { suggestFromRadio } from '@/lib/memory/myMemories';
import { raceEngineerReply } from '@/lib/raceEngineer';
import { raceStrategistReply } from '@/lib/raceStrategist';
import { aiRateLimit, type AiRateLimit } from '@/lib/rateLimits';
import { canUseInCarCoach, canUseRaceStrategist, canUseVoiceAi, isAdmin } from '@/lib/roles';
import { engineerExpertReference, liveConditions, withTimeout } from '@/lib/expertReferences/engineerReference';
import { measureSessionRotation, setupEngineerReply } from '@/lib/setupEngineer';
import { weatherContextFromLive } from '@/lib/engineering/weatherContext';
import { getEnableAiFeatures } from '@/lib/siteSettings';
import { DEFAULT_UNITS } from '@/lib/units';
import { BodyTooLargeError, readBodyLimited } from '@/lib/requestBody';
import { getInCarCoachInstructions, getUserById, type User } from '@/lib/users';
import { summarizeTargetLap, type EngineerTargetLap } from '@/lib/engineerTargetLap';
import { lapFileNameParts, readTargetLap } from '@/lib/targetLap';
import { findTrackByKey, readTracks, toLapTrack } from '@/lib/tracks';

// The engineer may look through the session's laps with the Debrief Coach's tools (several model calls)
export const maxDuration = 60;

const lapIdsSchema = z.array(z.uuid()).max(30);

// Driver Radio (src/lib/driverRadio.ts): the collector's recording of what the driver said while holding the radio
// button, as the request body (a WAV file, Content-Type audio/wav). Authenticated with the upload key as a bearer
// token, like /api/collector/laps. Answers { text, shared, reply, engineer }: the words, in the driver's Preferred
// Language (empty when nothing was heard), and whether they went to the Live Racing page (only while the driver is
// live). 403 { code: 'aiFeaturesDisabled' } while the Admin page's Enable AI Features is off, and 403
// { code: 'membershipRequired' } for anyone but Silver and Gold members and Admins (canUseVoiceAi).
//
// With ?engineer=1 (collectors from 1.58.0) the Race Engineer (src/lib/raceEngineer.ts) answers too: reply is what
// it says back, for the collector to say in the coach voice, or null when what was said needs no answer; laps= (the
// session's uploaded clientLapIds, comma separated, oldest first) lets it look at where time is lost. engineer is
// 'answered', 'silent', 'membershipRequired' (Silver and Gold members and Admins only, like the In-Car AI Coach),
// 'rateLimited' or 'failed'; the transcription is answered whatever happens to the reply. A question about the car's
// setup or handling the Race Engineer hands to the Setup Engineer (src/lib/setupEngineer.ts), rate limited on its own
// as setupEngineer; its answer comes back as reply the same way, with setupEngineer: true. A question about pit
// strategy or fuel it hands to the Race Strategist (src/lib/raceStrategist.ts; Gold members and Admins only, anyone else
// hears coachSpeech.strategistGoldOnly from the Race Engineer), rate limited as raceStrategist, whose
// answer comes back with raceStrategist: true. The collector says each of those two in its own voice, picked on the
// Account page (POST /api/collector/speech with { speaker }).
export async function POST(request: Request) {
  let limit: AiRateLimit | null = null;
  let failed = getDictionary(DEFAULT_LANGUAGE).api.driverRadioFailed;
  try {
    const userId = await authenticateCollector(request);
    const user = userId === null ? null : await getUserById(userId);
    if (!user) {
      return NextResponse.json({ error: 'Missing or unknown upload key' }, { status: 401 });
    }
    // The collector shows these messages in the Radio window, so they're in the driver's language
    const text = getDictionary(user.preferredLanguage ?? DEFAULT_LANGUAGE).api;
    failed = text.driverRadioFailed;
    if (!(await getEnableAiFeatures())) {
      return NextResponse.json({ error: text.driverRadioOff, code: 'aiFeaturesDisabled' }, { status: 403 });
    }
    if (!canUseVoiceAi(user)) {
      return NextResponse.json({ error: text.driverRadioMembersOnly, code: 'membershipRequired' }, { status: 403 });
    }
    // Reading stops past the cap (src/lib/requestBody.ts), so a huge body can't fill the server's memory
    const audio = await readBodyLimited(request, MAX_RADIO_BYTES).catch((error) => {
      if (error instanceof BodyTooLargeError) return null;
      throw error;
    });
    if (!audio || audio.length > MAX_RADIO_BYTES) {
      return NextResponse.json({ error: text.driverRadioTooLong }, { status: 413 });
    }
    if (!looksLikeWav(audio)) {
      return NextResponse.json({ error: text.driverRadioNotWav }, { status: 400 });
    }

    limit = await aiRateLimit(request, 'driverRadio', user);
    if (limit.response) return limit.response;
    const said = await transcribeRadio(audio, user.preferredLanguage ?? DEFAULT_LANGUAGE);
    const shared = said ? recordDriverRadio(user.id, said) !== null : false;
    limit = null;
    // Memories the driver might keep (My Memories' suggestions); queued, never waited on
    if (said) void suggestFromRadio(user.id, said);

    const params = new URL(request.url).searchParams;
    if (!said || params.get('engineer') !== '1') return NextResponse.json({ text: said, shared });
    const lapIds = lapIdsSchema.safeParse((params.get('laps') ?? '').split(',').filter(Boolean));
    return NextResponse.json({ text: said, shared, ...(await engineerAnswer(request, user, said, lapIds.success ? lapIds.data : [])) });
  } catch (error) {
    console.error('Driver Radio error:', error);
    await limit?.refund();
    return NextResponse.json({ error: failed }, { status: 502 });
  }
}

type EngineerAnswer = {
  reply: string | null;
  // The Setup Engineer answered
  setupEngineer?: boolean;
  // The Race Strategist answered
  raceStrategist?: boolean;
  engineer: 'answered' | 'silent' | 'membershipRequired' | 'rateLimited' | 'failed';
};

// The Race Engineer's answer to what the driver said; never throws, so the transcription still reaches the collector
async function engineerAnswer(request: Request, user: User, said: string, lapIds: string[]): Promise<EngineerAnswer> {
  if (!canUseInCarCoach(user)) return { reply: null, engineer: 'membershipRequired' };
  const snapshot = readEngineerSnapshot(user.id);
  // The track conditions and fitted tires from the live update (src/lib/engineering/weatherContext.ts)
  const weather = snapshot ? weatherContextFromLive(snapshot, Date.now()) : null;
  const language = user.preferredLanguage ?? DEFAULT_LANGUAGE;
  let limit: AiRateLimit | null = null;
  try {
    limit = await aiRateLimit(request, 'raceEngineer', user);
    if (limit.response) return { reply: null, engineer: 'rateLimited' };
    const car = snapshot?.update.car ?? null;
    const [instructions, measured, memory, expertReference, targetLap] = await Promise.all([
      getInCarCoachInstructions(user.id),
      measureCollectorSession(user.id, lapIds, user.role).catch((error) => {
        console.error('Race Engineer: failed to measure the session’s laps:', error);
        return null;
      }),
      // The driver's memories and the shared ones, with a short limit as the driver is waiting on the radio
      coachMemory(user.id, car ? `${said} (${car})` : said, COACH_MEMORY_TIMEOUTS.live),
      // An Expert Reference of this car and track (Admins only, as the library is), with a short limit too
      isAdmin(user.role) && snapshot ? withTimeout(liveExpertReference(user, snapshot), EXPERT_REFERENCE_TIMEOUT_MS) : null,
      // The driver's Target Lap, so the engineer can talk about it before any lap of the session has uploaded
      engineerTargetLap(user, snapshot).catch((error) => {
        console.error('Race Engineer: failed to read the Target Lap:', error);
        return null;
      }),
    ]);
    const { reply, steps, setupQuestion, strategyQuestion } = await limit.track(() =>
      raceEngineerReply({
        coaching: radioCoaching(request.headers),
        said,
        snapshot,
        measured,
        instructions,
        language,
        // In the garage, when the engineer can't answer from what it knows
        notKnownInGarage: getDictionary(language).coachSpeech.inGarage,
        units: user.units ?? DEFAULT_UNITS,
        weather,
        memory,
        expertReference,
        targetLap,
      })
    );
    if (setupQuestion) {
      // The reference and the measured laps the Race Engineer had, so the Setup Engineer can tell driving from the car
      const driver = measured?.session ?? null;
      const expert = expertReference && driver ? { reference: expertReference, driver } : null;
      return await setupAnswer(request, user, said, lapIds, snapshot, instructions, expert);
    }
    if (strategyQuestion) {
      if (canUseRaceStrategist(user)) return await strategyAnswer(request, user, said, snapshot, instructions);
      // The Race Strategist is for Gold members: the Race Engineer says so, with no other AI call
      const goldOnly = getDictionary(language).coachSpeech.strategistGoldOnly;
      console.log(`Race Engineer: user ${user.id}, strategy question, Race Strategist is for Gold members`);
      recordDriverRadio(user.id, goldOnly, 'engineer');
      return { reply: goldOnly, engineer: 'answered' };
    }
    console.log(`Race Engineer: user ${user.id}, ${reply ? 'answered' : 'silent'} (${steps.join(', ') || 'no tools'})`);
    if (!reply) return { reply: null, engineer: 'silent' };
    recordDriverRadio(user.id, reply, 'engineer');
    return { reply, engineer: 'answered' };
  } catch (error) {
    console.error('Race Engineer error:', error);
    await limit?.refund();
    return { reply: null, engineer: 'failed' };
  }
}

// The driver's Target Lap against the live track (src/lib/engineerTargetLap.ts), measured in its focus areas
async function engineerTargetLap(user: User, snapshot: ReturnType<typeof readEngineerSnapshot>): Promise<EngineerTargetLap> {
  const lap = await readTargetLap(user.id);
  if (!lap) return { status: 'none' };
  const trackData = snapshot?.update.trackKey ? findTrackByKey(await readTracks(), snapshot.update.trackKey) : undefined;
  return summarizeTargetLap(
    lap,
    lapFileNameParts(lap.fileName),
    trackData ? toLapTrack(trackData) : null,
    [snapshot?.update.track ?? '', trackData?.name ?? ''],
    user.units ?? DEFAULT_UNITS
  );
}

// The driver is waiting on the radio: an Expert Reference that takes longer than this (its lap fetched from storage
// the first time in a session) is left out of this answer
const EXPERT_REFERENCE_TIMEOUT_MS = 4000;

// The reference for the driver's car, track and conditions now (src/lib/expertReferences/engineerReference.ts)
function liveExpertReference(user: User, snapshot: NonNullable<ReturnType<typeof readEngineerSnapshot>>) {
  const myCarIdx = snapshot.field?.myCarIdx ?? null;
  const carPath = myCarIdx === null ? null : (snapshot.field?.cars.find((c) => c.idx === myCarIdx)?.details?.carPath ?? null);
  return engineerExpertReference(
    { id: user.id, role: user.role },
    {
      simulator: snapshot.update.simulator ?? 'iracing',
      car: snapshot.update.car ?? null,
      carPath,
      trackKey: snapshot.update.trackKey ?? null,
      conditions: liveConditions(snapshot),
    },
    user.units ?? DEFAULT_UNITS
  );
}

// The Setup Engineer's answer to a question about the car's setup or handling the Race Engineer handed over; never throws
async function setupAnswer(
  request: Request,
  user: User,
  said: string,
  lapIds: string[],
  snapshot: ReturnType<typeof readEngineerSnapshot>,
  instructions: string,
  expert: Parameters<typeof setupEngineerReply>[0]['expert'] = null
): Promise<EngineerAnswer> {
  let limit: AiRateLimit | null = null;
  try {
    limit = await aiRateLimit(request, 'setupEngineer', user);
    if (limit.response) return { reply: null, engineer: 'rateLimited' };
    const rotation = await measureSessionRotation(user.id, lapIds);
    const reply = await limit.track(() =>
      setupEngineerReply({
        said,
        update: snapshot?.update ?? null,
        rotation,
        driverInstructions: instructions,
        language: user.preferredLanguage ?? DEFAULT_LANGUAGE,
        units: user.units ?? DEFAULT_UNITS,
        weather: snapshot ? weatherContextFromLive(snapshot, Date.now()) : null,
        recentReplies: (snapshot?.radio ?? []).filter((r) => r.from === 'engineer').map((r) => r.text).slice(-4),
        expert,
      })
    );
    console.log(`Setup Engineer: user ${user.id}, ${reply ? 'answered' : 'silent'}${expert ? ', with an expert reference' : ''}`);
    if (!reply) return { reply: null, engineer: 'silent' };
    recordDriverRadio(user.id, reply, 'engineer', 'setupEngineer');
    return { reply, engineer: 'answered', setupEngineer: true };
  } catch (error) {
    console.error('Setup Engineer error:', error);
    await limit?.refund();
    return { reply: null, engineer: 'failed' };
  }
}

// The Race Strategist's answer to a question about pit strategy or fuel the Race Engineer handed over; never throws
async function strategyAnswer(
  request: Request,
  user: User,
  said: string,
  snapshot: ReturnType<typeof readEngineerSnapshot>,
  instructions: string
): Promise<EngineerAnswer> {
  let limit: AiRateLimit | null = null;
  try {
    limit = await aiRateLimit(request, 'raceStrategist', user);
    if (limit.response) return { reply: null, engineer: 'rateLimited' };
    const { reply, steps } = await limit.track(() =>
      raceStrategistReply({
        said,
        snapshot,
        instructions,
        language: user.preferredLanguage ?? DEFAULT_LANGUAGE,
        units: user.units ?? DEFAULT_UNITS,
        weather: snapshot ? weatherContextFromLive(snapshot, Date.now()) : null,
        recentReplies: (snapshot?.radio ?? []).filter((r) => r.from === 'engineer').map((r) => r.text).slice(-4),
      })
    );
    console.log(`Race Strategist: user ${user.id}, ${reply ? 'answered' : 'silent'} (${steps.join(', ') || 'no tools'})`);
    if (!reply) return { reply: null, engineer: 'silent' };
    recordDriverRadio(user.id, reply, 'engineer', 'raceStrategist');
    return { reply, engineer: 'answered', raceStrategist: true };
  } catch (error) {
    console.error('Race Strategist error:', error);
    await limit?.refund();
    return { reply: null, engineer: 'failed' };
  }
}
