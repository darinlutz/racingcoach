import { ratingCoachContext } from '@/lib/driverRating/coachContext';
import { radioCoaching } from './sessionCoaching';
import { measureCollectorSession } from './collectorSession';
import { DEFAULT_LANGUAGE } from './i18n/languages';
import { getDictionary } from './i18n/server';
import { readEngineerSnapshot, recordDriverRadio } from './liveRacing';
import { COACH_MEMORY_TIMEOUTS, coachMemory } from './memory/coachMemory';
import { raceEngineerReply } from './raceEngineer';
import { raceStrategistReply } from './raceStrategist';
import { aiRateLimit, type AiRateLimit } from './rateLimits';
import { canUseInCarCoach, canUseRaceStrategist, isAdmin } from './roles';
import { engineerExpertReference, liveConditions, withTimeout } from './expertReferences/engineerReference';
import { measureSessionRotation, setupEngineerReply } from './setupEngineer';
import { weatherContextFromLive } from './engineering/weatherContext';
import { DEFAULT_UNITS } from './units';
import { getInCarCoachInstructions, type User } from './users';
import { summarizeTargetLap, type EngineerTargetLap } from './engineerTargetLap';
import { lapFileNameParts, readTargetLap } from './targetLap';
import { findTrackByKey, readTracks, toLapTrack } from './tracks';

// The engineering team behind the driver's radio: the Race Engineer (src/lib/raceEngineer.ts), who hands setup and
// handling questions to the Setup Engineer (src/lib/setupEngineer.ts) and pit strategy and fuel to the Race Strategist
// (src/lib/raceStrategist.ts). Shared by Driver Radio (POST /api/collector/radio, the collector's wheel button) and
// Live Radio's consult_engineering_team tool (src/lib/liveRadio/tools.ts), where the unified Race Engineer says the
// specialists' findings in its own voice. Each is rate limited as before; nothing here throws.

export type EngineerAnswer = {
  reply: string | null;
  // The Setup Engineer answered
  setupEngineer?: boolean;
  // The Race Strategist answered
  raceStrategist?: boolean;
  engineer: 'answered' | 'silent' | 'membershipRequired' | 'rateLimited' | 'failed';
};

// The Race Engineer's answer to what the driver said; never throws, so the transcription still reaches the collector
export async function engineerAnswer(request: Request, user: User, said: string, lapIds: string[]): Promise<EngineerAnswer> {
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
    const [instructions, measured, memory, expertReference, targetLap, rating] = await Promise.all([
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
      ratingCoachContext(user, COACH_MEMORY_TIMEOUTS.live),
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
        memory: [memory, rating].filter(Boolean).join("\n"),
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
