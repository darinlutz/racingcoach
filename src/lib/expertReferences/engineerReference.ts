import { tool } from 'langchain';
import { z } from 'zod';
import type { DebriefSession } from '../debriefCoach';
import { measureDebriefSession } from '../debriefSession';
import { lapSamplesFromText } from '../lapData';
import { fixedSetupSession } from '../setupInspection';
import { isAdmin } from '../roles';
import type { EngineerSnapshot } from '../liveRacing';
import { carPathForName } from '../carModels/carPathByName';
import { findTrackByKey, readTracks, toLapTrack } from '../tracks';
import type { Units } from '../units';
import { compareConditions, conditionDifferenceFacts, conditionsFromRecordedLap, conditionValue, type ReferenceConditions } from './conditions';
import { compareWithExpert, expertComparisonText, type ExpertReferenceHeader } from './engineerComparison';
import { LAP_CSV_HZ } from './lapCsv';
import { rankReferences } from './selection';
import { listReferences, readReferenceFile, type ReferenceView, type Viewer } from './store';

// The Race Engineer's Expert Reference (docs/expert-references.md, phase 4): for an Admin driver on the radio, the
// reference that best suits the session now (selection.ts: exactly this simulator, car and track layout, then the
// conditions and quality, never the lap time), measured through the track's focus areas like the driver's laps, for
// the get_expert_reference tool. Every read goes through the library's visibility check (listReferences,
// readReferenceFile), so the driver only ever gets their own references or ones shared with them. Never throws:
// anything that goes wrong means the engineer works without one.

export type EngineerExpertReference = { header: ExpertReferenceHeader; expert: DebriefSession; lengthFeet: number | null };

// The reference measured in a track's focus areas, kept so a race's radio calls don't each fetch its lap from
// storage. By reference, its content and the track (focus areas can change), for half an hour
const CACHE_MS = 30 * 60_000;
const CACHE_MAX = 16;
const measuredCache = new Map<string, { at: number; expert: DebriefSession }>();

// Whether a reference is of the live car: by iRacing's car path when both have one, else the exact name (never a
// similar one), as Lap Compare matches
function sameLiveCar(ref: ReferenceView, car: string, carPath: string | null): boolean {
  const refPath = carPathForName(ref.carName);
  if (carPath && refPath) return carPath.toLowerCase() === refPath.toLowerCase();
  return ref.carName.trim().toLowerCase() === car.trim().toLowerCase();
}

// The live session's conditions in the shape recorded laps have, for the comparison with the reference's
export function liveConditions(snapshot: EngineerSnapshot | null): ReferenceConditions {
  const w = snapshot?.update.weather;
  const out: ReferenceConditions = w
    ? conditionsFromRecordedLap({
        airTempC: w.airTemp ?? null,
        trackTempC: w.trackTemp ?? null,
        relativeHumidity: w.humidity ?? null,
        windVelocity: w.windSpeed ?? null,
        windDirection: w.windDir ?? null,
        precipitation: w.precipitation ?? null,
        trackWetness: w.wetness ?? null,
        declaredWet: w.declaredWet ?? null,
      })
    : {};
  // Fixed or open, when the session says (setupInspection.ts), so a reference of the same type is preferred
  const setup = snapshot?.update.setup;
  const session = setup ? fixedSetupSession(setup) : null;
  if (session?.known) out.setupType = { value: session.fixed ? 'fixed' : 'open', source: 'recordedSimulator' };
  return out;
}

async function measuredReference(viewer: Viewer, ref: ReferenceView, trackKey: string, car: string) {
  const tracks = await readTracks();
  const trackData = findTrackByKey(tracks, trackKey);
  if (!trackData) return null;
  const track = toLapTrack(trackData);
  const areasKey = track.areas.map((a) => `${a.name}:${a.start}:${a.end}`).join('|');
  const key = `${ref.id}:${ref.contentHash}:${trackKey.toLowerCase()}:${areasKey}`;
  const cached = measuredCache.get(key);
  if (cached && Date.now() - cached.at < CACHE_MS) return { expert: cached.expert, lengthFeet: track.lengthFeet ?? null };
  // Read again through the visibility check, so a reference no longer shared is never used
  const { content } = await readReferenceFile(viewer, ref.id, 'csv');
  const samples = lapSamplesFromText(content);
  const lapSeconds = ref.lapTimeMs ? ref.lapTimeMs / 1000 : samples.pcts.length / LAP_CSV_HZ;
  const expert = measureDebriefSession(track, car, [{ id: 'Expert', lapSeconds, samples }]);
  if (measuredCache.size >= CACHE_MAX) measuredCache.delete(measuredCache.keys().next().value!);
  measuredCache.set(key, { at: Date.now(), expert });
  return { expert, lengthFeet: track.lengthFeet ?? null };
}

export type LiveContext = { simulator: string; car: string | null; carPath: string | null; trackKey: string | null; conditions: ReferenceConditions };

// The reference for what the driver is in now: the viewer's visible full laps of exactly the live simulator, car and
// track layout, ranked by selection.ts for the live conditions (never by lap time); null when none matches. Shared by
// the engineers and the collector's live target (liveTarget.ts), so they always pick the same one
export async function pickLiveReference(
  viewer: Viewer,
  live: LiveContext,
  // The candidates: the Library's visible references, or Visual Coaching's (listCoachingReferences)
  list: (viewer: Viewer) => Promise<ReferenceView[]> = listReferences
): Promise<{ ref: ReferenceView; recommended: NonNullable<ReturnType<typeof rankReferences>['recommended']> } | null> {
  if (!live.car || !live.trackKey) return null;
  const trackKey = live.trackKey.toLowerCase();
  const candidates = (await list(viewer)).filter(
    (r) =>
      r.hasTargetLapCsv &&
      r.fullLap === true &&
      r.simulator === live.simulator &&
      r.trackKey?.toLowerCase() === trackKey &&
      sameLiveCar(r, live.car!, live.carPath)
  );
  if (candidates.length === 0) return null;
  // Every candidate is already exactly this car and layout, so the ids only stand in for that: the ranking is by
  // the conditions, the preferred reference and the reference's quality
  const { recommended } = rankReferences(
    candidates.map((r) => ({
      id: r.id,
      simulator: r.simulator,
      carId: 0,
      trackId: 0,
      validationStatus: r.validationStatus as 'valid' | 'warnings' | 'invalid' | 'unvalidated',
      fullLap: true,
      averageSpacingM: r.spatialResolutionM,
      coachingChannelCount: r.availableChannels?.length ?? 0,
      isPreferred: r.isPreferred,
      isArchived: r.isArchived,
      conditions: r.conditions,
    })),
    { simulator: live.simulator, carId: 0, trackId: 0, conditions: live.conditions }
  );
  const ref = recommended ? candidates.find((r) => r.id === recommended.id) : undefined;
  return ref && recommended ? { ref, recommended } : null;
}

export async function engineerExpertReference(viewer: Viewer, live: LiveContext, units: Units): Promise<EngineerExpertReference | null> {
  try {
    const picked = await pickLiveReference(viewer, live);
    if (!picked || !live.car || !live.trackKey) return null;
    const { ref, recommended } = picked;
    const trackKey = live.trackKey.toLowerCase();
    const measured = await measuredReference(viewer, ref, trackKey, live.car);
    if (!measured || measured.expert.areas.length === 0) return null;
    const conditions = compareConditions(ref.conditions, live.conditions);
    return {
      header: {
        expertDriver: ref.expertDriverName,
        lapSeconds: ref.lapTimeMs ? ref.lapTimeMs / 1000 : null,
        reasons: recommended.reasons,
        comparability: conditions.comparability,
        conditionFacts: conditionDifferenceFacts(conditions.differences, units === 'metric' ? 'metric' : 'standard'),
        expertSetupType: setupTypeOf(ref.conditions),
      },
      expert: measured.expert,
      lengthFeet: measured.lengthFeet,
    };
  } catch (error) {
    console.error('Race Engineer: expert reference not available:', error instanceof Error ? error.message : error);
    return null;
  }
}

// A promise's answer, or null once ms have passed: the coaches never wait long on a reference (the first fetch of
// its lap from storage in a session)
export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

// The reference for a collector session's measured laps (collectorSession.ts: the newest lap's car, car folder, track
// key and simulator), with the live conditions when the driver is live. Admins only, as the library is; null for
// anyone else or when none matches
export function sessionExpertReference(
  user: { id: number; role: string },
  session: { car: string; carPath: string | null; trackKey: string | null; simulator: string },
  snapshot: EngineerSnapshot | null,
  units: Units
): Promise<EngineerExpertReference | null> {
  if (!isAdmin(user.role)) return Promise.resolve(null);
  return engineerExpertReference(
    { id: user.id, role: user.role },
    { simulator: session.simulator, car: session.car, carPath: session.carPath, trackKey: session.trackKey, conditions: liveConditions(snapshot) },
    units
  );
}

// The tool the Race Engineer calls: the driver's session against the reference, every area or one
function setupTypeOf(conditions: ReferenceConditions | null | undefined): 'fixed' | 'open' | null {
  const value = conditionValue(conditions, 'setupType');
  return value === 'fixed' || value === 'open' ? value : null;
}

export function expertReferenceTool(reference: EngineerExpertReference, driver: DebriefSession, units: Units) {
  const areas = compareWithExpert(driver, reference.expert, reference.lengthFeet);
  return tool(async ({ area }: { area: string | null }) => expertComparisonText(reference.header, areas, units, area ?? undefined), {
    name: 'get_expert_reference',
    description:
      "The driver's laps this session against an expert's lap of the same car and track, focus area by focus area: " +
      'time, brakepoint relative to the expert, peak brake, trail braking, minimum and exit speed, throttle, steering ' +
      'and gear, plus how the expert lap\'s conditions compare with the driver\'s now. Give null as the area for every ' +
      'focus area, biggest loss first.',
    // nullable, never optional: OpenAI refuses the whole request when a strict tool has a property that isn't required
    schema: z.object({
      area: z.string().max(100).nullable().describe('A focus area or a turn the driver named, e.g. "T3" or "Turn 4"; null for all'),
    }),
  });
}
